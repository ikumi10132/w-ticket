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
  /** 予約 (参加者が予約ページで日時と枚数を選んでチケットを取る)。reserve.html?event=<id> */
  booking: BookingSettings;
  /** 予約で取られた枚数 */
  bookedCount: number;
}

/** 予約の回 (日時と定員) */
export interface Slot {
  /** 英数字 1〜16 文字 */
  id: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM */
  time: string;
  /** 1〜SLOT_CAPACITY_MAX */
  capacity: number;
}

/** 管理画面に見せる回 (予約された枚数つき) */
export interface SlotView extends Slot {
  booked: number;
  /** キャンセル待ちの人数 (組) */
  waiting: number;
}

/** 締め切り (回の開始の何分前まで予約・キャンセルできるか) の選択肢 */
export const CLOSE_OPTIONS: { minutes: number; label: string }[] = [
  { minutes: 0, label: '開始まで' },
  { minutes: 30, label: '開始 30 分前まで' },
  { minutes: 60, label: '開始 1 時間前まで' },
  { minutes: 180, label: '開始 3 時間前まで' },
  { minutes: 1440, label: '前日の同じ時刻まで' },
  { minutes: 2880, label: '2 日前の同じ時刻まで' },
];

/** 予約の設定 */
export interface BookingSettings {
  open: boolean;
  /** 予約ページの紹介文 */
  description: string;
  /** 会場 */
  venue: string;
  /** 1 回の予約で取れる枚数 (1〜ORDER_MAX) */
  maxPerOrder: number;
  /** 合言葉があるか (合言葉そのものは返さない) */
  hasPass: boolean;
  /** メールアドレスを必須にする */
  askEmail: boolean;
  /** 回の開始の何分前で予約・キャンセルを締め切るか (CLOSE_OPTIONS) */
  closeMinutes: number;
  /** 予約した人が自分でキャンセルできる */
  allowCancel: boolean;
  /** 満席の回にキャンセル待ちを受け付ける (空いたら先に並んだ人から自動で繰り上げ) */
  waitlist: boolean;
  slots: SlotView[];
}

export interface EventInput {
  name?: string;
  date?: string;
  status?: EventStatus;
  mail?: Partial<MailSettings>;
  /** 新しいスタッフ用 PIN (変えるときだけ送る) */
  staffPin?: string;
  /** 予約の設定。pass は変えるときだけ送る ('' で合言葉なし)。slots は全部を送る (置き換える) */
  booking?: {
    open?: boolean;
    description?: string;
    venue?: string;
    maxPerOrder?: number;
    askEmail?: boolean;
    pass?: string;
    slots?: Slot[];
    closeMinutes?: number;
    allowCancel?: boolean;
    waitlist?: boolean;
  };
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
  /** booking = 参加者が予約ページから取ったもの (古いチケットには無い = 管理者が発行) */
  source?: 'admin' | 'booking';
  /** 予約の回 (予約で取ったチケットだけ) */
  slotId?: string;
  slotDate?: string;
  slotTime?: string;
  /** 予約 (1 回の予約で取った何枚かをまとめる)。予約番号は orderId の先頭 8 文字 */
  orderId?: string;
  /** 予約の中の何枚目か / 何枚か */
  seq?: number;
  quantity?: number;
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
  /** 予約で取ったチケットだけ */
  slotDate?: string;
  slotTime?: string;
  venue?: string;
  seq?: number;
  quantity?: number;
}

/** 予約ページに見せる回 */
export interface PublicSlot {
  id: string;
  date: string;
  time: string;
  capacity: number;
  remaining: number;
  /** 締め切りを過ぎた (まだ始まっていない) */
  closed: boolean;
  /** 締め切りの日時 (ISO) */
  closesAt: string;
  /** キャンセル待ちの人数 (組) */
  waiting: number;
}

/** 予約ページに見せるイベント */
export interface PublicBooking {
  eventName: string;
  eventDate: string;
  venue: string;
  description: string;
  /** 受け付けているか (イベントが終了・予約を止めたら false) */
  open: boolean;
  needPass: boolean;
  askEmail: boolean;
  maxPerOrder: number;
  closeMinutes: number;
  allowCancel: boolean;
  waitlist: boolean;
  /** これから始まる回だけ (日時の順) */
  slots: PublicSlot[];
}

