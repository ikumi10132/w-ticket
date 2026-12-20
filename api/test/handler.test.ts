// DynamoDB・SES をメモリ上の簡易版に差し替えて、API を通しで動かすテスト
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import type { CheckinResult, EventItem, PublicBooking, PublicOrder, PublicTicket, PublicWait, MyPage, SettingsView, StaffSession, StaffTickets, Ticket } from '../src/types.js';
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
  assert.deepEqual(first.body, { result: 'ok', ticketId: t.id, holderName: '山田 太郎', eventName: '夏祭り' });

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

// ---------- 予約 ----------

const SLOTS = [
  { id: 's1', date: '2099-01-10', time: '13:00', capacity: 3 },
  { id: 's0', date: '2099-01-10', time: '10:00', capacity: 10 },
  { id: 'past', date: '2000-01-01', time: '10:00', capacity: 10 },
];
const setBooking = (id: string, booking: Record<string, unknown>) => call<EventItem>('PUT /events/{id}', { claims: ADMIN, id, body: { booking } });
const book = (id: string, body: Record<string, unknown>, ip?: string) =>
  call<{ orderId: string }>('POST /public/booking/{id}', { id, ip, body: { holderName: '予約 太郎', quantity: 1, ...body } });

test('予約: 受け付けていないイベントは 404。回がないと受け付けられない。回は日時の順', async () => {
  const ev = await newEvent();
  assert.equal((await call('GET /public/booking/{id}', { id: ev.id })).status, 404);
  assert.equal((await setBooking(ev.id, { open: true })).status, 400);
  const r = await setBooking(ev.id, { open: true, venue: '公民館', description: '楽しい会', maxPerOrder: 4, slots: SLOTS });
  assert.equal(r.status, 200, r.body.message);
  assert.deepEqual(r.body.booking.slots.map((s) => s.id), ['past', 's0', 's1']);
  const page = await call<PublicBooking>('GET /public/booking/{id}', { id: ev.id });
  assert.equal(page.status, 200);
  assert.equal(page.body.venue, '公民館');
  // 始まった回は出さない
  assert.deepEqual(page.body.slots.map((s) => [s.id, s.remaining]), [['s0', 10], ['s1', 3]]);
  // 入力チェック
  assert.equal((await setBooking(ev.id, { slots: [{ id: 'x', date: '2099-1-1', time: '10:00', capacity: 1 }] })).status, 400);
  assert.equal((await setBooking(ev.id, { slots: [{ id: 'x', date: '2099-01-01', time: '25:00', capacity: 1 }] })).status, 400);
  assert.equal((await setBooking(ev.id, { maxPerOrder: 11 })).status, 400);
});

