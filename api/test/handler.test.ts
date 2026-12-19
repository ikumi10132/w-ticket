// DynamoDB・SES をメモリ上の簡易版に差し替えて、API を通しで動かすテスト
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import type { CheckinResult, EventItem, PublicApply, PublicTicket, SettingsView, StaffSession, StaffTickets, Ticket } from '../src/types.js';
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

async function newEvent(body: Record<string, unknown> = {}) {
  const r = await call<EventItem>('POST /events', { claims: ADMIN, body: { name: '夏祭り', date: '2026-08-01', staffPin: PIN, ...body } });
  assert.equal(r.status, 201, r.body.message);
  return r.body;
}

async function issue(eventId: string, extra: Record<string, unknown> = {}) {
  const r = await call<Ticket>('POST /events/{id}/tickets', { claims: MEMBER, id: eventId, body: { holderName: '山田 太郎', ...extra } });
  assert.equal(r.status, 201, r.body.message);
  return r.body;
}

beforeEach(() => {
  store.clear();
  sentMails.length = 0;
  resetForTest();
});

test('W-SSO: ログインなし・権限のないグループは使えない', async () => {
  assert.equal((await call('GET /events')).status, 401);
  assert.equal((await call('GET /events', { claims: OTHER })).status, 403);
  assert.equal((await call('GET /events', { claims: MEMBER })).status, 200);
  assert.equal((await call('GET /events', { claims: ADMIN })).status, 200);
});

test('イベントを作る → 発行 → 参加者の表示 → 着券 → 2 回目は使用済み', async () => {
  const ev = await newEvent();
  assert.equal(ev.staffPinSet, true);
  assert.equal(ev.status, 'open');
  const t = await issue(ev.id, { email: 'taro@example.com', notes: 'VIP' });
  assert.equal(t.status, 'unused');
  assert.equal(t.eventId, ev.id);
  assert.equal(t.eventName, '夏祭り');
  assert.equal(t.issuedBy, 'admin@example.com');

  const pub = await call<PublicTicket>('GET /public/tickets/{id}', { id: t.id });
  assert.equal(pub.status, 200);
  assert.deepEqual(Object.keys(pub.body).sort(), ['eventDate', 'eventName', 'holderName', 'status', 'usedAt']);
  assert.equal(pub.body.eventDate, '2026-08-01');

  const session = await call<StaffSession>('POST /staff/session', { pin: PIN });
  assert.deepEqual(session.body, { eventId: ev.id, eventName: '夏祭り', eventDate: '2026-08-01' });

  const url = `https://w-ticket.wakalabo.net/ticket.html?ticket=${t.id}`;
  const first = await call<CheckinResult>('POST /staff/checkin', { pin: PIN, body: { ticket: url, operator: '受付A' } });
  assert.deepEqual(first.body, { result: 'ok', holderName: '山田 太郎', eventName: '夏祭り' });

  const second = await call<CheckinResult>('POST /staff/checkin', { pin: PIN, body: { ticket: t.id.toUpperCase() } });
  assert.equal(second.body.result, 'already_used');
  assert.equal(second.body.result === 'already_used' && second.body.usedBy, '受付A');

  const list = await call<Ticket[]>('GET /events/{id}/tickets', { claims: ADMIN, id: ev.id });
  assert.equal(list.body.length, 1);
  assert.equal(list.body[0]!.status, 'used');
  const events = await call<EventItem[]>('GET /events', { claims: ADMIN });
  assert.equal(events.body[0]!.ticketCount, 1);
  assert.equal(events.body[0]!.usedCount, 1);
});

test('イベントごと: PIN でイベントが決まり、別のイベントのチケットは着券しない', async () => {
  const a = await newEvent({ name: '夏祭り', staffPin: 'natsu-111' });
  const b = await newEvent({ name: '秋祭り', staffPin: 'aki-22222' });
  const ta = await issue(a.id);
  const tb = await issue(b.id, { holderName: '佐藤 花子' });

  assert.equal((await call<StaffSession>('POST /staff/session', { pin: 'aki-22222' })).body.eventName, '秋祭り');
  const wrong = await call<CheckinResult>('POST /staff/checkin', { pin: 'aki-22222', body: { ticket: ta.id } });
  assert.deepEqual(wrong.body, { result: 'wrong_event', holderName: '山田 太郎', eventName: '夏祭り' });
  // 着券していない
  assert.equal((await call<PublicTicket>('GET /public/tickets/{id}', { id: ta.id })).body.status, 'unused');
  assert.equal((await call<CheckinResult>('POST /staff/checkin', { pin: 'aki-22222', body: { ticket: tb.id } })).body.result, 'ok');

  // 一覧もイベントごと
  const la = await call<Ticket[]>('GET /events/{id}/tickets', { claims: ADMIN, id: a.id });
  assert.deepEqual(la.body.map((t) => t.id), [ta.id]);
});

