// DynamoDB (1 テーブル) の読み書き
//
// PK               SK          内容
// TICKET#<id>      TICKET      チケット (GSI1PK = TICKET、GSI1SK = 発行日時 で一覧を新しい順に出す)
// EVENT#<id>       EVENT       イベント (GSI1PK = EVENT、GSI1SK = 作成日時)。スタッフ用 PIN はイベントごと
// PIN#<pinKey>     PIN         PIN からイベントを引くための項目 (pinKey は PIN の HMAC。PIN そのものは置かない)
// EVENT#<id>       SLOT#<回>   その回で予約された枚数 (n)。定員を超えないように、条件付きで足す
// ORDER#<id>       ORDER       予約 (何枚かのチケットをまとめる)。予約した人だけが知っている URL で見る
// PINSECRET        PINSECRET   pinKey を作る秘密の鍵 (最初に使うときに作る)
// SETTINGS         SETTINGS    アプリ共通の設定 (メールの既定の送信元)
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { EventStatus, MailSettings, Slot, Ticket } from './types.js';

const TABLE = process.env.TABLE_NAME ?? 'ticket';
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

const ticketKey = (id: string) => ({ PK: `TICKET#${id}`, SK: 'TICKET' });
const eventKey = (id: string) => ({ PK: `EVENT#${id}`, SK: 'EVENT' });
const pinItemKey = (key: string) => ({ PK: `PIN#${key}`, SK: 'PIN' });
const SETTINGS_KEY = { PK: 'SETTINGS', SK: 'SETTINGS' };
const SECRET_KEY = { PK: 'PINSECRET', SK: 'PINSECRET' };

function strip<T>(item: Record<string, unknown>): T {
  const { PK: _pk, SK: _sk, GSI1PK: _g1, GSI1SK: _g2, ...rest } = item;
  return rest as unknown as T;
}

const isConditionFailed = (e: unknown) =>
  e instanceof ConditionalCheckFailedException || (e as Error).name === 'ConditionalCheckFailedException';

async function queryAll(pk: string, limit: number): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const res = await doc.send(
      new QueryCommand({
        TableName: TABLE,
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': pk },
        ScanIndexForward: false,
        ExclusiveStartKey: start,
      }),
    );
    items.push(...(res.Items ?? []));
    start = res.LastEvaluatedKey;
  } while (start && items.length < limit);
  return items.slice(0, limit);
}

// ---------- チケット ----------

export async function putTicket(t: Ticket): Promise<void> {
  await doc.send(
    new PutCommand({
      TableName: TABLE,
      Item: { ...ticketKey(t.id), GSI1PK: 'TICKET', GSI1SK: `${t.issuedAt}#${t.id}`, ...t },
      ConditionExpression: 'attribute_not_exists(PK)',
    }),
  );
}

export async function getTicket(id: string): Promise<Ticket | null> {
  const res = await doc.send(new GetCommand({ TableName: TABLE, Key: ticketKey(id) }));
  return res.Item ? strip<Ticket>(res.Item) : null;
}

/** 新しい順。limit 件まで */
export async function listTickets(limit = 5000): Promise<Ticket[]> {
  return (await queryAll('TICKET', limit)).map((x) => strip<Ticket>(x));
}

export async function markEmailed(id: string, at: string): Promise<void> {
  await doc.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: ticketKey(id),
      UpdateExpression: 'SET emailedAt = :at',
      ConditionExpression: 'attribute_exists(PK)',
      ExpressionAttributeValues: { ':at': at },
    }),
  );
}

/** 着券の取り消し。「使用済み」のときだけ「未使用」に戻す。戻せたら true */
export async function undoCheckIn(id: string): Promise<boolean> {
  try {
    await doc.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: ticketKey(id),
        UpdateExpression: 'SET #s = :unused, usedAt = :null, usedBy = :null',
        ConditionExpression: 'attribute_exists(PK) AND #s = :used',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':used': 'used', ':unused': 'unused', ':null': null },
      }),
    );
    return true;
  } catch (e) {
    if (isConditionFailed(e)) return false;
    throw e;
  }
}