test('予約: 枚数分のチケットが出て、予約の URL でまとめて見られる。回の定員を超えない', async () => {
  const ev = await newEvent();
  await setBooking(ev.id, { open: true, venue: '公民館', maxPerOrder: 3, slots: SLOTS });
  const r = await book(ev.id, { slotId: 's1', quantity: 2 });
  assert.equal(r.status, 201, r.body.message);
  const order = await call<PublicOrder>('GET /public/orders/{id}', { id: r.body.orderId });
  assert.equal(order.status, 200);
  assert.equal(order.body.quantity, 2);
  assert.equal(order.body.slotTime, '13:00');
  assert.equal(order.body.orderNo.length, 8);
  assert.deepEqual(order.body.tickets.map((t) => t.seq), [1, 2]);
  const t = await call<PublicTicket>('GET /public/tickets/{id}', { id: order.body.tickets[1]!.id });
  assert.deepEqual([t.body.slotDate, t.body.slotTime, t.body.seq, t.body.quantity, t.body.venue], ['2099-01-10', '13:00', 2, 2, '公民館']);
  // 残り 1 枚に 2 枚は取れない。1 枚は取れる。そのあとは満員
  assert.equal((await book(ev.id, { slotId: 's1', quantity: 2 })).status, 409);
  assert.equal((await book(ev.id, { slotId: 's1', quantity: 1 })).status, 201);
  assert.equal((await book(ev.id, { slotId: 's1', quantity: 1 })).status, 409);
  const page = await call<PublicBooking>('GET /public/booking/{id}', { id: ev.id });
  assert.equal(page.body.slots.find((s) => s.id === 's1')!.remaining, 0);
  // 1 回の予約の上限・始まった回・ない回
  assert.equal((await book(ev.id, { slotId: 's0', quantity: 4 })).status, 400);
  assert.equal((await book(ev.id, { slotId: 'past', quantity: 1 })).status, 400);
  assert.equal((await book(ev.id, { slotId: 'nope', quantity: 1 })).status, 400);
  // 管理画面: 回ごとの予約数
  const evs = await call<EventItem[]>('GET /events', { claims: ADMIN });
  assert.equal(evs.body[0]!.bookedCount, 3);
  assert.equal(evs.body[0]!.booking.slots.find((s) => s.id === 's1')!.booked, 3);
  // 予約が入った回は消せない・定員を予約数より減らせない
  assert.equal((await setBooking(ev.id, { slots: SLOTS.filter((s) => s.id !== 's1') })).status, 400);
  assert.equal((await setBooking(ev.id, { slots: SLOTS.map((s) => (s.id === 's1' ? { ...s, capacity: 2 } : s)) })).status, 400);
  assert.equal((await setBooking(ev.id, { slots: SLOTS.map((s) => (s.id === 's1' ? { ...s, capacity: 5 } : s)) })).status, 200);
  // 予約のチケットもスキャナーで着券でき、回が出る
  const c = await call<CheckinResult>('POST /staff/checkin', { pin: PIN, body: { ticket: order.body.tickets[0]!.id } });
  assert.equal(c.body.result, 'ok');
  assert.equal(c.body.result === 'ok' && c.body.slot, '2099年1月10日(土) 13:00');
});

test('予約: 合言葉・メール必須・終了したイベント', async () => {
  const ev = await newEvent();
  await setBooking(ev.id, { open: true, slots: SLOTS, pass: 'ナツマツリ', askEmail: true });
  assert.equal((await call<PublicBooking>('GET /public/booking/{id}', { id: ev.id })).body.needPass, true);
  assert.equal((await book(ev.id, { slotId: 's0', email: 'a@example.com', pass: 'ちがう' })).status, 401);
  assert.equal((await book(ev.id, { slotId: 's0', pass: 'ﾅﾂﾏﾂﾘ' })).status, 400);
  // 全角・半角、ひらがな・カタカナは区別しない
  assert.equal((await book(ev.id, { slotId: 's0', email: 'a@example.com', pass: 'ﾅﾂﾏﾂﾘ' })).status, 201);
  assert.equal((await book(ev.id, { slotId: 's0', email: 'b@example.com', pass: 'なつまつり' })).status, 201);
  await setBooking(ev.id, { pass: '' });
  assert.equal((await call<PublicBooking>('GET /public/booking/{id}', { id: ev.id })).body.needPass, false);
  await call('PUT /events/{id}', { claims: ADMIN, id: ev.id, body: { status: 'closed' } });
  assert.equal((await call<PublicBooking>('GET /public/booking/{id}', { id: ev.id })).body.open, false);
  assert.equal((await book(ev.id, { slotId: 's0', email: 'c@example.com' })).status, 403);
  assert.equal((await call('GET /public/orders/{id}', { id: '00000000-0000-4000-8000-000000000000' })).status, 404);
});

