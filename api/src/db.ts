// DynamoDB (1 テーブル) の読み書き
//
// PK               SK          内容
// TICKET#<id>      TICKET      チケット (GSI1PK = TICKET、GSI1SK = 発行日時 で一覧を新しい順に出す)
// EVENT#<id>       EVENT       イベント (GSI1PK = EVENT、GSI1SK = 作成日時)。スタッフ用 PIN はイベントごと
// PIN#<pinKey>     PIN         PIN からイベントを引くための項目 (pinKey は PIN の HMAC。PIN そのものは置かない)
// EVENT#<id>       APPLYCOUNT  申し込みで取られた枚数 (n)。定員を超えないように、条件付きで 1 ずつ足す
// PINSECRET        PINSECRET   pinKey を作る秘密の鍵 (最初に使うときに作る)
// SETTINGS         SETTINGS    アプリ共通の設定 (メールの既定の送信元)
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { EventStatus, MailSettings, Ticket } from './types.js';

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
export interface StoredEvent {
  id: string;
  name: string;
  date: string;
  status: EventStatus;
  /** 空の項目はアプリ共通の設定を使う */
  mail: MailSettings;
  pinKey?: string;
  pinUpdatedAt?: string;
  /** 申し込みの設定。passKey は合言葉の HMAC (合言葉そのものは置かない) */
  apply?: { open: boolean; capacity: number; askEmail: boolean; passKey?: string };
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

// ---------- 申し込みの枚数 ----------

const countKey = (eventId: string) => ({ PK: `EVENT#${eventId}`, SK: 'APPLYCOUNT' });

export async function appliedCount(eventId: string): Promise<number> {
  const res = await doc.send(new GetCommand({ TableName: TABLE, Key: countKey(eventId) }));
  return typeof res.Item?.n === 'number' ? res.Item.n : 0;
}

/** 申し込みの枠を 1 つ取る。定員に達していたら false (2 人が同時に申し込んでも定員を超えない) */
export async function takeSeat(eventId: string, capacity: number): Promise<boolean> {
  try {
    await doc.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: countKey(eventId),
        UpdateExpression: 'ADD n :one',
        ConditionExpression: 'attribute_not_exists(n) OR n < :cap',
        ExpressionAttributeValues: { ':one': 1, ':cap': capacity },
      }),
    );
    return true;
  } catch (e) {
    if (isConditionFailed(e)) return false;
    throw e;
  }
}

/** 取った枠を返す (チケットを保存できなかったとき) */
export async function releaseSeat(eventId: string): Promise<void> {
  await doc.send(new UpdateCommand({ TableName: TABLE, Key: countKey(eventId), UpdateExpression: 'ADD n :one', ExpressionAttributeValues: { ':one': -1 } }));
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