/**
 * 着券。「未使用」のときだけ「使用済み」にする (1 回の条件付き更新なので、2 台で同時に読んでも 1 回しか通らない)
 */
export async function checkIn(
  id: string,
  usedAt: string,
  usedBy: string | null,
): Promise<{ result: 'ok' | 'already_used'; ticket: Ticket } | { result: 'invalid' }> {
  try {
    const res = await doc.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: ticketKey(id),
        UpdateExpression: 'SET #s = :used, usedAt = :at, usedBy = :by',
        ConditionExpression: 'attribute_exists(PK) AND #s = :unused',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':used': 'used', ':unused': 'unused', ':at': usedAt, ':by': usedBy },
        ReturnValues: 'ALL_NEW',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return { result: 'ok', ticket: strip<Ticket>(res.Attributes ?? {}) };
  } catch (e) {
    if (isConditionFailed(e)) {
      const old = (e as ConditionalCheckFailedException).Item;
      if (!old) return { result: 'invalid' };
      // 失敗したときの Item は DynamoDB の生の形で返る
      const item = typeof (old as Record<string, unknown>).PK === 'object' ? unmarshall(old) : (old as Record<string, unknown>);
      return { result: 'already_used', ticket: strip<Ticket>(item) };
    }
    throw e;
  }
}

// ---------- イベント ----------

/** 保存しているイベント (pinKey は API の外に出さない) */
export interface StoredBooking {
  open: boolean;
  description: string;
  venue: string;
  maxPerOrder: number;
  askEmail: boolean;
  passKey?: string;
  slots: Slot[];
  closeMinutes?: number;
  allowCancel?: boolean;
  waitlist?: boolean;
}

export interface StoredEvent {
  id: string;
  name: string;
  date: string;
  status: EventStatus;
  /** 空の項目はアプリ共通の設定を使う */
  mail: MailSettings;
  pinKey?: string;
  pinUpdatedAt?: string;
  /** 予約の設定。passKey は合言葉の HMAC (合言葉そのものは置かない) */
  booking?: StoredBooking;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

const eventItem = (e: StoredEvent) => ({ ...eventKey(e.id), GSI1PK: 'EVENT', GSI1SK: `${e.createdAt}#${e.id}`, ...e });

export async function getEvent(id: string): Promise<StoredEvent | null> {
  const res = await doc.send(new GetCommand({ TableName: TABLE, Key: eventKey(id) }));
  return res.Item ? strip<StoredEvent>(res.Item) : null;
}

export async function listEvents(): Promise<StoredEvent[]> {
  return (await queryAll('EVENT', 1000)).map((x) => strip<StoredEvent>(x));
}

export class PinInUseError extends Error {}

/**
 * イベントを保存する。PIN を変えるとき (newPinKey あり) は、
 * 新しい PIN の項目を足し・古い PIN の項目を消し・イベントを書く を 1 つのトランザクションで行う。
 * 新しい PIN が別のイベントで使われていたら PinInUseError
 */
export async function saveEvent(e: StoredEvent, opts: { create?: boolean; newPinKey?: string; oldPinKey?: string } = {}): Promise<void> {
  const { newPinKey, oldPinKey } = opts;
  if (!newPinKey) {
    await doc.send(
      new PutCommand({
        TableName: TABLE,
        Item: eventItem(e),
        ConditionExpression: opts.create ? 'attribute_not_exists(PK)' : 'attribute_exists(PK)',
      }),
    );
    return;
  }
  const items: NonNullable<TransactWriteCommand['input']['TransactItems']> = [
    {
      Put: {
        TableName: TABLE,
        Item: { ...pinItemKey(newPinKey), eventId: e.id },
        ConditionExpression: 'attribute_not_exists(PK) OR eventId = :ev',
        ExpressionAttributeValues: { ':ev': e.id },
      },
    },
    {
      Put: {
        TableName: TABLE,
        Item: eventItem({ ...e, pinKey: newPinKey }),
        ConditionExpression: opts.create ? 'attribute_not_exists(PK)' : 'attribute_exists(PK)',
      },
    },
  ];
  if (oldPinKey && oldPinKey !== newPinKey) items.push({ Delete: { TableName: TABLE, Key: pinItemKey(oldPinKey) } });
  try {
    await doc.send(new TransactWriteCommand({ TransactItems: items }));
  } catch (err) {
    const reasons = (err as { CancellationReasons?: { Code?: string }[] }).CancellationReasons;
    if ((err as Error).name === 'TransactionCanceledException' && reasons?.[0]?.Code === 'ConditionalCheckFailed') {
      throw new PinInUseError('この PIN は別のイベントで使われています');
    }
    throw err;
  }
}

// ---------- 予約の枚数 (回ごと) ----------

const slotKey = (eventId: string, slotId: string) => ({ PK: `EVENT#${eventId}`, SK: `SLOT#${slotId}` });

/** 回ごとの予約された枚数 */
export async function slotCounts(eventId: string): Promise<Record<string, number>> {
  const res = await doc.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': `EVENT#${eventId}`, ':sk': 'SLOT#' },
    }),
  );
  const out: Record<string, number> = {};
  for (const it of res.Items ?? []) if (typeof it.n === 'number') out[String(it.SK).slice(5)] = it.n;
  return out;
}