test('イベントごと: 同じ PIN は使えない・PIN を変えると古い PIN では入れない', async () => {
  const a = await newEvent({ staffPin: 'same-pin-1' });
  const dup = await call('POST /events', { claims: ADMIN, body: { name: '別', staffPin: 'same-pin-1' } });
  assert.equal(dup.status, 409);
  // 同じイベントに同じ PIN を入れ直すのはよい
  assert.equal((await call('PUT /events/{id}', { claims: ADMIN, id: a.id, body: { staffPin: 'same-pin-1' } })).status, 200);

  assert.equal((await call('PUT /events/{id}', { claims: ADMIN, id: a.id, body: { staffPin: 'new-pin-22' } })).status, 200);
  assert.equal((await call('POST /staff/session', { pin: 'same-pin-1' })).status, 401);
  assert.equal((await call('POST /staff/session', { pin: 'new-pin-22' })).status, 200);
  // 古い PIN は、ほかのイベントで使えるようになる
  assert.equal((await call('POST /events', { claims: ADMIN, body: { name: '別', staffPin: 'same-pin-1' } })).status, 201);
  // PIN は保存しない
  const dump = JSON.stringify([...store.values()]);
  assert.ok(!dump.includes('same-pin-1') && !dump.includes('new-pin-22'));
});

test('イベントごと: 終了したイベントは PIN で入れず、発行もできない', async () => {
  const ev = await newEvent();
  const t = await issue(ev.id);
  const closed = await call<EventItem>('PUT /events/{id}', { claims: ADMIN, id: ev.id, body: { status: 'closed' } });
  assert.equal(closed.body.status, 'closed');
  assert.equal(closed.body.staffPinSet, true);
  assert.equal((await call('POST /staff/session', { pin: PIN })).status, 403);
  assert.equal((await call('POST /staff/checkin', { pin: PIN, body: { ticket: t.id } })).status, 403);
  assert.equal((await call('POST /events/{id}/tickets', { claims: ADMIN, id: ev.id, body: { holderName: 'x' } })).status, 400);
  // 参加者のチケットはそのまま見られる
  assert.equal((await call('GET /public/tickets/{id}', { id: t.id })).status, 200);
  await call('PUT /events/{id}', { claims: ADMIN, id: ev.id, body: { status: 'open' } });
  assert.equal((await call('POST /staff/session', { pin: PIN })).status, 200);
});

test('スタッフ: PIN が違う・ない', async () => {
  assert.equal((await call('POST /staff/session', { pin: 'nothing-yet' })).status, 401);
  await newEvent();
  assert.equal((await call('POST /staff/session', { pin: 'wrong-pin' })).status, 401);
  assert.equal((await call('POST /staff/session')).status, 401);
  assert.equal((await call('POST /staff/session', { pin: PIN })).status, 200);
});

test('スタッフ: 同じ端末から何度も間違えると止める', async () => {
  await newEvent();
  for (let i = 0; i < 10; i++) assert.equal((await call('POST /staff/session', { pin: `bad-${i}xx`, ip: '1.2.3.4' })).status, 401);
  assert.equal((await call('POST /staff/session', { pin: PIN, ip: '1.2.3.4' })).status, 429);
  assert.equal((await call('POST /staff/session', { pin: PIN, ip: '5.6.7.8' })).status, 200);
});

test('スタッフ: 無効なチケット', async () => {
  await newEvent();
  for (const ticket of ['hello', '00000000-0000-0000-0000-000000000000', '', 'https://x/ticket.html?ticket=zzz']) {
    const r = await call<CheckinResult>('POST /staff/checkin', { pin: PIN, body: { ticket } });
    assert.deepEqual(r.body, { result: 'invalid' });
  }
});

test('スタッフ: PIN は管理者 API に使えない', async () => {
  await newEvent();
  assert.equal((await call('GET /events', { pin: PIN })).status, 401);
});

test('入力チェック', async () => {
  assert.equal((await call('POST /events', { claims: ADMIN, body: { name: '' } })).status, 400);
  assert.equal((await call('POST /events', { claims: ADMIN, body: { name: 'a', staffPin: '123' } })).status, 400);
  assert.equal((await call('POST /events', { claims: ADMIN, body: { name: 'a', date: '8/1' } })).status, 400);
  assert.equal((await call('POST /events', { claims: ADMIN, body: { name: 'a', mail: { fromAddress: 'me@gmail.com' } } })).status, 400);
  const ev = await newEvent();
  assert.equal((await call('POST /events/{id}/tickets', { claims: ADMIN, id: ev.id, body: { holderName: '' } })).status, 400);
  assert.equal((await call('POST /events/{id}/tickets', { claims: ADMIN, id: ev.id, body: { holderName: 'b', email: 'bad' } })).status, 400);
  assert.equal((await call('POST /events/{id}/tickets', { claims: ADMIN, id: '00000000-0000-0000-0000-000000000000', body: { holderName: 'b' } })).status, 404);
  assert.equal((await call('GET /public/tickets/{id}', { id: 'not-a-uuid' })).status, 404);
});

