// DynamoDB に依存しない処理 (テストしやすいように分けている。web からも読み込む)

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * QR に入っている文字列からチケット ID を取り出す。
 * チケットの URL (…?ticket=<id>) でも、ID だけでも動く (旧 GAS 版の extractTicketId_ と同じ仕様)
 */
export function extractTicketId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  const m = trimmed.match(/[?&]ticket=([^&#]+)/);
  if (m) {
    try {
      return decodeURIComponent(m[1]!).trim().toLowerCase();
    } catch {
      return m[1]!.toLowerCase();
    }
  }
  return trimmed.toLowerCase();
}

export const isTicketId = (v: string) => UUID_RE.test(v);

/** 画面に出す短いチケット ID (例 3F2A-9C1B)。チケットの UUID の先頭 8 文字 */
export const shortTicketId = (id: string) => {
  const s = id.replace(/-/g, '').slice(0, 8).toUpperCase();
  return `${s.slice(0, 4)}-${s.slice(4)}`;
};

/** 検索の言葉がチケット ID に当たるか (短い ID・ハイフンなし・大文字小文字は問わない。3 文字以上) */
export function matchesTicketId(id: string, query: string): boolean {
  const q = query.replace(/[\s-]/g, '').toLowerCase();
  return q.length >= 3 && /^[0-9a-f]+$/.test(q) && id.replace(/-/g, '').toLowerCase().startsWith(q);
}
export const isEmail = (v: string) => EMAIL_RE.test(v) && v.length <= 254;

/** 送信元アドレスが、許可したドメイン (wakalabo.net) のものか */
export function isAddressInDomain(address: string, domain: string): boolean {
  if (!isEmail(address) || !domain) return false;
  return address.toLowerCase().endsWith(`@${domain.toLowerCase()}`);
}

/** API Gateway の JWT オーソライザーは cognito:groups を "[admin app-w-ticket]" のような文字列で渡す */
export function groupsFromClaim(claim: unknown): string[] {
  if (Array.isArray(claim)) return claim.map(String);
  if (typeof claim !== 'string') return [];
  return claim
    .replace(/^\[|\]$/g, '')
    .split(/[\s,]+/)
    .map((s) => s.replace(/^"|"$/g, ''))
    .filter(Boolean);
}

export const ticketUrl = (siteUrl: string, id: string) => `${siteUrl.replace(/\/+$/, '')}/ticket.html?ticket=${id}`;

export function formatJst(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

/** 開催日 YYYY-MM-DD → 2026年12月3日(木)。形が違えばそのまま返す */
export function formatDate(ymd: string): string {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return ymd;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const wd = WEEKDAYS[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()];
  return `${y}年${mo}月${d}日(${wd})`;
}

/** 予約の回の表示: 2026年12月24日(木) 10:00 */
export const formatSlot = (date: string, time: string) => `${formatDate(date)} ${time}`.trim();

/** 日本時間の今 (YYYY-MM-DDTHH:MM)。予約の回が始まったかどうかに使う */
export const nowJst = (now = Date.now()) => new Date(now + 9 * 3600_000).toISOString().slice(0, 16);

/** 残りの枚数から、予約ページの印 (◎ ○ △ ×) */
export function availabilityMark(remaining: number, capacity: number): '◎' | '○' | '△' | '×' {
  if (remaining <= 0) return '×';
  if (remaining <= Math.max(3, capacity * 0.2)) return '△';
  if (remaining <= capacity * 0.5) return '○';
  return '◎';
}
