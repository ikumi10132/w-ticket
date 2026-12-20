// W-ticket の API (API Gateway HTTP API → この Lambda 1 つ)
//
// 管理者 (W-SSO でログイン。admin か app-w-ticket グループ)。管理画面はイベントごと
//   GET  /events                     イベントの一覧 (発行・入場の枚数つき)
//   POST /events                     イベントを作る
//   PUT  /events/{id}                イベントを変える (名前・日付・受付中/終了・スタッフ用 PIN・メール)
//   GET  /events/{id}/tickets        そのイベントのチケット
//   POST /events/{id}/tickets        そのイベントのチケットを発行
//   POST /tickets/{id}/email         チケットの URL をメールで送る
//   POST /tickets/{id}/status        入場の状態を手で直す (used / unused)
//   GET  /settings                   アプリ共通の設定 (メールの既定の送信元)
//   PUT  /settings                   アプリ共通の設定を変える
// スタッフ (W-SSO は使わない。ヘッダー X-Staff-Pin の PIN で確認。PIN はイベントごとで、PIN からイベントが決まる)
//   POST /staff/session              PIN が正しいか (そのイベントを返す)
//   POST /staff/checkin              着券 (PIN のイベントのチケットだけ)
//   POST /staff/tickets              裏メニュー: そのイベントのチケットの一覧と入場の数 (メール・メモは返さない)
//   POST /staff/undo                 裏メニュー: 着券の取り消し (使用済み → 未使用)
// 参加者 (ログインなし)
//   GET  /public/tickets/{id}        チケットの表示 (イベント名・日付・氏名・状態だけ)
//   GET  /public/booking/{id}        予約ページ (イベントの紹介・これからの回と残りの枚数)
//   POST /public/booking/{id}        予約する (回と枚数を選ぶ。その場でチケットを枚数分発行する。回の定員まで)
//   GET  /public/orders/{id}         予約の内容 (予約した人だけが知っている URL)
//   POST /public/orders/{id}/cancel  予約をキャンセル (未使用のチケットだけ。締め切りまで)。空いた分はキャンセル待ちを繰り上げる
//   POST /public/booking/{id}/wait   満席の回のキャンセル待ちに並ぶ
//   GET  /public/waits/{id}          キャンセル待ちの状態 (何番目・繰り上がったか)
//   POST /public/waits/{id}/cancel   キャンセル待ちをやめる
//   POST /public/mypage/link         マイページのリンクをメールで送る (予約したことがあるアドレスにだけ。答えはいつも同じ)
//   POST /public/mypage              マイページ (メールのリンクのトークンで、そのアドレスの予約・キャンセル待ちの一覧)
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyStructuredResultV2,
} from 'aws-lambda';
import * as db from './db.js';
import { extractTicketId, formatSlot, groupsFromClaim, isAddressInDomain, isEmail, isTicketId } from './logic.js';
import { bookedMail, mypageMail, promotedMail, sendMail, sendTicketMail } from './mail.js';
import { newPinSecret, pinKey } from './pin.js';
import {
  BOOKING_PASS_MAX,
  CLOSE_OPTIONS,
  ORDER_MAX,
  SLOT_CAPACITY_MAX,
  SLOTS_MAX,
  STAFF_PIN_MAX,
  STAFF_PIN_MIN,
  type CheckinParty,
  type PublicWait,
  type MyItem,
  type MyPage,
  type CheckinResult,
  type EventItem,
  type BookingSettings,
  type MailSettings,
  type PublicBooking,
  type PublicOrder,
  type PublicTicket,
  type Slot,
  type StaffTicket,
  type StaffTickets,
  type SettingsView,
  type StaffSession,
  type Ticket,
} from './types.js';

/** W-SSO のグループ。このグループの人 (と管理者) だけが発行・設定できる */
const APP_GROUP = 'app-w-ticket';
const SITE_URL = process.env.SITE_URL ?? '';
const MAIL_ENABLED = process.env.MAIL_ENABLED === 'true';
const MAIL_DOMAIN = process.env.MAIL_DOMAIN ?? 'wakalabo.net';
const REGION = process.env.AWS_REGION ?? 'ap-southeast-2';

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const json = (statusCode: number, body: unknown): APIGatewayProxyStructuredResultV2 => ({
  statusCode,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  body: JSON.stringify(body),
});

function parseBody(event: APIGatewayProxyEventV2): Record<string, unknown> {
  if (!event.body) return {};
  const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  try {
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* 下でエラーにする */
  }
  throw new HttpError(400, '本文は JSON オブジェクトで送ってください');
}

const str = (v: unknown, max = 100): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const header = (event: APIGatewayProxyEventV2, name: string) => {
  const h = event.headers ?? {};
  return h[name] ?? h[name.toLowerCase()] ?? Object.entries(h).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1] ?? '';
};

// ---------- 設定 (Lambda の中で 30 秒だけ覚えておく) ----------

const SETTINGS_TTL = 30_000;
let settingsCache: { at: number; value: db.StoredSettings } | undefined;

async function settings(now = Date.now()): Promise<db.StoredSettings> {
  if (settingsCache && now - settingsCache.at < SETTINGS_TTL) return settingsCache.value;
  const value = await db.getSettings();
  settingsCache = { at: now, value };
  return value;
}

const defaultMail = (): MailSettings => ({
  fromName: 'W-ticket',
  fromAddress: `ticket@${MAIL_DOMAIN}`,
  replyTo: '',
  footer: '',
});

function settingsView(s: db.StoredSettings): SettingsView {
  return {
    mail: { ...defaultMail(), ...s.mail },
    mailEnabled: MAIL_ENABLED,
    mailDomain: MAIL_DOMAIN,
  };
}

/** メールの項目を確かめる。allowEmpty はイベントの上書き用 (空なら共通の設定を使う) */
function parseMail(v: unknown, allowEmpty: boolean): MailSettings {
  const m = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const mail: MailSettings = {
    fromName: str(m.fromName, 60),
    fromAddress: str(m.fromAddress, 254).toLowerCase(),
    replyTo: str(m.replyTo, 254),
    footer: str(m.footer, 1000),
  };
  if (!(allowEmpty && !mail.fromAddress) && !isAddressInDomain(mail.fromAddress, MAIL_DOMAIN)) {
    throw new HttpError(400, `送信元は @${MAIL_DOMAIN} のアドレスにしてください`);
  }
  if (mail.replyTo && !isEmail(mail.replyTo)) throw new HttpError(400, '返信先のメールアドレスの形が正しくありません');
  return mail;
}