/** その回の枠を qty 枚取る。定員を超えるなら false (同時に予約されても定員を超えない) */
export async function takeSeats(eventId: string, slotId: string, qty: number, capacity: number): Promise<boolean> {
  if (qty > capacity) return false;
  try {
    await doc.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: slotKey(eventId, slotId),
        UpdateExpression: 'ADD n :q',
        ConditionExpression: 'attribute_not_exists(n) OR n <= :max',
        ExpressionAttributeValues: { ':q': qty, ':max': capacity - qty },
      }),
    );
    return true;
  } catch (e) {
    if (isConditionFailed(e)) return false;
    throw e;
  }
}

/** 取った枠を返す (チケットを保存できなかったとき) */
export async function releaseSeats(eventId: string, slotId: string, qty: number): Promise<void> {
  await doc.send(new UpdateCommand({ TableName: TABLE, Key: slotKey(eventId, slotId), UpdateExpression: 'ADD n :q', ExpressionAttributeValues: { ':q': -qty } }));
}

// ---------- 予約 ----------

export interface StoredOrder {
  id: string;
  eventId: string;
  slotId: string;
  holderName: string;
  email: string;
  ticketIds: string[];
  createdAt: string;
  /** キャンセルした枚数 */
  cancelled?: number;
  cancelledAt?: string;
  /** キャンセル待ちから繰り上がった予約 */
  waitId?: string;
}

/** キャンセルした内容を保存する (チケットを消したあと) */
export async function saveOrder(o: StoredOrder): Promise<void> {
  await doc.send(new PutCommand({ TableName: TABLE, Item: { PK: `ORDER#${o.id}`, SK: 'ORDER', ...o } }));
}

/** 未使用のチケットだけ消す (キャンセル)。入場済みなら false */
export async function deleteUnusedTicket(id: string): Promise<boolean> {
  try {
    await doc.send(
      new DeleteCommand({
        TableName: TABLE,
        Key: ticketKey(id),
        ConditionExpression: '#s = :unused',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':unused': 'unused' },
      }),
    );
    return true;
  } catch (e) {
    if (isConditionFailed(e)) return false;
    throw e;
  }
}

// ---------- キャンセル待ち ----------
// 本体 WAIT#<id>|WAIT と、回ごとの並び EVENT#<イベント>|WAITQ#<回>#<並んだ日時>#<id> (先に並んだ順に読む)

