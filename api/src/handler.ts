// W-ticket の API (API Gateway HTTP API → この Lambda 1 つ)
//
// 管理者 (W-SSO でログイン。admin か app-w-ticket グループ)
//   GET  /tickets                発行済みの一覧
//   POST /tickets                発行
//   POST /tickets/{id}/email     チケットの URL をメールで送る
//   GET  /settings               設定 (メールの送信元・スタッフ用 PIN が設定済みか)
//   PUT  /settings               設定を変える
// スタッフ (W-SSO は使わない。ヘッダー X-Staff-Pin の PIN で確認)
//   POST /staff/session          PIN が正しいか
//   POST /staff/checkin          着券
// 参加者 (ログインなし)
//   GET  /public/tickets/{id}    チケットの表示 (イベント名・氏名・状態だけ)
import { randomUUID } from 'node:crypto';
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyStructuredResultV2,
} from 'aws-lambda';
import * as db from './db.js';
import { extractTicketId, groupsFromClaim, isAddressInDomain, isEmail, isTicketId } from './logic.js';
import { sendTicketMail } from './mail.js';
import { hashPin, verifyPin } from './pin.js';
import {
  STAFF_PIN_MAX,
  STAFF_PIN_MIN,
  type CheckinResult,
  type MailSettings,
  type PublicTicket,
  type SettingsView,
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
    staffPinSet: !!s.pinHash,
    staffPinUpdatedAt: s.pinUpdatedAt ?? null,
  };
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
    case 'GET /tickets':
      return json(200, await db.listTickets());

    case 'POST /tickets': {
      const b = parseBody(event);
      const eventName = str(b.eventName);
      const holderName = str(b.holderName);
      const email = str(b.email, 254);
      if (!eventName || !holderName) throw new HttpError(400, 'イベント名と氏名を入力してください');
      if (email && !isEmail(email)) throw new HttpError(400, 'メールアドレスの形が正しくありません');
      const token = header(event, 'authorization').replace(/^Bearer\s+/i, '');
      const ticket: Ticket = {
        id: randomUUID(),
        eventName,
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
      const mail = settingsView(await settings()).mail;
      try {
        await sendTicketMail(ticket, mail, SITE_URL);
      } catch (e) {
        console.error('mail', (e as Error).name, (e as Error).message);
        throw new HttpError(502, `メールを送れませんでした (${(e as Error).name})。設定画面の送信元と、SES の準備を確かめてください`);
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

      if (b.mail && typeof b.mail === 'object') {
        const m = b.mail as Record<string, unknown>;
        const mail: MailSettings = {
          fromName: str(m.fromName, 60),
          fromAddress: str(m.fromAddress, 254).toLowerCase(),
          replyTo: str(m.replyTo, 254),
          footer: str(m.footer, 1000),
        };
        if (!isAddressInDomain(mail.fromAddress, MAIL_DOMAIN)) {
          throw new HttpError(400, `送信元は @${MAIL_DOMAIN} のアドレスにしてください`);
        }
        if (mail.replyTo && !isEmail(mail.replyTo)) throw new HttpError(400, '返信先のメールアドレスの形が正しくありません');
        next.mail = mail;
      }

      if (b.staffPin !== undefined) {
        const pin = typeof b.staffPin === 'string' ? b.staffPin : '';
        if (pin.length < STAFF_PIN_MIN || pin.length > STAFF_PIN_MAX || /\s/.test(pin)) {
          throw new HttpError(400, `スタッフ用 PIN は空白なしの ${STAFF_PIN_MIN}〜${STAFF_PIN_MAX} 文字にしてください`);
        }
        Object.assign(next, hashPin(pin), { pinUpdatedAt: now });
      }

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

async function requireStaff(event: APIGatewayProxyEventV2): Promise<void> {
  const ip = event.requestContext.http?.sourceIp ?? 'unknown';
  const now = Date.now();
  const recent = (failures.get(ip) ?? []).filter((t) => now - t < FAIL_WINDOW);
  if (recent.length >= FAIL_LIMIT) throw new HttpError(429, 'PIN を何度も間違えたため、しばらく待ってからやり直してください');

  const s = await settings();
  if (!s.pinHash) throw new HttpError(503, 'スタッフ用 PIN がまだ設定されていません。管理画面の「設定」で決めてください');
  if (!verifyPin(header(event, 'x-staff-pin'), s.pinHash, s.pinSalt)) {
    failures.set(ip, [...recent, now]);
    await new Promise((r) => setTimeout(r, 500));
    throw new HttpError(401, 'PIN が違います');
  }
  failures.delete(ip);
}

async function staffRoute(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  await requireStaff(event);
  if (event.routeKey === 'POST /staff/session') return json(200, { ok: true });

  const b = parseBody(event);
  const id = extractTicketId(b.ticket);
  const operator = str(b.operator, 40) || null;
  if (!isTicketId(id)) return json(200, { result: 'invalid' } satisfies CheckinResult);
  const r = await db.checkIn(id, new Date().toISOString(), operator);
  if (r.result === 'invalid') return json(200, { result: 'invalid' } satisfies CheckinResult);
  const t = r.ticket;
  if (r.result === 'ok') return json(200, { result: 'ok', holderName: t.holderName, eventName: t.eventName } satisfies CheckinResult);
  return json(200, {
    result: 'already_used',
    holderName: t.holderName,
    eventName: t.eventName,
    usedAt: t.usedAt ?? null,
    usedBy: t.usedBy ?? null,
  } satisfies CheckinResult);
}

// ---------- 参加者 ----------

async function publicRoute(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const id = (event.pathParameters?.id ?? '').toLowerCase();
  const t = isTicketId(id) ? await db.getTicket(id) : null;
  if (!t) throw new HttpError(404, 'チケットが見つかりません');
  const body: PublicTicket = { eventName: t.eventName, holderName: t.holderName, status: t.status, usedAt: t.usedAt ?? null };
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
  failures.clear();
  nameCache.clear();
};