const emptyMail = (): MailSettings => ({ fromName: '', fromAddress: '', replyTo: '', footer: '' });

/** 共通の設定に、イベントで入れた項目を重ねる */
function mailFor(e: db.StoredEvent | null, s: db.StoredSettings): MailSettings {
  const base = settingsView(s).mail;
  if (!e) return base;
  const out = { ...base };
  for (const k of Object.keys(out) as (keyof MailSettings)[]) if (e.mail?.[k]) out[k] = e.mail[k];
  return out;
}

// ---------- イベント ----------

function eventView(e: db.StoredEvent, tickets: Ticket[] = [], waiting: Record<string, number> = {}): EventItem {
  const mine = tickets.filter((t) => belongsTo(t, e));
  return {
    id: e.id,
    name: e.name,
    date: e.date,
    status: e.status,
    mail: { ...emptyMail(), ...e.mail },
    staffPinSet: !!e.pinKey,
    staffPinUpdatedAt: e.pinUpdatedAt ?? null,
    createdAt: e.createdAt,
    ticketCount: mine.length,
    usedCount: mine.filter((t) => t.status === 'used').length,
    booking: bookingView(e, mine, waiting),
    bookedCount: mine.filter((t) => t.source === 'booking').length,
  };
}

const DEFAULT_MAX_PER_ORDER = 4;

/** 回の始まり・締め切り (ミリ秒)。回の日時は日本時間 */
const startMs = (s: Slot) => Date.parse(`${s.date}T${s.time}:00+09:00`);
const closeMs = (s: Slot, bk: db.StoredBooking) => startMs(s) - (bk.closeMinutes ?? 0) * 60_000;

/** 回ごとのキャンセル待ちの人数 */
async function waitingCounts(e: db.StoredEvent): Promise<Record<string, number>> {
  if (!e.booking?.slots.length) return {};
  const out: Record<string, number> = {};
  for (const q of await db.waitQueue(e.id)) out[q.slotId] = (out[q.slotId] ?? 0) + 1;
  return out;
}

function bookingView(e: db.StoredEvent, mine: Ticket[], waiting: Record<string, number>): BookingSettings {
  const b = e.booking;
  return {
    open: !!b?.open,
    description: b?.description ?? '',
    venue: b?.venue ?? '',
    maxPerOrder: b?.maxPerOrder ?? DEFAULT_MAX_PER_ORDER,
    hasPass: !!b?.passKey,
    askEmail: !!b?.askEmail,
    closeMinutes: b?.closeMinutes ?? 0,
    allowCancel: b?.allowCancel ?? true,
    waitlist: !!b?.waitlist,
    slots: (b?.slots ?? []).map((s) => ({ ...s, booked: mine.filter((t) => t.slotId === s.id).length, waiting: waiting[s.id] ?? 0 })),
  };
}

/** 合言葉は全角・半角、大文字・小文字、ひらがな・カタカナを区別しない */
const normalizePass = (v: unknown) =>
  typeof v === 'string'
    ? v
        .normalize('NFKC')
        .trim()
        .toLowerCase()
        .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    : '';

const SLOT_ID_RE = /^[A-Za-z0-9_-]{1,16}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function parseSlots(v: unknown): Slot[] {
  if (!Array.isArray(v)) throw new HttpError(400, '回の一覧が正しくありません');
  if (v.length > SLOTS_MAX) throw new HttpError(400, `回は ${SLOTS_MAX} 個までです`);
  const slots = v.map((raw): Slot => {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const id = typeof r.id === 'string' && SLOT_ID_RE.test(r.id) ? r.id : '';
    const date = str(r.date, 10);
    const time = str(r.time, 5);
    const capacity = Number(r.capacity);
    if (!id) throw new HttpError(400, '回の id が正しくありません');
    if (!DATE_RE.test(date)) throw new HttpError(400, '回の日付は YYYY-MM-DD で入力してください');
    if (!TIME_RE.test(time)) throw new HttpError(400, '回の時刻は HH:MM で入力してください');
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > SLOT_CAPACITY_MAX) throw new HttpError(400, `回の定員は 1〜${SLOT_CAPACITY_MAX} 枚にしてください`);
    return { id, date, time, capacity };
  });
  if (new Set(slots.map((s) => s.id)).size !== slots.length) throw new HttpError(400, '同じ id の回があります');
  return slots.sort((a, b) => `${a.date}T${a.time}`.localeCompare(`${b.date}T${b.time}`));
}

/** 予約の設定を確かめて、今の設定に重ねる。回を変えるときは、予約が入っている回を消したり定員を減らしすぎたりしない */
async function parseBooking(v: unknown, eventId: string, cur: db.StoredEvent['booking']): Promise<db.StoredBooking> {
  const b = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const next: db.StoredBooking = { open: false, description: '', venue: '', maxPerOrder: DEFAULT_MAX_PER_ORDER, askEmail: false, slots: [], ...cur };
  if (b.open !== undefined) next.open = b.open === true;
  if (b.askEmail !== undefined) next.askEmail = b.askEmail === true;
  if (b.allowCancel !== undefined) next.allowCancel = b.allowCancel === true;
  if (b.waitlist !== undefined) next.waitlist = b.waitlist === true;
  if (b.closeMinutes !== undefined) {
    const m = Number(b.closeMinutes);
    if (!CLOSE_OPTIONS.some((o) => o.minutes === m)) throw new HttpError(400, '締め切りの選び方が正しくありません');
    next.closeMinutes = m;
  }
  if (b.description !== undefined) next.description = str(b.description, 2000);
  if (b.venue !== undefined) next.venue = str(b.venue, 100);
  if (b.maxPerOrder !== undefined) {
    const n = Number(b.maxPerOrder);
    if (!Number.isInteger(n) || n < 1 || n > ORDER_MAX) throw new HttpError(400, `1 回の予約の枚数は 1〜${ORDER_MAX} 枚にしてください`);
    next.maxPerOrder = n;
  }
  if (b.pass !== undefined) {
    const pass = normalizePass(b.pass);
    if (pass.length > BOOKING_PASS_MAX) throw new HttpError(400, `合言葉は ${BOOKING_PASS_MAX} 文字までにしてください`);
    if (pass) next.passKey = pinKey(`booking:${pass}`, await secret());
    else delete next.passKey;
  }
  if (b.slots !== undefined) {
    const slots = parseSlots(b.slots);
    const counts = cur?.slots?.length ? await db.slotCounts(eventId) : {};
    for (const old of cur?.slots ?? []) {
      const n = counts[old.id] ?? 0;
      if (!n) continue;
      const kept = slots.find((s) => s.id === old.id);
      const label = formatSlot(old.date, old.time);
      if (!kept) throw new HttpError(400, `${label} の回は予約が入っているので消せません`);
      if (kept.capacity < n) throw new HttpError(400, `${label} の回は ${n} 枚予約されているので、定員を ${n} より少なくできません`);
    }
    next.slots = slots;
  }
  if (next.open && !next.slots.length) throw new HttpError(400, '予約を受け付けるには、回 (日時と定員) を 1 つ以上作ってください');
  return next;
}

