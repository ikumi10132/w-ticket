// API と画面で共有する型 (web からも読み込む)

export type TicketStatus = 'unused' | 'used';

/** 管理者が見るチケット */
export interface Ticket {
  id: string;
  eventName: string;
  holderName: string;
  email: string;
  notes: string;
  status: TicketStatus;
  /** ISO 8601 */
  issuedAt: string;
  /** 発行した管理者 (W-SSO のユーザー名) */
  issuedBy: string;
  usedAt: string | null;
  /** スキャナーに入力された担当者名 */
  usedBy: string | null;
  /** 最後にメールで送った日時 */
  emailedAt: string | null;
}

export interface TicketInput {
  eventName: string;
  holderName: string;
  email?: string;
  notes?: string;
}

/** 参加者に見せるチケット (メールアドレス・メモ・担当者は返さない) */
export interface PublicTicket {
  eventName: string;
  holderName: string;
  status: TicketStatus;
  usedAt: string | null;
}

export type CheckinResult =
  | { result: 'ok'; holderName: string; eventName: string }
  | { result: 'already_used'; holderName: string; eventName: string; usedAt: string | null; usedBy: string | null }
  | { result: 'invalid' };

/** メールの設定 (画面の「設定」で変える) */
export interface MailSettings {
  /** 送信元の表示名 (例 wakalabo チケット) */
  fromName: string;
  /** 送信元アドレス。MAIL_DOMAIN (wakalabo.net) のアドレスだけ */
  fromAddress: string;
  /** 返信先 (空なら送信元に返る) */
  replyTo: string;
  /** 本文の最後に付ける一言 (会場の案内など) */
  footer: string;
}

/** 管理者の「設定」画面に返す内容 */
export interface SettingsView {
  mail: MailSettings;
  /** メールを送れるようにデプロイされているか (cdk.json の mail) */
  mailEnabled: boolean;
  /** 送信元に使えるドメイン */
  mailDomain: string;
  /** スタッフ用 PIN が設定済みか (PIN そのものは返さない) */
  staffPinSet: boolean;
  staffPinUpdatedAt: string | null;
}

export interface SettingsInput {
  mail?: Partial<MailSettings>;
  /** 新しいスタッフ用 PIN (変えるときだけ送る) */
  staffPin?: string;
}

export const STAFF_PIN_MIN = 6;
export const STAFF_PIN_MAX = 32;