export interface StoredWait {
  id: string;
  eventId: string;
  slotId: string;
  holderName: string;
  email: string;
  quantity: number;
  /** 2 枚目以降のお名前 */
  guestNames?: string[];
  /** promoting = 繰り上げの途中 (同時に二重にしないための印) */
  status: 'waiting' | 'promoting' | 'promoted' | 'cancelled';
  createdAt: string;
  orderId?: string;
}

const waitKey = (id: string) => ({ PK: `WAIT#${id}`, SK: 'WAIT' });
const queueKey = (w: StoredWait) => ({ PK: `EVENT#${w.eventId}`, SK: `WAITQ#${w.slotId}#${w.createdAt}#${w.id}` });

export async function putWait(w: StoredWait): Promise<void> {
  await doc.send(
    new TransactWriteCommand({
      TransactItems: [
        { Put: { TableName: TABLE, Item: { ...waitKey(w.id), ...w }, ConditionExpression: 'attribute_not_exists(PK)' } },
        { Put: { TableName: TABLE, Item: { ...queueKey(w), waitId: w.id } } },
      ],
    }),
  );
}

export async function getWait(id: string): Promise<StoredWait | null> {
  const res = await doc.send(new GetCommand({ TableName: TABLE, Key: waitKey(id) }));
  return res.Item ? strip<StoredWait>(res.Item) : null;
}

/** 繰り上げる前に印を付ける (waiting → promoting)。ほかで先に繰り上げていれば false */
export async function claimWait(id: string): Promise<boolean> {
  try {
    await doc.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: waitKey(id),
        UpdateExpression: 'SET #s = :to',
        ConditionExpression: '#s = :from',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':to': 'promoting', ':from': 'waiting' },
      }),
    );
    return true;
  } catch (e) {
    if (isConditionFailed(e)) return false;
    throw e;
  }
}

/** 並びから外す (繰り上がった・やめた) */
export async function finishWait(w: StoredWait): Promise<void> {
  await doc.send(
    new TransactWriteCommand({
      TransactItems: [
        { Put: { TableName: TABLE, Item: { ...waitKey(w.id), ...w } } },
        { Delete: { TableName: TABLE, Key: queueKey(w) } },
      ],
    }),
  );
}

/** 回ごとに、並んでいる人の id (先に並んだ順) */
export async function waitQueue(eventId: string, slotId?: string): Promise<{ slotId: string; waitId: string }[]> {
  const res = await doc.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': `EVENT#${eventId}`, ':sk': slotId ? `WAITQ#${slotId}#` : 'WAITQ#' },
    }),
  );
  return (res.Items ?? [])
    .map((it) => ({ sk: String(it.SK), slotId: String(it.SK).split('#')[1] ?? '', waitId: String(it.waitId) }))
    .sort((a, b) => a.sk.localeCompare(b.sk))
    .map(({ slotId: s, waitId }) => ({ slotId: s, waitId }));
}

export async function putOrder(o: StoredOrder): Promise<void> {
  await doc.send(new PutCommand({ TableName: TABLE, Item: { PK: `ORDER#${o.id}`, SK: 'ORDER', ...o }, ConditionExpression: 'attribute_not_exists(PK)' }));
}

export async function getOrder(id: string): Promise<StoredOrder | null> {
  const res = await doc.send(new GetCommand({ TableName: TABLE, Key: { PK: `ORDER#${id}`, SK: 'ORDER' } }));
  return res.Item ? strip<StoredOrder>(res.Item) : null;
}

/** PIN (の pinKey) からイベント ID */
export async function eventIdByPin(key: string): Promise<string | null> {
  const res = await doc.send(new GetCommand({ TableName: TABLE, Key: pinItemKey(key) }));
  return typeof res.Item?.eventId === 'string' ? res.Item.eventId : null;
}

