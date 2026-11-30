// DynamoDB・SES をメモリ上の簡易版に差し替えて、API を通しで動かすテスト
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import type { CheckinResult, PublicTicket, SettingsView, Ticket } from '../src/types.js';
import { sentMails, store } from './memory-db.js';

process.env.TABLE_NAME = 'ticket';
process.env.SITE_URL = 'https://w-ticket.wakalabo.net';
process.env.MAIL_ENABLED = 'true';
process.env.MAIL_DOMAIN = 'wakalabo.net';
const { handler, resetForTest } = await import('../src/handler.js');

// 管理者の名前 (Cognito GetUser) は固定の値を返す
globalThis.fetch = (async () =>
  new Response(JSON.stringify({ UserAttributes: [{ Name: 'email', Value: 'admin@example.com' }] }), { status: 200 })) as typeof fetch;

const ADMIN = { sub: 'u-admin', 'cognito:groups': '[admin]' };
const MEMBER = { sub: 'u-member', 'cognito:groups': '[app-w-ticket]' };
const OTHER = { sub: 'u-other', 'cognito:groups': '[app-mytask]' };

let ipSeq = 0;

async function call<T>(
  routeKey: string,
  opts: { body?: unknown; claims?: Record<string, unknown>; pin?: string; id?: string; ip?: string } = {},
): Promise<{ status: number; body: T & { message?: string } }> {
  const event = {
    routeKey,
    rawPath: '/',
    headers: { authorization: 'Bearer test', ...(opts.pin !== undefined && { 'x-staff-pin': opts.pin }) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    isBase64Encoded: false,
    pathParameters: opts.id ? { id: opts.id } : undefined,
    requestContext: {
      http: { method: routeKey.split(' ')[0], sourceIp: opts.ip ?? `10.0.0.${++ipSeq}` },
      ...(opts.claims && { authorizer: { jwt: { claims: opts.claims, scopes: [] } } }),
    },
  } as unknown as APIGatewayProxyEventV2;
  const res = (await handler(event)) as APIGatewayProxyStructuredResultV2;
  return { status: res.statusCode ?? 0, body: JSON.parse(String(res.body)) };
}

const PIN = 'gate-2026';

async function setPin() {
  const r = await call<SettingsView>('PUT /settings', { claims: ADMIN, body: { staffPin: PIN } });
  assert.equal(r.status, 200);
}

async function issue(extra: Record<string, unknown> = {}) {
  const r = await call<Ticket>('POST /tickets', { claims: MEMBER, body: { eventName: '夏祭り', holderName: '山田 太郎', ...extra } });
  assert.equal(r.status, 201);
  return r.body;
}

beforeEach(() => {
  store.clear();
  sentMails.length = 0;
  resetForTest();
});

test('W-SSO: ログインなし・権限のないグループは使えない', async () => {
  assert.equal((await call('GET /tickets')).status, 401);
  assert.equal((await call('GET /tickets', { claims: OTHER })).status, 403);
  assert.equal((await call('GET /tickets', { claims: MEMBER })).status, 200);
  assert.equal((await call('GET /tickets', { claims: ADMIN })).status, 200);
});

test('発行 → 参加者の表示 → 着券 → 2 回目は使用済み', async () => {
  await setPin();
  const t = await issue({ email: 'taro@example.com', notes: 'VIP' });
  assert.equal(t.status, 'unused');
  assert.equal(t.issuedBy, 'admin@example.com');

  const pub = await call<PublicTicket>('GET /public/tickets/{id}', { id: t.id });
  assert.equal(pub.status, 200);
  assert.deepEqual(Object.keys(pub.body).sort(), ['eventName', 'holderName', 'status', 'usedAt']);

  const url = `https://w-ticket.wakalabo.net/ticket.html?ticket=${t.id}`;
  const first = await call<CheckinResult>('POST /staff/checkin', { pin: PIN, body: { ticket: url, operator: '受付A' } });
  assert.deepEqual(first.body, { result: 'ok', holderName: '山田 太郎', eventName: '夏祭り' });

  const second = await call<CheckinResult>('POST /staff/checkin', { pin: PIN, body: { ticket: t.id.toUpperCase() } });
  assert.equal(second.body.result, 'already_used');
  assert.equal(second.body.result === 'already_used' && second.body.usedBy, '受付A');

  const list = await call<Ticket[]>('GET /tickets', { claims: ADMIN });
  assert.equal(list.body[0]!.status, 'used');
  const after = await call<PublicTicket>('GET /public/tickets/{id}', { id: t.id });
  assert.equal(after.body.status, 'used');
});

test('スタッフ: PIN が未設定・違う・正しい', async () => {
  assert.equal((await call('POST /staff/session', { pin: 'x' })).status, 503);
  await setPin();
  assert.equal((await call('POST /staff/session', { pin: 'wrong-pin' })).status, 401);
  assert.equal((await call('POST /staff/session')).status, 401);
  assert.equal((await call('POST /staff/session', { pin: PIN })).status, 200);
  // PIN は保存しない (ハッシュだけ)
  assert.ok(!JSON.stringify([...store.values()]).includes(PIN));
});

test('スタッフ: 同じ端末から何度も間違えると止める', async () => {
  await setPin();
  for (let i = 0; i < 10; i++) assert.equal((await call('POST /staff/session', { pin: `bad-${i}xx`, ip: '1.2.3.4' })).status, 401);
  assert.equal((await call('POST /staff/session', { pin: PIN, ip: '1.2.3.4' })).status, 429);
  assert.equal((await call('POST /staff/session', { pin: PIN, ip: '5.6.7.8' })).status, 200);
});

test('スタッフ: 無効なチケット', async () => {
  await setPin();
  for (const ticket of ['hello', '00000000-0000-0000-0000-000000000000', '', 'https://x/ticket.html?ticket=zzz']) {
    const r = await call<CheckinResult>('POST /staff/checkin', { pin: PIN, body: { ticket } });
    assert.deepEqual(r.body, { result: 'invalid' });
  }
});

test('スタッフ: PIN は管理者 API に使えない', async () => {
  await setPin();
  assert.equal((await call('GET /tickets', { pin: PIN })).status, 401);
});

test('入力チェック', async () => {
  assert.equal((await call('POST /tickets', { claims: ADMIN, body: { eventName: '', holderName: 'a' } })).status, 400);
  assert.equal((await call('POST /tickets', { claims: ADMIN, body: { eventName: 'a', holderName: 'b', email: 'bad' } })).status, 400);
  assert.equal((await call('PUT /settings', { claims: ADMIN, body: { staffPin: '123' } })).status, 400);
  assert.equal((await call('GET /public/tickets/{id}', { id: 'not-a-uuid' })).status, 404);
});

test('設定: 送信元は @wakalabo.net だけ', async () => {
  const ng = await call('PUT /settings', { claims: ADMIN, body: { mail: { fromName: 'x', fromAddress: 'me@gmail.com' } } });
  assert.equal(ng.status, 400);
  const ok = await call<SettingsView>('PUT /settings', {
    claims: ADMIN,
    body: { mail: { fromName: 'わかラボ受付', fromAddress: 'Info@wakalabo.net', replyTo: 'help@example.com', footer: '会場: 本館' } },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.mail.fromAddress, 'info@wakalabo.net');
  assert.equal(ok.body.staffPinSet, false);
  const get = await call<SettingsView>('GET /settings', { claims: MEMBER });
  assert.equal(get.body.mail.fromName, 'わかラボ受付');
  assert.equal(get.body.mailDomain, 'wakalabo.net');
});

test('メール: 設定した送信元から送る', async () => {
  await call('PUT /settings', {
    claims: ADMIN,
    body: { mail: { fromName: 'わかラボ受付', fromAddress: 'info@wakalabo.net', replyTo: 'help@example.com', footer: '会場: 本館' } },
  });
  const t = await issue({ email: 'taro@example.com' });
  const r = await call<Ticket>('POST /tickets/{id}/email', { claims: MEMBER, id: t.id });
  assert.equal(r.status, 200);
  assert.ok(r.body.emailedAt);
  const m = sentMails[0] as any;
  assert.match(m.FromEmailAddress, /^=\?UTF-8\?B\?.+\?= <info@wakalabo\.net>$/);
  assert.deepEqual(m.Destination.ToAddresses, ['taro@example.com']);
  assert.deepEqual(m.ReplyToAddresses, ['help@example.com']);
  const body = m.Content.Simple.Body.Text.Data as string;
  assert.ok(body.includes(`https://w-ticket.wakalabo.net/ticket.html?ticket=${t.id}`));
  assert.ok(body.includes('会場: 本館'));

  const noMail = await issue();
  assert.equal((await call('POST /tickets/{id}/email', { claims: MEMBER, id: noMail.id })).status, 400);
});