test('共通の設定: 送信元は @wakalabo.net だけ', async () => {
  const ng = await call('PUT /settings', { claims: ADMIN, body: { mail: { fromName: 'x', fromAddress: 'me@gmail.com' } } });
  assert.equal(ng.status, 400);
  const ok = await call<SettingsView>('PUT /settings', {
    claims: ADMIN,
    body: { mail: { fromName: 'わかラボ受付', fromAddress: 'Info@wakalabo.net', replyTo: 'help@example.com', footer: '会場: 本館' } },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.mail.fromAddress, 'info@wakalabo.net');
  const get = await call<SettingsView>('GET /settings', { claims: MEMBER });
  assert.equal(get.body.mail.fromName, 'わかラボ受付');
  assert.equal(get.body.mailDomain, 'wakalabo.net');
});

test('メール: 共通の送信元に、イベントで入れた項目を重ねて送る', async () => {
  await call('PUT /settings', {
    claims: ADMIN,
    body: { mail: { fromName: 'わかラボ受付', fromAddress: 'info@wakalabo.net', replyTo: 'help@example.com', footer: '会場: 本館' } },
  });
  const ev = await newEvent({ mail: { fromName: '', fromAddress: 'natsu@wakalabo.net', replyTo: '', footer: '雨天決行' } });
  assert.equal(ev.mail.fromAddress, 'natsu@wakalabo.net');
  const t = await issue(ev.id, { email: 'taro@example.com' });
  const r = await call<Ticket>('POST /tickets/{id}/email', { claims: MEMBER, id: t.id });
  assert.equal(r.status, 200);
  assert.ok(r.body.emailedAt);
  const m = sentMails[0] as any;
  assert.match(m.FromEmailAddress, /^=\?UTF-8\?B\?.+\?= <natsu@wakalabo\.net>$/);
  assert.deepEqual(m.Destination.ToAddresses, ['taro@example.com']);
  assert.deepEqual(m.ReplyToAddresses, ['help@example.com']);
  const body = m.Content.Simple.Body.Text.Data as string;
  assert.ok(body.includes(`https://w-ticket.wakalabo.net/ticket.html?ticket=${t.id}`));
  assert.ok(body.includes('雨天決行'));
  assert.ok(!body.includes('会場: 本館'));
  assert.ok(body.includes('開催日: 2026年8月1日(土)'));

  const noMail = await issue(ev.id);
  assert.equal((await call('POST /tickets/{id}/email', { claims: MEMBER, id: noMail.id })).status, 400);
});

// ---------- 申し込み ----------

const openApply = (id: string, apply: Record<string, unknown>) => call<EventItem>('PUT /events/{id}', { claims: ADMIN, id, body: { apply } });

test('申し込み: 受け付けていないイベントは 404。定員なしでは受け付けられない', async () => {
  const ev = await newEvent();
  assert.equal((await call('GET /public/apply/{id}', { id: ev.id })).status, 404);
  assert.equal((await openApply(ev.id, { open: true })).status, 400);
  const r = await openApply(ev.id, { open: true, capacity: 2 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.apply, { open: true, capacity: 2, hasPass: false, askEmail: false });
  const page = await call<PublicApply>('GET /public/apply/{id}', { id: ev.id });
  assert.equal(page.status, 200);
  assert.deepEqual(page.body, { eventName: '夏祭り', eventDate: '2026-08-01', open: true, full: false, remaining: 2, needPass: false, askEmail: false });
});

test('申し込み: その場でチケットが出て、定員を超えると締め切る', async () => {
  const ev = await newEvent();
  await openApply(ev.id, { open: true, capacity: 2 });
  const a = await call<{ ticketId: string }>('POST /public/apply/{id}', { id: ev.id, body: { holderName: '参加 一郎' } });
  assert.equal(a.status, 201, a.body.message);
  const pub = await call<PublicTicket>('GET /public/tickets/{id}', { id: a.body.ticketId });
  assert.equal(pub.body.holderName, '参加 一郎');
  assert.equal((await call('POST /public/apply/{id}', { id: ev.id, body: { holderName: '参加 二郎' } })).status, 201);
  const full = await call<{ message: string }>('POST /public/apply/{id}', { id: ev.id, body: { holderName: '参加 三郎' } });
  assert.equal(full.status, 409);
  assert.equal((await call<PublicApply>('GET /public/apply/{id}', { id: ev.id })).body.full, true);
  // 管理者の一覧では「申し込み」と分かる
  const list = await call<Ticket[]>('GET /events/{id}/tickets', { claims: ADMIN, id: ev.id });
  assert.deepEqual(list.body.map((t) => t.source).sort(), ['apply', 'apply']);
  assert.equal((await call<EventItem[]>('GET /events', { claims: ADMIN })).body[0]!.appliedCount, 2);
  // 申し込みのチケットもスキャナーで着券できる
  const c = await call<CheckinResult>('POST /staff/checkin', { pin: PIN, body: { ticket: a.body.ticketId } });
  assert.equal(c.body.result, 'ok');
});

test('申し込み: 合言葉・メール必須・終了したイベント', async () => {
  const ev = await newEvent();
  await openApply(ev.id, { open: true, capacity: 5, pass: 'ナツマツリ', askEmail: true });
  assert.equal((await call<PublicApply>('GET /public/apply/{id}', { id: ev.id })).body.needPass, true);
  assert.equal((await call('POST /public/apply/{id}', { id: ev.id, body: { holderName: 'a', email: 'a@example.com', pass: 'ちがう' } })).status, 401);
  assert.equal((await call('POST /public/apply/{id}', { id: ev.id, body: { holderName: 'a', pass: 'ﾅﾂﾏﾂﾘ' } })).status, 400);
  // 全角・半角、ひらがな・カタカナは区別しない
  assert.equal((await call('POST /public/apply/{id}', { id: ev.id, body: { holderName: 'a', email: 'a@example.com', pass: 'ﾅﾂﾏﾂﾘ' } })).status, 201);
  assert.equal((await call('POST /public/apply/{id}', { id: ev.id, body: { holderName: 'b', email: 'b@example.com', pass: 'なつまつり' } })).status, 201);
  // 合言葉を外す
  await openApply(ev.id, { pass: '' });
  assert.equal((await call<PublicApply>('GET /public/apply/{id}', { id: ev.id })).body.needPass, false);
  await call('PUT /events/{id}', { claims: ADMIN, id: ev.id, body: { status: 'closed' } });
  assert.equal((await call<PublicApply>('GET /public/apply/{id}', { id: ev.id })).body.open, false);
  assert.equal((await call('POST /public/apply/{id}', { id: ev.id, body: { holderName: 'b', email: 'b@example.com' } })).status, 403);
});

test('申し込み: 同じ送り元からの連続した申し込みは止める', async () => {
  const ev = await newEvent();
  await openApply(ev.id, { open: true, capacity: 100 });
  for (let i = 0; i < 5; i++) assert.equal((await call('POST /public/apply/{id}', { id: ev.id, ip: '10.9.9.9', body: { holderName: `n${i}` } })).status, 201);
  assert.equal((await call('POST /public/apply/{id}', { id: ev.id, ip: '10.9.9.9', body: { holderName: 'n5' } })).status, 429);
});

// ---------- 裏メニュー (スタッフ) ----------

test('裏メニュー: 入場の数と一覧 (メール・メモは返さない)、着券の取り消し', async () => {
  const ev = await newEvent();
  const t1 = await issue(ev.id, { email: 'taro@example.com', notes: 'VIP' });
  await issue(ev.id, { holderName: '佐藤 花子' });
  const other = await newEvent({ name: '冬祭り', staffPin: 'other-pin-1' });
  const t3 = await issue(other.id);
  await call('POST /staff/checkin', { pin: PIN, body: { ticket: t1.id } });

  const list = await call<StaffTickets>('POST /staff/tickets', { pin: PIN, body: {} });
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 2);
  assert.equal(list.body.used, 1);
  assert.equal(JSON.stringify(list.body).includes('taro@example.com'), false);
  assert.equal(JSON.stringify(list.body).includes('VIP'), false);

  assert.equal((await call('POST /staff/undo', { pin: PIN, body: { ticket: t1.id } })).status, 200);
  assert.equal((await call<StaffTickets>('POST /staff/tickets', { pin: PIN, body: {} })).body.used, 0);
  // もう一度入場できる
  assert.equal((await call<CheckinResult>('POST /staff/checkin', { pin: PIN, body: { ticket: t1.id } })).body.result, 'ok');
  // 未入場のチケット・別のイベントのチケットは取り消せない。PIN がないと使えない
  assert.equal((await call('POST /staff/undo', { pin: 'other-pin-1', body: { ticket: t1.id } })).status, 404);
  assert.equal((await call('POST /staff/undo', { pin: 'other-pin-1', body: { ticket: t3.id } })).status, 409);
  assert.equal((await call('POST /staff/tickets', { body: {} })).status, 401);
});