test('予約: 同じ送り元からの続けての予約は止める', async () => {
  const ev = await newEvent();
  await setBooking(ev.id, { open: true, slots: [{ id: 'a', date: '2099-01-01', time: '10:00', capacity: 100 }] });
  for (let i = 0; i < 5; i++) assert.equal((await book(ev.id, { slotId: 'a' }, '10.9.9.9')).status, 201);
  assert.equal((await book(ev.id, { slotId: 'a' }, '10.9.9.9')).status, 429);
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

test('部分着券: 複数枚の予約は 1 枚ずつ入場でき、同じ予約の何枚が入ったかが出る。2 回目は使用済み', async () => {
  const ev = await newEvent();
  await setBooking(ev.id, { open: true, slots: SLOTS });
  const r = await book(ev.id, { slotId: 's0', quantity: 3 });
  const order = await call<PublicOrder>('GET /public/orders/{id}', { id: r.body.orderId });
  const [t1, t2] = order.body.tickets;
  const c1 = await call<CheckinResult>('POST /staff/checkin', { pin: PIN, body: { ticket: t2!.id } });
  assert.equal(c1.body.result, 'ok');
  assert.deepEqual(c1.body.result === 'ok' && c1.body.party, { seq: 2, total: 3, used: 1 });
  const again = await call<CheckinResult>('POST /staff/checkin', { pin: PIN, body: { ticket: t2!.id } });
  assert.equal(again.body.result, 'already_used');
  const c2 = await call<CheckinResult>('POST /staff/checkin', { pin: PIN, body: { ticket: t1!.id } });
  assert.deepEqual(c2.body.result === 'ok' && c2.body.party, { seq: 1, total: 3, used: 2 });
  // 1 枚だけの発行 (管理画面) には出さない
  const single = await issue(ev.id);
  const c3 = await call<CheckinResult>('POST /staff/checkin', { pin: PIN, body: { ticket: single.id } });
  assert.equal(c3.body.result === 'ok' && c3.body.party, undefined);
});

test('管理画面: 入場の状態を手で直す (入場にする・取り消す)', async () => {
  const ev = await newEvent();
  const t = await issue(ev.id);
  const used = await call<Ticket>('POST /tickets/{id}/status', { claims: MEMBER, id: t.id, body: { status: 'used' } });
  assert.equal(used.status, 200, used.body.message);
  assert.equal(used.body.status, 'used');
  assert.match(used.body.usedBy ?? '', /^管理画面/);
  assert.equal((await call('POST /tickets/{id}/status', { claims: MEMBER, id: t.id, body: { status: 'used' } })).status, 409);
  const back = await call<Ticket>('POST /tickets/{id}/status', { claims: MEMBER, id: t.id, body: { status: 'unused' } });
  assert.equal(back.body.status, 'unused');
  assert.equal(back.body.usedAt, null);
  assert.equal((await call('POST /tickets/{id}/status', { claims: MEMBER, id: t.id, body: { status: 'unused' } })).status, 409);
  assert.equal((await call('POST /tickets/{id}/status', { claims: MEMBER, id: t.id, body: { status: 'x' } })).status, 400);
  assert.equal((await call('POST /tickets/{id}/status', { claims: OTHER, id: t.id, body: { status: 'used' } })).status, 403);
});

const cancel = (orderId: string, tickets?: string[]) => call<PublicOrder>('POST /public/orders/{id}/cancel', { id: orderId, body: tickets ? { tickets } : {} });
const getOrder = (orderId: string) => call<PublicOrder>('GET /public/orders/{id}', { id: orderId });
/** 今から minutes 分後の回 (日本時間) */
function slotIn(id: string, minutes: number, capacity = 10) {
  const d = new Date(Date.now() + minutes * 60_000 + 9 * 3600_000);
  return { id, date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16), capacity };
}

test('キャンセル: 1 枚ずつ・全部。入場済みは残る。空いた枠はまた予約できる', async () => {
  const ev = await newEvent();
  await setBooking(ev.id, { open: true, slots: [{ id: 's1', date: '2099-01-10', time: '13:00', capacity: 3 }] });
  const r = await book(ev.id, { slotId: 's1', quantity: 3 });
  const o = (await getOrder(r.body.orderId)).body;
  assert.equal(o.canCancel, true);
  const [t1, t2, t3] = o.tickets;
  // 1 枚だけキャンセル
  const c1 = await cancel(r.body.orderId, [t3!.id]);
  assert.equal(c1.status, 200, c1.body.message);
  assert.deepEqual([c1.body.quantity, c1.body.cancelled], [2, 1]);
  assert.equal((await call('GET /public/tickets/{id}', { id: t3!.id })).status, 404);
  // 空いた 1 枚は別の人が取れる
  assert.equal((await book(ev.id, { slotId: 's1', quantity: 1 })).status, 201);
  // 1 枚入場してから全部キャンセル → 入場済みは残る
  await call('POST /staff/checkin', { pin: PIN, body: { ticket: t1!.id } });
  const c2 = await cancel(r.body.orderId);
  assert.deepEqual([c2.body.quantity, c2.body.cancelled, c2.body.canCancel], [1, 2, false]);
  assert.equal(c2.body.tickets[0]!.id, t1!.id);
  assert.equal((await cancel(r.body.orderId)).status, 409);
  void t2;
  // 自分でキャンセルさせない設定
  await setBooking(ev.id, { allowCancel: false });
  const r2 = await book(ev.id, { slotId: 's1', quantity: 1 });
  assert.equal((await getOrder(r2.body.orderId)).body.canCancel, false);
  assert.equal((await cancel(r2.body.orderId)).status, 403);
});

test('締め切り: 開始の何分前で予約・キャンセルを止める。締め切った回は「受付終了」で出る', async () => {
  const ev = await newEvent();
  const soon = slotIn('soon', 30);
  const later = slotIn('later', 600);
  assert.equal((await setBooking(ev.id, { closeMinutes: 45 })).status, 400);
  await setBooking(ev.id, { open: true, closeMinutes: 60, slots: [soon, later] });
  const page = await call<PublicBooking>('GET /public/booking/{id}', { id: ev.id });
  assert.deepEqual(page.body.slots.map((s) => [s.id, s.closed]), [['soon', true], ['later', false]]);
  assert.equal(page.body.closeMinutes, 60);
  assert.equal((await book(ev.id, { slotId: 'soon', quantity: 1 })).status, 400);
  const r = await book(ev.id, { slotId: 'later', quantity: 1 });
  assert.equal(r.status, 201);
  // 締め切りを延ばすと (前日まで) キャンセルもできなくなる
  await setBooking(ev.id, { closeMinutes: 1440 });
  assert.equal((await getOrder(r.body.orderId)).body.canCancel, false);
  assert.equal((await cancel(r.body.orderId)).status, 403);
});

test('キャンセル待ち: 満席だけ並べる。空いたら先に並んだ順に (入る枚数の人を) 自動で繰り上げ、メールで知らせる', async () => {
  const ev = await newEvent();
  await setBooking(ev.id, { open: true, slots: [{ id: 's1', date: '2099-01-10', time: '13:00', capacity: 2 }] });
  const wait = (body: Record<string, unknown>) => call<{ waitId: string }>('POST /public/booking/{id}/wait', { id: ev.id, body: { holderName: '待つ 人', quantity: 1, slotId: 's1', ...body } });
  const getWait = (id: string) => call<PublicWait>('GET /public/waits/{id}', { id });
  assert.equal((await wait({})).status, 400); // 受け付けていない
  await setBooking(ev.id, { waitlist: true });
  assert.equal((await wait({})).status, 409); // まだ空きがある
  const full = await book(ev.id, { slotId: 's1', quantity: 2 });
  const big = await wait({ holderName: '大勢', quantity: 2, email: 'big@example.com' });
  await new Promise((r) => setTimeout(r, 3)); // 並んだ順が同じミリ秒にならないように
  const small = await wait({ holderName: '一人', quantity: 1, email: 'one@example.com' });
  assert.equal(big.status, 201, big.body.message);
  assert.deepEqual([(await getWait(big.body.waitId)).body.position, (await getWait(small.body.waitId)).body.position], [1, 2]);
  const page = await call<PublicBooking>('GET /public/booking/{id}', { id: ev.id });
  assert.deepEqual([page.body.slots[0]!.remaining, page.body.slots[0]!.waiting], [0, 2]);
  // 1 枚空いた → 2 枚待ちは入らないので、1 枚待ちが繰り上がる
  sentMails.length = 0;
  const o = (await getOrder(full.body.orderId)).body;
  await cancel(full.body.orderId, [o.tickets[0]!.id]);
  const s = (await getWait(small.body.waitId)).body;
  assert.equal(s.status, 'promoted');
  const promoted = (await getOrder(s.orderId!)).body;
  assert.deepEqual([promoted.holderName, promoted.quantity], ['一人', 1]);
  assert.equal(sentMails.length, 1);
  assert.deepEqual((sentMails[0] as { Destination: { ToAddresses: string[] } }).Destination.ToAddresses, ['one@example.com']);
  assert.match(JSON.stringify(sentMails[0]), new RegExp(`order\\.html\\?order=${s.orderId}`));
  assert.deepEqual([(await getWait(big.body.waitId)).body.status, (await getWait(big.body.waitId)).body.position], ['waiting', 1]);
  // 定員を増やすと、待っている人が繰り上がる
  await setBooking(ev.id, { slots: [{ id: 's1', date: '2099-01-10', time: '13:00', capacity: 4 }] });
  assert.equal((await getWait(big.body.waitId)).body.status, 'promoted');
  const evs = await call<EventItem[]>('GET /events', { claims: ADMIN });
  assert.deepEqual([evs.body[0]!.booking.slots[0]!.booked, evs.body[0]!.booking.slots[0]!.waiting], [4, 0]);
  // 並ぶのをやめる
  const w3 = await wait({ holderName: '三人目' });
  assert.equal(w3.status, 201);
  const stop = await call<PublicWait>('POST /public/waits/{id}/cancel', { id: w3.body.waitId });
  assert.equal(stop.body.status, 'cancelled');
  assert.equal((await call('POST /public/waits/{id}/cancel', { id: w3.body.waitId })).status, 409);
  assert.equal((await call('POST /public/waits/{id}/cancel', { id: big.body.waitId })).status, 409);
});

test('予約の確認メール: メールを入れた予約にだけ送る。名前に URL は入れられない', async () => {
  const ev = await newEvent();
  await setBooking(ev.id, { open: true, venue: '公民館', slots: SLOTS });
  sentMails.length = 0;
  assert.equal((await book(ev.id, { slotId: 's0' })).status, 201);
  assert.equal(sentMails.length, 0);
  const r = await book(ev.id, { slotId: 's0', quantity: 2, email: 'Me@Example.com' });
  assert.equal(r.status, 201, r.body.message);
  assert.equal(sentMails.length, 1);
  const text = JSON.stringify(sentMails[0]);
  assert.match(text, new RegExp(`order\\.html\\?order=${r.body.orderId}`));
  assert.match(text, /mypage\.html/);
  assert.match(text, /公民館/);
  assert.equal((await book(ev.id, { slotId: 's0', holderName: 'http://spam.example' }, '10.9.9.9')).status, 400);
  assert.equal((await book(ev.id, { slotId: 's0', holderName: 'お得 www.spam' }, '10.9.9.9')).status, 400);
});

test('マイページ: メールのリンクで、そのアドレスの予約・キャンセル待ちが見られる', async () => {
  const ev = await newEvent();
  await setBooking(ev.id, { open: true, waitlist: true, slots: [{ id: 's1', date: '2099-01-10', time: '13:00', capacity: 2 }] });
  const a = await book(ev.id, { slotId: 's1', quantity: 2, email: 'fan@example.com' }, '10.1.0.1');
  const w = await call<{ waitId: string }>('POST /public/booking/{id}/wait', { id: ev.id, ip: '10.1.0.2', body: { holderName: '待つ 人', quantity: 1, slotId: 's1', email: 'FAN@example.com' } });
  assert.equal(w.status, 201, w.body.message);
  await book(ev.id, { slotId: 's1', email: 'other@example.com' }, '10.1.0.3'); // 満席なので失敗するが、関係ない
  const link = (email: string, ip = '10.2.0.1') => call<{ ok: boolean }>('POST /public/mypage/link', { ip, body: { email } });

  // 予約のないアドレスにも同じ答え (メールは送らない)
  sentMails.length = 0;
  assert.deepEqual((await link('nobody@example.com')).body, { ok: true });
  assert.equal(sentMails.length, 0);
  assert.equal((await link('not-an-email')).status, 400);

  assert.deepEqual((await link('fan@example.com')).body, { ok: true });
  assert.equal(sentMails.length, 1);
  const token = /mypage\.html#t=([A-Za-z0-9_-]+)/.exec(JSON.stringify(sentMails[0]))?.[1];
  assert.ok(token);
  // トークンそのものは保存しない
  assert.ok(![...store.values()].some((it) => JSON.stringify(it).includes(token!)));

  const me = await call<MyPage>('POST /public/mypage', { body: { token } });
  assert.equal(me.status, 200, me.body.message);
  assert.equal(me.body.email, 'f***@example.com');
  assert.deepEqual(me.body.items.map((i) => [i.kind, i.status, i.quantity]).sort(), [['order', 'active', 2], ['wait', 'waiting', 1]]);
  assert.equal(me.body.items.find((i) => i.kind === 'order')!.id, a.body.orderId);
  assert.equal((await call('POST /public/mypage', { body: { token: 'wrong' } })).status, 401);
  assert.equal((await call('POST /public/mypage', { body: {} })).status, 401);

  // キャンセルするとマイページにも出る。待っていた人は繰り上がって予約になる
  await cancel(a.body.orderId);
  const after = (await call<MyPage>('POST /public/mypage', { body: { token } })).body.items;
  assert.deepEqual(after.map((i) => [i.kind, i.status]).sort(), [['order', 'cancelled'], ['order', 'promoted']]);

  // 期限切れ
  for (const it of store.values()) if (String(it.PK).startsWith('MYPAGE#')) it.expiresAt = '2000-01-01T00:00:00.000Z';
  assert.equal((await call('POST /public/mypage', { body: { token } })).status, 401);

  // 同じ送り元からの頼みすぎは止める
  for (let i = 0; i < 5; i++) assert.equal((await link('fan@example.com', '10.3.0.1')).status, 200);
  assert.equal((await link('fan@example.com', '10.3.0.1')).status, 429);
});

test('複数枚の予約: チケットごとにお名前が入る。2 枚目からのお名前がないと予約できない', async () => {
  const ev = await newEvent();
  await setBooking(ev.id, { open: true, slots: SLOTS });
  assert.equal((await book(ev.id, { slotId: 's0', quantity: 3, guestNames: ['二人目', ''] }, '10.4.0.1')).status, 400);
  assert.equal((await book(ev.id, { slotId: 's0', quantity: 2, guestNames: ['www.spam'] }, '10.4.0.1')).status, 400);
  const r = await book(ev.id, { slotId: 's0', quantity: 3, guestNames: ['二人目', '三人目'] }, '10.4.0.1');
  assert.equal(r.status, 201, r.body.message);
  const o = (await getOrder(r.body.orderId)).body;
  assert.deepEqual(o.tickets.map((t) => t.holderName), ['予約 太郎', '二人目', '三人目']);
  assert.equal(o.holderName, '予約 太郎');
  // 着券の結果にチケット ID が付く (裏メニューで「直前の入場を取り消す」に使う)
  const c = await call<CheckinResult>('POST /staff/checkin', { pin: PIN, body: { ticket: o.tickets[1]!.id } });
  assert.equal(c.body.result, 'ok');
  assert.equal(c.body.result === 'ok' && c.body.ticketId, o.tickets[1]!.id);
  assert.equal(c.body.result === 'ok' && c.body.holderName, '二人目');
});