/** pinKey を作る秘密の鍵。なければ作る (同時に作られても、先に書いた方を使う) */
export async function pinSecret(create: () => string): Promise<string> {
  const res = await doc.send(new GetCommand({ TableName: TABLE, Key: SECRET_KEY }));
  if (typeof res.Item?.secret === 'string') return res.Item.secret;
  try {
    const secret = create();
    await doc.send(new PutCommand({ TableName: TABLE, Item: { ...SECRET_KEY, secret }, ConditionExpression: 'attribute_not_exists(PK)' }));
    return secret;
  } catch (e) {
    if (!isConditionFailed(e)) throw e;
    const again = await doc.send(new GetCommand({ TableName: TABLE, Key: SECRET_KEY }));
    return String(again.Item?.secret);
  }
}

// ---------- 設定 ----------

export interface StoredSettings {
  mail?: MailSettings;
  updatedAt?: string;
  updatedBy?: string;
}

export async function getSettings(): Promise<StoredSettings> {
  const res = await doc.send(new GetCommand({ TableName: TABLE, Key: SETTINGS_KEY }));
  if (!res.Item) return {};
  // 以前のアプリ共通の PIN (pinHash など) は使わない
  const { PK: _pk, SK: _sk, pinHash: _h, pinSalt: _s, pinUpdatedAt: _u, ...rest } = res.Item;
  return rest as StoredSettings;
}

export async function putSettings(s: StoredSettings): Promise<void> {
  await doc.send(new PutCommand({ TableName: TABLE, Item: { ...SETTINGS_KEY, ...s } }));
}


// ---------- マイページ (メールアドレスごとの予約の一覧) ----------
// MAIL#<アドレスの HMAC>|REF#<日時>#<order|wait>#<id>。アドレスそのものはキーに入れない

export type MailRef = { kind: 'order' | 'wait'; id: string };

export async function putMailRef(mailKey: string, ref: MailRef, createdAt: string): Promise<void> {
  await doc.send(new PutCommand({ TableName: TABLE, Item: { PK: `MAIL#${mailKey}`, SK: `REF#${createdAt}#${ref.kind}#${ref.id}`, ...ref } }));
}

export async function mailRefs(mailKey: string): Promise<MailRef[]> {
  const res = await doc.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': `MAIL#${mailKey}`, ':sk': 'REF#' },
    }),
  );
  return (res.Items ?? []).map((it) => ({ kind: it.kind === 'wait' ? 'wait' : 'order', id: String(it.id) }));
}

/** 1 つのアドレスに送るメールの数 (日ごと)。max を超えるなら false */
export async function countMail(mailKey: string, day: string, max: number): Promise<boolean> {
  try {
    await doc.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { PK: `MAILCAP#${mailKey}`, SK: day },
        UpdateExpression: 'ADD n :q',
        ConditionExpression: 'attribute_not_exists(n) OR n <= :max',
        ExpressionAttributeValues: { ':q': 1, ':max': max - 1 },
      }),
    );
    return true;
  } catch (e) {
    if (isConditionFailed(e)) return false;
    throw e;
  }
}

export interface StoredMypageToken {
  mailKey: string;
  email: string;
  expiresAt: string;
}

/** マイページのリンク。トークンそのものは保存せず、ハッシュだけ置く */
export async function putMypageToken(hash: string, t: StoredMypageToken): Promise<void> {
  await doc.send(new PutCommand({ TableName: TABLE, Item: { PK: `MYPAGE#${hash}`, SK: 'TOKEN', ...t, ttl: Math.floor(Date.parse(t.expiresAt) / 1000) } }));
}

export async function getMypageToken(hash: string): Promise<StoredMypageToken | null> {
  const res = await doc.send(new GetCommand({ TableName: TABLE, Key: { PK: `MYPAGE#${hash}`, SK: 'TOKEN' } }));
  return res.Item ? strip<StoredMypageToken>(res.Item) : null;
}