/** POST /public/booking/{id} */
export interface BookingInput {
  slotId: string;
  quantity: number;
  /** 代表者 (1 枚目) のお名前 */
  holderName: string;
  /** 2 枚目以降のお名前 (枚数 − 1 人分。チケットごとに出る) */
  guestNames?: string[];
  email?: string;
  pass?: string;
}

/** 予約の内容 (予約した人だけが知っている URL で見る) */
export interface PublicOrder {
  orderNo: string;
  eventName: string;
  venue: string;
  slotDate: string;
  slotTime: string;
  holderName: string;
  quantity: number;
  createdAt: string;
  tickets: { id: string; seq: number; holderName: string; status: TicketStatus; usedAt: string | null }[];
  /** キャンセルした枚数 */
  cancelled: number;
  /** 今キャンセルできるか (設定・締め切り・イベントの状態) */
  canCancel: boolean;
  /** キャンセル・予約の締め切り (ISO) */
  closesAt: string;
}

/** マイページの 1 件 (予約かキャンセル待ち) */
export interface MyItem {
  kind: 'order' | 'wait';
  id: string;
  eventName: string;
  venue: string;
  slotDate: string;
  slotTime: string;
  quantity: number;
  /** active = これから / used = 全部入場済み / past = 回が終わった / cancelled / waiting / promoted / expired */
  status: 'active' | 'used' | 'past' | 'cancelled' | WaitStatus;
  /** waiting のとき何番目か */
  position: number;
  createdAt: string;
}

export interface MyPage {
  /** 一部を隠したメールアドレス */
  email: string;
  expiresAt: string;
  items: MyItem[];
}

/** POST /public/booking/{id}/wait (キャンセル待ちに並ぶ) */
export type WaitInput = BookingInput;

export type WaitStatus = 'waiting' | 'promoted' | 'cancelled' | 'expired';

/** キャンセル待ちの状態 (並んだ人だけが知っている URL で見る) */
export interface PublicWait {
  eventName: string;
  venue: string;
  slotDate: string;
  slotTime: string;
  holderName: string;
  quantity: number;
  status: WaitStatus;
  /** waiting のとき、自分より前に並んでいる組の数 + 1 */
  position: number;
  /** 繰り上がったときの予約 */
  orderId: string | null;
  createdAt: string;
  closesAt: string;
  /** 繰り上がったらメールで知らせるか */
  notify: boolean;
}

/** 裏メニュー (スタッフ) に見せるチケット。メールアドレス・メモは返さない */
export interface StaffTicket {
  id: string;
  holderName: string;
  status: TicketStatus;
  usedAt: string | null;
  usedBy: string | null;
  source: 'admin' | 'booking';
  issuedAt: string;
  slotDate?: string;
  slotTime?: string;
  seq?: number;
  quantity?: number;
}

export interface StaffTickets {
  total: number;
  used: number;
  tickets: StaffTicket[];
}

/** スキャナーが PIN で入ったときに返す、そのイベント */
export interface StaffSession {
  eventId: string;
  eventName: string;
  eventDate: string;
}

/** 同じ予約のチケットの入場の数 (複数枚の予約のとき) */
export interface CheckinParty {
  /** このチケットは何枚目か */
  seq: number;
  total: number;
  used: number;
}

export type CheckinResult =
  | { result: 'ok'; ticketId: string; holderName: string; eventName: string; slot?: string; party?: CheckinParty }
  | { result: 'already_used'; holderName: string; eventName: string; usedAt: string | null; usedBy: string | null; slot?: string; party?: CheckinParty }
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

export const SLOT_CAPACITY_MAX = 1000;
export const SLOTS_MAX = 100;
export const ORDER_MAX = 10;
export const BOOKING_PASS_MAX = 40;

export const STAFF_PIN_MIN = 6;
export const STAFF_PIN_MAX = 32;