/** イベント機能より前のチケット (eventId なし) は、イベント名が同じならそのイベントのものとして扱う */
const belongsTo = (t: Ticket, e: db.StoredEvent) => (t.eventId ? t.eventId === e.id : t.eventName === e.name);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parsePin(v: unknown): string {
  const pin = typeof v === 'string' ? v : '';
  if (pin.length < STAFF_PIN_MIN || pin.length > STAFF_PIN_MAX || /\s/.test(pin)) {
    throw new HttpError(400, `スタッフ用 PIN は空白なしの ${STAFF_PIN_MIN}〜${STAFF_PIN_MAX} 文字にしてください`);
  }
  return pin;
}

let secretCache: string | undefined;
const secret = async () => (secretCache ??= await db.pinSecret(newPinSecret));

async function requireEvent(id: string): Promise<db.StoredEvent> {
  const e = isTicketId(id) ? await db.getEvent(id) : null;
  if (!e) throw new HttpError(404, 'イベントが見つかりません');
  return e;
}

// ---------- 管理者の名前 (発行者として記録する。W-SSO のメールアドレス) ----------

const nameCache = new Map<string, string>();

async function adminName(sub: string, accessToken: string): Promise<string> {
  const hit = nameCache.get(sub);
  if (hit) return hit;
  try {
    const res = await fetch(`https://cognito-idp.${REGION}.amazonaws.com/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': 'AWSCognitoIdentityProviderService.GetUser' },
      body: JSON.stringify({ AccessToken: accessToken }),
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) {
      const u = (await res.json()) as { UserAttributes?: { Name: string; Value: string }[] };
      const email = u.UserAttributes?.find((a) => a.Name === 'email')?.Value;
      if (email) {
        nameCache.set(sub, email);
        return email;
      }
    }
  } catch {
    /* 名前が取れなくても発行はできるようにする */
  }
  return sub;
}

// ---------- 管理者 ----------

async function adminRoute(event: APIGatewayProxyEventV2WithJWTAuthorizer, sub: string): Promise<APIGatewayProxyStructuredResultV2> {
  const id = event.pathParameters?.id ?? '';
  const now = new Date().toISOString();

  switch (event.routeKey) {
    case 'GET /events': {
      const [events, tickets] = await Promise.all([db.listEvents(), db.listTickets()]);
      const waits = await Promise.all(events.map(waitingCounts));
      return json(200, events.map((e, i) => eventView(e, tickets, waits[i])));
    }

    case 'POST /events':
    case 'PUT /events/{id}': {
      const b = parseBody(event);
      const create = event.routeKey === 'POST /events';
      const cur = create ? null : await requireEvent(id);
      const next: db.StoredEvent = cur
        ? { ...cur, updatedAt: now, updatedBy: sub }
        : { id: randomUUID(), name: '', date: '', status: 'open', mail: emptyMail(), createdAt: now, updatedAt: now, updatedBy: sub };
      if (b.name !== undefined || create) next.name = str(b.name);
      if (!next.name) throw new HttpError(400, 'イベント名を入力してください');
      if (b.date !== undefined) next.date = str(b.date, 10);
      if (next.date && !DATE_RE.test(next.date)) throw new HttpError(400, '開催日は YYYY-MM-DD で入力してください');
      if (b.status !== undefined) {
        if (b.status !== 'open' && b.status !== 'closed') throw new HttpError(400, '状態が正しくありません');
        next.status = b.status;
      }
      if (b.mail !== undefined) next.mail = parseMail(b.mail, true);
      if (b.booking !== undefined) next.booking = await parseBooking(b.booking, next.id, cur?.booking);

      let newPinKey: string | undefined;
      if (b.staffPin !== undefined) {
        newPinKey = pinKey(parsePin(b.staffPin), await secret());
        next.pinUpdatedAt = now;
      }
      try {
        await db.saveEvent(next, { create, newPinKey, oldPinKey: cur?.pinKey });
      } catch (e) {
        if (e instanceof db.PinInUseError) throw new HttpError(409, 'この PIN は別のイベントで使われています。別の PIN にしてください');
        throw e;
      }
      if (newPinKey) next.pinKey = newPinKey;
      // 定員を増やした・回を足したときは、キャンセル待ちを繰り上げる
      if (!create && next.booking) for (const s of next.booking.slots) await promoteWaitlist(next, s);
      const tickets = create ? [] : await db.listTickets();
      return json(create ? 201 : 200, eventView(next, tickets, await waitingCounts(next)));
    }

    case 'GET /events/{id}/tickets': {
      const e = await requireEvent(id);
      return json(200, (await db.listTickets()).filter((t) => belongsTo(t, e)));
    }

    case 'POST /events/{id}/tickets': {
      const e = await requireEvent(id);
      if (e.status === 'closed') throw new HttpError(400, 'このイベントは終了しています。発行するには「設定」で受付中に戻してください');
      const b = parseBody(event);
      const holderName = str(b.holderName);
      const email = str(b.email, 254);
      if (!holderName) throw new HttpError(400, '氏名を入力してください');
      if (email && !isEmail(email)) throw new HttpError(400, 'メールアドレスの形が正しくありません');
      const token = header(event, 'authorization').replace(/^Bearer\s+/i, '');
      const ticket: Ticket = {
        id: randomUUID(),
        eventId: e.id,
        eventName: e.name,
        holderName,
        email,
        notes: str(b.notes, 500),
        status: 'unused',
        issuedAt: now,
        issuedBy: await adminName(sub, token),
        usedAt: null,
        usedBy: null,
        emailedAt: null,
        source: 'admin',
      };
      await db.putTicket(ticket);
      return json(201, ticket);
    }

    case 'POST /tickets/{id}/email': {
      if (!MAIL_ENABLED) throw new HttpError(400, 'メールの送信はまだ有効になっていません (README の「メールを送れるようにする」)');
      const ticket = isTicketId(id) ? await db.getTicket(id) : null;
      if (!ticket) throw new HttpError(404, 'チケットが見つかりません');
      if (!ticket.email) throw new HttpError(400, 'このチケットにはメールアドレスがありません');
      const ev = ticket.eventId ? await db.getEvent(ticket.eventId) : null;
      const mail = mailFor(ev, await settings());
      try {
        await sendTicketMail({ ...ticket, eventName: ev?.name ?? ticket.eventName }, ev?.date ?? '', mail, SITE_URL);
      } catch (e) {
        console.error('mail', (e as Error).name, (e as Error).message);
        throw new HttpError(502, `メールを送れませんでした (${(e as Error).name})。送信元の設定と、SES の準備を確かめてください`);
      }
      await db.markEmailed(ticket.id, now);
      return json(200, { ...ticket, emailedAt: now });
    }

    // 入場の状態を手で直す (QR が読めなかった・間違えて読んだ)
    case 'POST /tickets/{id}/status': {
      const want = parseBody(event).status;
      if (want !== 'used' && want !== 'unused') throw new HttpError(400, '状態は used か unused にしてください');
      const found = isTicketId(id) ? await db.getTicket(id) : null;
      if (!found) throw new HttpError(404, 'チケットが見つかりません');
      if (want === 'used') {
        const token = header(event, 'authorization').replace(/^Bearer\s+/i, '');
        const r = await db.checkIn(id, now, `管理画面 (${await adminName(sub, token)})`);
        if (r.result === 'already_used') throw new HttpError(409, 'このチケットはすでに入場済みです');
      } else if (!(await db.undoCheckIn(id))) {
        throw new HttpError(409, 'このチケットはまだ入場していません');
      }
      return json(200, await db.getTicket(id));
    }

    case 'GET /settings':
      return json(200, settingsView(await db.getSettings()));

    case 'PUT /settings': {
      const b = parseBody(event);
      const cur = await db.getSettings();
      const next: db.StoredSettings = { ...cur, updatedAt: now, updatedBy: sub };
      if (b.mail !== undefined) next.mail = parseMail(b.mail, false);
      await db.putSettings(next);
      settingsCache = undefined;
      return json(200, settingsView(next));
    }
  }
  throw new HttpError(404, '見つかりません');
}

// ---------- スタッフ (PIN) ----------

/** PIN を何度も間違えた端末を少し止める (Lambda の中だけで数える。API Gateway のスロットリングと合わせて総当たりを防ぐ) */
const FAIL_WINDOW = 10 * 60_000;
const FAIL_LIMIT = 10;
const failures = new Map<string, number[]>();

/** 同じ送り元からの回数を数える (Lambda の中だけ)。limit 回を超えたら true */
function tooMany(map: Map<string, number[]>, ip: string, limit: number, add: boolean): boolean {
  const now = Date.now();
  const recent = (map.get(ip) ?? []).filter((t) => now - t < FAIL_WINDOW);
  if (add) recent.push(now);
  map.set(ip, recent);
  return recent.length > limit;
}

async function requireStaff(event: APIGatewayProxyEventV2): Promise<db.StoredEvent> {
  const ip = event.requestContext.http?.sourceIp ?? 'unknown';
  const now = Date.now();
  const recent = (failures.get(ip) ?? []).filter((t) => now - t < FAIL_WINDOW);
  if (recent.length >= FAIL_LIMIT) throw new HttpError(429, 'PIN を何度も間違えたため、しばらく待ってからやり直してください');

  const pin = header(event, 'x-staff-pin');
  const key = pin.length >= STAFF_PIN_MIN && pin.length <= STAFF_PIN_MAX ? pinKey(pin, await secret()) : '';
  const eventId = key ? await db.eventIdByPin(key) : null;
  const ev = eventId ? await db.getEvent(eventId) : null;
  if (!ev || ev.pinKey !== key) {
    failures.set(ip, [...recent, now]);
    await new Promise((r) => setTimeout(r, 500));
    throw new HttpError(401, 'PIN が違います');
  }
  failures.delete(ip);
  if (ev.status === 'closed') throw new HttpError(403, `「${ev.name}」は終了しています`);
  return ev;
}

async function staffRoute(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const ev = await requireStaff(event);
  if (event.routeKey === 'POST /staff/session') {
    return json(200, { eventId: ev.id, eventName: ev.name, eventDate: ev.date } satisfies StaffSession);
  }

  // 裏メニュー: 入場の状況 (氏名・状態だけ。メールアドレス・メモは返さない)
  if (event.routeKey === 'POST /staff/tickets') {
    const mine = (await db.listTickets()).filter((t) => belongsTo(t, ev));
    const tickets: StaffTicket[] = mine.map((t) => ({
      id: t.id,
      holderName: t.holderName,
      status: t.status,
      usedAt: t.usedAt ?? null,
      usedBy: t.usedBy ?? null,
      source: t.source === 'booking' ? 'booking' : 'admin',
      issuedAt: t.issuedAt,
      slotDate: t.slotDate,
      slotTime: t.slotTime,
      seq: t.seq,
      quantity: t.quantity,
    }));
    return json(200, { total: tickets.length, used: tickets.filter((t) => t.status === 'used').length, tickets } satisfies StaffTickets);
  }

  // 裏メニュー: 着券の取り消し (間違えて読んだとき)
  if (event.routeKey === 'POST /staff/undo') {
    const id = extractTicketId(parseBody(event).ticket);
    const found = isTicketId(id) ? await db.getTicket(id) : null;
    if (!found || !belongsTo(found, ev)) throw new HttpError(404, 'このイベントのチケットではありません');
    if (!(await db.undoCheckIn(id))) throw new HttpError(409, 'このチケットはまだ入場していません');
    return json(200, { ok: true });
  }

  const b = parseBody(event);
  const id = extractTicketId(b.ticket);
  const operator = str(b.operator, 40) || null;
  const found = isTicketId(id) ? await db.getTicket(id) : null;
  if (!found) return json(200, { result: 'invalid' } satisfies CheckinResult);
  // 別のイベントのチケットは着券しない (イベントは発行したあと変わらないので、先に読んで確かめてよい)
  if (!belongsTo(found, ev)) {
    const other = found.eventId ? await db.getEvent(found.eventId) : null;
    return json(200, { result: 'wrong_event', holderName: found.holderName, eventName: other?.name ?? found.eventName } satisfies CheckinResult);
  }
  const r = await db.checkIn(id, new Date().toISOString(), operator);
  if (r.result === 'invalid') return json(200, { result: 'invalid' } satisfies CheckinResult);
  const t = r.ticket;
  const slot = t.slotDate && t.slotTime ? formatSlot(t.slotDate, t.slotTime) : undefined;
  const party = await partyOf(t);
  if (r.result === 'ok') return json(200, { result: 'ok', ticketId: t.id, holderName: t.holderName, eventName: ev.name, slot, party } satisfies CheckinResult);
  return json(200, {
    result: 'already_used',
    holderName: t.holderName,
    eventName: ev.name,
    usedAt: t.usedAt ?? null,
    usedBy: t.usedBy ?? null,
    slot,
    party,
  } satisfies CheckinResult);
}

/** 複数枚の予約なら、同じ予約の何枚が入ったか (1 枚ずつ入場できる。残りの人は後から来てもよい) */
async function partyOf(t: Ticket): Promise<CheckinParty | undefined> {
  if (!t.orderId || !t.quantity || t.quantity < 2) return undefined;
  const order = await db.getOrder(t.orderId);
  if (!order) return undefined;
  const all = await Promise.all(order.ticketIds.map((x) => (x === t.id ? Promise.resolve(t) : db.getTicket(x))));
  return { seq: t.seq ?? 0, total: order.ticketIds.length, used: all.filter((x) => x?.status === 'used').length };
}

// ---------- 参加者 ----------

async function publicRoute(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const id = (event.pathParameters?.id ?? '').toLowerCase();
  const t = isTicketId(id) ? await db.getTicket(id) : null;
  if (!t) throw new HttpError(404, 'チケットが見つかりません');
  const ev = t.eventId ? await db.getEvent(t.eventId) : null;
  const body: PublicTicket = {
    eventName: ev?.name ?? t.eventName,
    eventDate: ev?.date ?? '',
    holderName: t.holderName,
    status: t.status,
    usedAt: t.usedAt ?? null,
    ...(t.source === 'booking' && {
      slotDate: t.slotDate,
      slotTime: t.slotTime,
      venue: ev?.booking?.venue || undefined,
      seq: t.seq,
      quantity: t.quantity,
    }),
  };
  return json(200, body);
}

// ---------- 予約 (ログインなし) ----------

const URL_LIKE = /https?:|www\.|:\/\/|\.(com|net|jp|org|io|xyz|ru|cn)\b/i;

/** 予約の回数 (送り元ごと)。10 分に BOOK_LIMIT 回まで。合言葉の間違いもここで数える */
const BOOK_LIMIT = 5;
const PASS_FAIL_LIMIT = 10;
const bookings = new Map<string, number[]>();
const passFailures = new Map<string, number[]>();

/** 送り元の確かめ (合言葉・回数) と、予約・キャンセル待ちの入力のチェック */
async function readBookingInput(event: APIGatewayProxyEventV2, ev: db.StoredEvent, bk: db.StoredBooking) {
  const ip = event.requestContext.http?.sourceIp ?? 'unknown';
  if (ev.status !== 'open') throw new HttpError(403, 'このイベントの受付は終了しました');
  if (tooMany(passFailures, ip, PASS_FAIL_LIMIT - 1, false) || tooMany(bookings, ip, BOOK_LIMIT - 1, false)) {
    throw new HttpError(429, '予約が多すぎます。しばらく待ってからやり直してください');
  }
  const b = parseBody(event);
  if (bk.passKey && pinKey(`booking:${normalizePass(b.pass)}`, await secret()) !== bk.passKey) {
    tooMany(passFailures, ip, PASS_FAIL_LIMIT, true);
    await new Promise((r) => setTimeout(r, 500));
    throw new HttpError(401, '合言葉が違います');
  }
  const slot = bk.slots.find((s) => s.id === b.slotId);
  if (!slot || Date.now() >= closeMs(slot, bk)) throw new HttpError(400, 'この回の受付は締め切りました。ほかの回を選んでください');
  const qty = Number(b.quantity);
  if (!Number.isInteger(qty) || qty < 1 || qty > bk.maxPerOrder) throw new HttpError(400, `枚数は 1〜${bk.maxPerOrder} 枚で選んでください`);
  const holderName = str(b.holderName, 60);
  const email = str(b.email, 254);
  if (!holderName) throw new HttpError(400, 'お名前を入力してください');
  // 名前は確認メールにそのまま入るので、URL を入れて迷惑メールに使われないようにする
  if (URL_LIKE.test(holderName)) throw new HttpError(400, 'お名前に URL は入れられません');
  // 2 枚目以降のお名前 (チケットごと)。古い画面から来たときは代表者の名前を使う
  const rawGuests = Array.isArray(b.guestNames) ? b.guestNames : null;
  const guestNames = Array.from({ length: qty - 1 }, (_, i) => (rawGuests ? str(rawGuests[i], 60) : holderName));
  if (guestNames.some((n) => !n)) throw new HttpError(400, '2 枚目からのお名前も入力してください');
  if (guestNames.some((n) => URL_LIKE.test(n))) throw new HttpError(400, 'お名前に URL は入れられません');
  if (bk.askEmail && !email) throw new HttpError(400, 'メールアドレスを入力してください');
  if (email && !isEmail(email)) throw new HttpError(400, 'メールアドレスの形が正しくありません');
  return { ip, slot, qty, holderName, guestNames, email };
}

/** 枠を取ったあとで、チケットを枚数分と予約を作る */
async function createOrder(ev: db.StoredEvent, slot: Slot, qty: number, holderName: string, guestNames: string[], email: string, waitId?: string): Promise<string> {
  const issuedAt = new Date().toISOString();
  const orderId = randomUUID();
  const tickets: Ticket[] = Array.from({ length: qty }, (_, i) => ({
    id: randomUUID(),
    eventId: ev.id,
    eventName: ev.name,
    holderName: i === 0 ? holderName : guestNames[i - 1] || holderName,
    email,
    notes: '',
    status: 'unused',
    issuedAt,
    issuedBy: `${waitId ? 'キャンセル待ち' : '予約'} ${orderNo(orderId)}`,
    usedAt: null,
    usedBy: null,
    emailedAt: null,
    source: 'booking',
    slotId: slot.id,
    slotDate: slot.date,
    slotTime: slot.time,
    orderId,
    seq: i + 1,
    quantity: qty,
  }));
  try {
    for (const t of tickets) await db.putTicket(t);
    await db.putOrder({ id: orderId, eventId: ev.id, slotId: slot.id, holderName, email, ticketIds: tickets.map((t) => t.id), createdAt: issuedAt, ...(waitId && { waitId }) });
    // マイページの一覧に入れる (繰り上げの予約は、元のキャンセル待ちから見えるので入れない)
    if (email && !waitId) await db.putMailRef(await mailKey(email), { kind: 'order', id: orderId }, issuedAt);
  } catch (e) {
    await db.releaseSeats(ev.id, slot.id, qty);
    throw e;
  }
  return orderId;
}

async function bookingRoute(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const id = (event.pathParameters?.id ?? '').toLowerCase();
  const ev = isTicketId(id) ? await db.getEvent(id) : null;
  // 予約を受け付けていないイベントは、あることも分からないようにする
  if (!ev || !ev.booking?.open) throw new HttpError(404, '予約ページが見つかりません。URL を確かめてください');
  const bk = ev.booking;
  const now = Date.now();

  if (event.routeKey === 'GET /public/booking/{id}') {
    const [counts, waiting] = await Promise.all([db.slotCounts(ev.id), bk.waitlist ? waitingCounts(ev) : Promise.resolve({} as Record<string, number>)]);
    const body: PublicBooking = {
      eventName: ev.name,
      eventDate: ev.date,
      venue: bk.venue,
      description: bk.description,
      open: ev.status === 'open',
      needPass: !!bk.passKey,
      askEmail: bk.askEmail,
      maxPerOrder: bk.maxPerOrder,
      closeMinutes: bk.closeMinutes ?? 0,
      allowCancel: bk.allowCancel ?? true,
      waitlist: !!bk.waitlist,
      // 始まった回は出さない。締め切った回は「受付終了」で出す
      slots: bk.slots
        .filter((s) => startMs(s) > now)
        .map((s) => ({
          id: s.id,
          date: s.date,
          time: s.time,
          capacity: s.capacity,
          remaining: Math.max(0, s.capacity - (counts[s.id] ?? 0)),
          closed: now >= closeMs(s, bk),
          closesAt: new Date(closeMs(s, bk)).toISOString(),
          waiting: waiting[s.id] ?? 0,
        })),
    };
    return json(200, body);
  }

  const { ip, slot, qty, holderName, guestNames, email } = await readBookingInput(event, ev, bk);

  // POST /public/booking/{id}/wait: キャンセル待ちに並ぶ (今は取れないときだけ)
  if (event.routeKey === 'POST /public/booking/{id}/wait') {
    if (!bk.waitlist) throw new HttpError(400, 'このイベントはキャンセル待ちを受け付けていません');
    const left = slot.capacity - ((await db.slotCounts(ev.id))[slot.id] ?? 0);
    if (left >= qty) throw new HttpError(409, 'この回はまだ空きがあります。そのまま予約してください');
    if ((await db.waitQueue(ev.id, slot.id)).length >= WAIT_MAX) throw new HttpError(409, 'この回のキャンセル待ちはいっぱいです');
    tooMany(bookings, ip, BOOK_LIMIT, true);
    const w: db.StoredWait = { id: randomUUID(), eventId: ev.id, slotId: slot.id, holderName, guestNames, email, quantity: qty, status: 'waiting', createdAt: new Date().toISOString() };
    await db.putWait(w);
    if (email) await db.putMailRef(await mailKey(email), { kind: 'wait', id: w.id }, w.createdAt);
    return json(201, { waitId: w.id });
  }

  // POST /public/booking/{id}
  if (!(await db.takeSeats(ev.id, slot.id, qty, slot.capacity))) {
    throw new HttpError(409, `${formatSlot(slot.date, slot.time)} の回は残りが足りません。枚数を減らすか、ほかの回を選んでください`);
  }
  tooMany(bookings, ip, BOOK_LIMIT, true);
  const orderId = await createOrder(ev, slot, qty, holderName, guestNames, email);
  if (email && MAIL_ENABLED) {
    try {
      if (await db.countMail(await mailKey(email), todayJst(), MAIL_PER_DAY)) {
        const mail = mailFor(ev, await settings());
        const cancelUntil = (bk.allowCancel ?? true) ? formatJst(closeMs(slot, bk)) : null;
        const m = bookedMail({ holderName, eventName: ev.name, slot: formatSlot(slot.date, slot.time), venue: bk.venue, quantity: qty, orderId, orderNo: orderNo(orderId), cancelUntil }, mail, SITE_URL);
        await sendMail(email, m, mail);
      }
    } catch (e) {
      // メールが送れなくても予約はできている (画面と order.html で見られる)
      console.error('booked mail', (e as Error).name, (e as Error).message);
    }
  }
  return json(201, { orderId });
}

/** 1 つのアドレスに 1 日に送るメールの数 (予約の確認・マイページのリンク)。迷惑メールの踏み台にされないように */
const MAIL_PER_DAY = 10;

/** メールアドレスのキー (アドレスそのものはキーに入れない) */
const mailKey = async (email: string) => pinKey(`mail:${email.trim().toLowerCase()}`, await secret());

const todayJst = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
/** 日本時間の「12/20 (日) 13:00」 */
function formatJst(ms: number): string {
  const d = new Date(ms + 9 * 3600_000);
  const iso = d.toISOString();
  return `${formatSlot(iso.slice(0, 10), iso.slice(11, 16))}`;
}

/** 1 つの回に並べるキャンセル待ちの組の数 */
const WAIT_MAX = 200;

/**
 * 空いた枠に、キャンセル待ちを先に並んだ順に繰り上げる (入る枚数の人だけ。入らない人はそのまま待つ)。
 * 締め切りを過ぎた回・終了したイベントでは繰り上げない。メールを入れた人にだけお知らせを 1 通送る
 */
async function promoteWaitlist(ev: db.StoredEvent, slot: Slot): Promise<void> {
  const bk = ev.booking;
  if (!bk || ev.status !== 'open' || Date.now() >= closeMs(slot, bk)) return;
  const queue = await db.waitQueue(ev.id, slot.id);
  for (const q of queue) {
    const w = await db.getWait(q.waitId);
    if (!w || w.status !== 'waiting') continue;
    if (!(await db.takeSeats(ev.id, slot.id, w.quantity, slot.capacity))) continue;
    // 同時に繰り上げても二重にならないように、先に印を付ける
    if (!(await db.claimWait(w.id))) {
      await db.releaseSeats(ev.id, slot.id, w.quantity);
      continue;
    }
    const orderId = await createOrder(ev, slot, w.quantity, w.holderName, w.guestNames ?? [], w.email, w.id);
    await db.finishWait({ ...w, status: 'promoted', orderId });
    if (w.email && MAIL_ENABLED) {
      try {
        const m = promotedMail({ holderName: w.holderName, eventName: ev.name, slot: formatSlot(slot.date, slot.time), quantity: w.quantity, orderId }, mailFor(ev, await settings()), SITE_URL);
        await sendMail(w.email, m, mailFor(ev, await settings()));
      } catch (e) {
        console.error('promoted mail', (e as Error).name, (e as Error).message);
      }
    }
  }
}

/** 予約番号 (画面に出す短いもの)。URL の orderId そのものは長い乱数 */
const orderNo = (orderId: string) => orderId.replace(/-/g, '').slice(0, 8).toUpperCase();

async function orderRoute(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const id = (event.pathParameters?.id ?? '').toLowerCase();
  let o = isTicketId(id) ? await db.getOrder(id) : null;
  if (!o) throw new HttpError(404, '予約が見つかりません。URL を確かめてください');
  const ev = await db.getEvent(o.eventId);
  const bk = ev?.booking;
  const slot = bk?.slots.find((s) => s.id === o!.slotId);
  const canCancel = !!(ev && bk && slot && ev.status === 'open' && (bk.allowCancel ?? true) && Date.now() < closeMs(slot, bk));

  if (event.routeKey === 'POST /public/orders/{id}/cancel') {
    if (!canCancel || !ev || !slot) throw new HttpError(403, 'この予約は、もうキャンセルできません (締め切りを過ぎたか、キャンセルを受け付けていません)');
    const want = parseBody(event).tickets;
    const targets = Array.isArray(want) ? o.ticketIds.filter((t) => want.includes(t)) : o.ticketIds;
    let n = 0;
    const left: string[] = [];
    for (const t of o.ticketIds) {
      if (targets.includes(t) && (await db.deleteUnusedTicket(t))) n++;
      else left.push(t);
    }
    if (!n) throw new HttpError(409, 'キャンセルできるチケットがありません (入場済みのチケットはキャンセルできません)');
    await db.releaseSeats(ev.id, slot.id, n);
    o = { ...o, ticketIds: left, cancelled: (o.cancelled ?? 0) + n, cancelledAt: new Date().toISOString() };
    await db.saveOrder(o);
    await promoteWaitlist(ev, slot);
  }

  const tickets = (await Promise.all(o.ticketIds.map((t) => db.getTicket(t)))).filter((t): t is Ticket => !!t);
  const first = tickets[0];
  const body: PublicOrder = {
    orderNo: orderNo(o.id),
    eventName: ev?.name ?? first?.eventName ?? '',
    venue: bk?.venue ?? '',
    slotDate: slot?.date ?? first?.slotDate ?? '',
    slotTime: slot?.time ?? first?.slotTime ?? '',
    holderName: o.holderName,
    quantity: o.ticketIds.length,
    createdAt: o.createdAt,
    tickets: tickets.map((t) => ({ id: t.id, seq: t.seq ?? 1, holderName: t.holderName, status: t.status, usedAt: t.usedAt ?? null })).sort((a, b) => a.seq - b.seq),
    cancelled: o.cancelled ?? 0,
    canCancel: canCancel && tickets.some((t) => t.status === 'unused'),
    closesAt: slot && bk ? new Date(closeMs(slot, bk)).toISOString() : '',
  };
  return json(200, body);
}

async function waitRoute(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const id = (event.pathParameters?.id ?? '').toLowerCase();
  let w = isTicketId(id) ? await db.getWait(id) : null;
  if (!w) throw new HttpError(404, 'キャンセル待ちが見つかりません。URL を確かめてください');
  const ev = await db.getEvent(w.eventId);
  const bk = ev?.booking;
  const slot = bk?.slots.find((s) => s.id === w!.slotId);
  const live = !!(ev && bk && slot && ev.status === 'open' && Date.now() < closeMs(slot, bk));

  if (event.routeKey === 'POST /public/waits/{id}/cancel') {
    if (w.status !== 'waiting') throw new HttpError(409, w.status === 'promoted' ? 'もう繰り上がって予約が取れています。やめるときは予約の内容のページでキャンセルしてください' : 'このキャンセル待ちはもう終わっています');
    w = { ...w, status: 'cancelled' };
    await db.finishWait(w);
  }

  let position = 0;
  if (w.status === 'waiting' && live) {
    const queue = await db.waitQueue(w.eventId, w.slotId);
    position = queue.findIndex((q) => q.waitId === w!.id) + 1;
  }
  const body: PublicWait = {
    eventName: ev?.name ?? '',
    venue: bk?.venue ?? '',
    slotDate: slot?.date ?? '',
    slotTime: slot?.time ?? '',
    holderName: w.holderName,
    quantity: w.quantity,
    status: w.status === 'waiting' && !live ? 'expired' : w.status === 'promoting' ? 'waiting' : w.status,
    position,
    orderId: w.orderId ?? null,
    createdAt: w.createdAt,
    closesAt: slot && bk ? new Date(closeMs(slot, bk)).toISOString() : '',
    notify: !!w.email,
  };
  return json(200, body);
}

// ---------- マイページ (メールのリンク) ----------

const MYPAGE_DAYS = 7;
const MYPAGE_LINK_LIMIT = 5;
const mypageLinks = new Map<string, number[]>();
const hashToken = (t: string) => createHash('sha256').update(t).digest('base64url');

/** a***@example.com */
const maskEmail = (e: string) => {
  const [user = '', domain = ''] = e.split('@');
  return `${user.slice(0, 1)}***@${domain}`;
};

async function mypageRoute(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const b = parseBody(event);

  if (event.routeKey === 'POST /public/mypage/link') {
    if (!MAIL_ENABLED) throw new HttpError(503, 'いまはメールを送れません。予約のときの画面か、この端末に残っている予約から確認してください');
    const ip = event.requestContext.http?.sourceIp ?? 'unknown';
    if (tooMany(mypageLinks, ip, MYPAGE_LINK_LIMIT, true)) throw new HttpError(429, '回数が多すぎます。しばらく待ってからやり直してください');
    const email = str(b.email, 254);
    if (!isEmail(email)) throw new HttpError(400, 'メールアドレスの形が正しくありません');
    const key = await mailKey(email);
    // 予約があるかどうかは答えに出さない (だれのアドレスで予約があるか分からないように)
    if ((await db.mailRefs(key)).length && (await db.countMail(key, todayJst(), MAIL_PER_DAY))) {
      const token = randomBytes(24).toString('base64url');
      const expiresAt = new Date(Date.now() + MYPAGE_DAYS * 86400_000).toISOString();
      await db.putMypageToken(hashToken(token), { mailKey: key, email: email.toLowerCase(), expiresAt });
      try {
        const mail = mailFor(null, await settings());
        // トークンは # の後ろに置く (サーバーのログや Referer に残さない)
        await sendMail(email, mypageMail(`${SITE_URL.replace(/\/+$/, '')}/mypage.html#t=${token}`, formatJst(Date.parse(expiresAt)), mail), mail);
      } catch (e) {
        console.error('mypage mail', (e as Error).name, (e as Error).message);
      }
    }
    return json(200, { ok: true });
  }

  // POST /public/mypage
  const token = str(b.token, 100);
  const t = token ? await db.getMypageToken(hashToken(token)) : null;
  if (!t || Date.parse(t.expiresAt) <= Date.now()) throw new HttpError(401, 'リンクの期限が切れています。もう一度メールでリンクを受け取ってください');
  const refs = (await db.mailRefs(t.mailKey)).reverse().slice(0, 50);
  const now = Date.now();
  const events = new Map<string, db.StoredEvent | null>();
  const eventOf = async (id: string) => {
    if (!events.has(id)) events.set(id, await db.getEvent(id));
    return events.get(id) ?? null;
  };
  const items: MyItem[] = [];
  for (const r of refs) {
    if (r.kind === 'order') {
      const o = await db.getOrder(r.id);
      if (!o) continue;
      const ev = await eventOf(o.eventId);
      const slot = ev?.booking?.slots.find((s) => s.id === o.slotId);
      const tickets = (await Promise.all(o.ticketIds.map((id) => db.getTicket(id)))).filter((x): x is Ticket => !!x);
      const first = tickets[0];
      const slotDate = slot?.date ?? first?.slotDate ?? '';
      const slotTime = slot?.time ?? first?.slotTime ?? '';
      const status: MyItem['status'] = !tickets.length
        ? 'cancelled'
        : tickets.every((x) => x.status === 'used')
          ? 'used'
          : slotDate && startMs({ id: '', date: slotDate, time: slotTime, capacity: 0 }) + 6 * 3600_000 < now
            ? 'past'
            : 'active';
      items.push({ kind: 'order', id: o.id, eventName: ev?.name ?? first?.eventName ?? '', venue: ev?.booking?.venue ?? '', slotDate, slotTime, quantity: tickets.length || (o.cancelled ?? 0), status, position: 0, createdAt: o.createdAt });
    } else {
      const w = await db.getWait(r.id);
      if (!w) continue;
      const ev = await eventOf(w.eventId);
      const bk = ev?.booking;
      const slot = bk?.slots.find((s) => s.id === w.slotId);
      const live = !!(ev && bk && slot && ev.status === 'open' && now < closeMs(slot, bk));
      let position = 0;
      if (w.status === 'waiting' && live) position = (await db.waitQueue(w.eventId, w.slotId)).findIndex((q) => q.waitId === w.id) + 1;
      // 繰り上がったら、できた予約のほうを出す
      const status: MyItem['status'] = w.status === 'waiting' && !live ? 'expired' : w.status === 'promoting' ? 'waiting' : w.status;
      items.push({ kind: w.status === 'promoted' && w.orderId ? 'order' : 'wait', id: w.status === 'promoted' && w.orderId ? w.orderId : w.id, eventName: ev?.name ?? '', venue: bk?.venue ?? '', slotDate: slot?.date ?? '', slotTime: slot?.time ?? '', quantity: w.quantity, status, position, createdAt: w.createdAt });
    }
  }
  const body: MyPage = { email: maskEmail(t.email), expiresAt: t.expiresAt, items };
  return json(200, body);
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    if (event.routeKey === 'GET /public/tickets/{id}') return await publicRoute(event);
    if (event.routeKey.includes(' /public/booking/{id}')) return await bookingRoute(event);
    if (event.routeKey.includes(' /public/orders/{id}')) return await orderRoute(event);
    if (event.routeKey.includes(' /public/waits/{id}')) return await waitRoute(event);
    if (event.routeKey.startsWith('POST /public/mypage')) return await mypageRoute(event);
    if (event.routeKey.startsWith('POST /staff/')) return await staffRoute(event);

    const claims = (event as APIGatewayProxyEventV2WithJWTAuthorizer).requestContext.authorizer?.jwt?.claims;
    const sub = typeof claims?.sub === 'string' ? claims.sub : undefined;
    if (!sub) throw new HttpError(401, 'ログインが必要です');
    const groups = groupsFromClaim(claims?.['cognito:groups']);
    if (!groups.includes('admin') && !groups.includes(APP_GROUP)) {
      throw new HttpError(403, 'W-ticket を使う権限がありません。ダッシュボード (apps.wakalabo.net) の管理者に追加してもらってください');
    }
    return await adminRoute(event as APIGatewayProxyEventV2WithJWTAuthorizer, sub);
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { message: e.message });
    console.error(e);
    return json(500, { message: 'サーバーでエラーが起きました' });
  }
}

/** テスト用 */
export const resetForTest = () => {
  settingsCache = undefined;
  secretCache = undefined;
  failures.clear();
  bookings.clear();
  passFailures.clear();
  mypageLinks.clear();
  nameCache.clear();
};
