// W-ticket の API (API Gateway HTTP API → この Lambda 1 つ)
//
// 管理者 (W-SSO でログイン。admin か app-w-ticket グループ)。管理画面はイベントごと
//   GET  /events                     イベントの一覧 (発行・入場の枚数つき)
//   POST /events                     イベントを作る
//   PUT  /events/{id}                イベントを変える (名前・日付・受付中/終了・スタッフ用 PIN・メール)
//   GET  /events/{id}/tickets        そのイベントのチケット
//   POST /events/{id}/tickets        そのイベントのチケットを発行
//   POST /tickets/{id}/email         チケットの URL をメールで送る
//   GET  /settings                   アプリ共通の設定 (メールの既定の送信元)
//   PUT  /settings                   アプリ共通の設定を変える
// スタッフ (W-SSO は使わない。ヘッダー X-Staff-Pin の PIN で確認。PIN はイベントごとで、PIN からイベントが決まる)
//   POST /staff/session              PIN が正しいか (そのイベントを返す)
//   POST /staff/checkin              着券 (PIN のイベントのチケットだけ)
// 参加者 (ログインなし)
//   GET  /public/tickets/{id}        チケットの表示 (イベント名・日付・氏名・状態だけ)
import { randomUUID } from 'node:crypto';
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyStructuredResultV2,
} from 'aws-lambda';
import * as db from './db.js';
import { extractTicketId, groupsFromClaim, isAddressInDomain, isEmail, isTicketId } from './logic.js';
import { sendTicketMail } from './mail.js';
import { newPinSecret, pinKey } from './pin.js';
import {
  STAFF_PIN_MAX,
  STAFF_PIN_MIN,
  type CheckinResult,
  type EventItem,
  type MailSettings,
  type PublicTicket,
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

function eventView(e: db.StoredEvent, tickets: Ticket[] = []): EventItem {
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
  };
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
      return json(200, events.map((e) => eventView(e, tickets)));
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
      const tickets = create ? [] : await db.listTickets();
      return json(create ? 201 : 200, eventView(next, tickets));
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
  if (r.result === 'ok') return json(200, { result: 'ok', holderName: t.holderName, eventName: ev.name } satisfies CheckinResult);
  return json(200, {
    result: 'already_used',
    holderName: t.holderName,
    eventName: ev.name,
    usedAt: t.usedAt ?? null,
    usedBy: t.usedBy ?? null,
  } satisfies CheckinResult);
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
  };
  return json(200, body);
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    if (event.routeKey === 'GET /public/tickets/{id}') return await publicRoute(event);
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
  nameCache.clear();
};
