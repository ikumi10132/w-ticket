// API と画面で共有する型 (web からも読み込む)

export type TicketStatus = 'unused' | 'used';
export type EventStatus = 'open' | 'closed';

/** メールの送信元と本文の最後に付ける文 */
export interface MailSettings {
  /** 送信元の表示名 (例 wakalabo 受付) */
  fromName: string;
  /** 送信元アドレス。MAIL_DOMAIN (wakalabo.net) のアドレスだけ */
  fromAddress: string;
  /** 返信先 (空なら送信元に返る) */
  replyTo: string;
  /** 本文の最後に付ける文 (会場の案内など) */
  footer: string;
}

/**
 * イベント。スタッフ用 PIN とメールの設定はイベントごと。
 * mail の各項目は空ならアプリ共通の設定 (「設定」タブ) を使う
 */
export interface EventItem {
  id: string;
  name: string;
  /** 開催日 YYYY-MM-DD (任意) */
  date: string;
  /** closed にすると、そのイベントの PIN ではスキャナーに入れず、発行もできない */
  status: EventStatus;
  mail: MailSettings;
  staffPinSet: boolean;
  staffPinUpdatedAt: string | null;
  createdAt: string;
  /** 発行した枚数・入場した枚数 */
  ticketCount: number;
  usedCount: number;
}

export interface EventInput {
  name?: string;
  date?: string;
  status?: EventStatus;
  mail?: Partial<MailSettings>;
  /** 新しいスタッフ用 PIN (変えるときだけ送る) */
  staffPin?: string;
}

/** 管理者が見るチケット */
export interface Ticket {
  id: string;
  /** 古いチケット (イベント機能より前) には無い */
  eventId?: string;
  /** 発行したときのイベント名 */
  eventName: string;
  holderName: string;
  email: string;
  notes: string;
  status: TicketStatus;
  /** ISO 8601 */
  issuedAt: string;
  /** 発行した管理者 (W-SSO のメールアドレス) */
  issuedBy: string;
  usedAt: string | null;
  /** スキャナーに入力された担当者名 */
  usedBy: string | null;
  /** 最後にメールで送った日時 */
  emailedAt: string | null;
}

/** POST /events/{id}/tickets */
export interface TicketInput {
  holderName: string;
  email?: string;
  notes?: string;
}

/** 参加者に見せるチケット (メールアドレス・メモ・担当者は返さない) */
export interface PublicTicket {
  eventName: string;
  eventDate: string;
  holderName: string;
  status: TicketStatus;
  usedAt: string | null;
}

/** スキャナーが PIN で入ったときに返す、そのイベント */
export interface StaffSession {
  eventId: string;
  eventName: string;
  eventDate: string;
}

export type CheckinResult =
  | { result: 'ok'; holderName: string; eventName: string }
  | { result: 'already_used'; holderName: string; eventName: string; usedAt: string | null; usedBy: string | null }
  /** 別のイベントのチケット (着券しない) */
  | { result: 'wrong_event'; holderName: string; eventName: string }
  | { result: 'invalid' };

/** 「設定」タブ (アプリ共通) */
export interface SettingsView {
  /** メールの既定の送信元。イベントで空にした項目はこれを使う */
  mail: MailSettings;
  /** メールを送れるようにデプロイされているか (cdk.json の mail) */
  mailEnabled: boolean;
  /** 送信元に使えるドメイン */
  mailDomain: string;
}

export interface SettingsInput {
  mail?: Partial<MailSettings>;
}

export const STAFF_PIN_MIN = 6;
export const STAFF_PIN_MAX = 32;
