// DynamoDB (1 テーブル) の読み書き
//
// PK               SK          内容
// TICKET#<id>      TICKET      チケット (GSI1PK = TICKET、GSI1SK = 発行日時 で一覧を新しい順に出す)
// SETTINGS         SETTINGS    設定 (メールの送信元、スタッフ用 PIN のハッシュ)
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { MailSettings, Ticket } from './types.js';

const TABLE = process.env.TABLE_NAME ?? 'ticket';
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

const ticketKey = (id: string) => ({ PK: `TICKET#${id}`, SK: 'TICKET' });
const SETTINGS_KEY = { PK: 'SETTINGS', SK: 'SETTINGS' };

function toTicket(item: Record<string, unknown>): Ticket {
  const { PK: _pk, SK: _sk, GSI1PK: _g1, GSI1SK: _g2, ...rest } = item;
  return rest as unknown as Ticket;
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
  return res.Item ? toTicket(res.Item) : null;
}

/** 新しい順。limit 件まで */
export async function listTickets(limit = 1000): Promise<Ticket[]> {
  const items: Record<string, unknown>[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const res = await doc.send(
      new QueryCommand({
        TableName: TABLE,
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': 'TICKET' },
        ScanIndexForward: false,
        ExclusiveStartKey: start,
      }),
    );
    items.push(...(res.Items ?? []));
    start = res.LastEvaluatedKey;
  } while (start && items.length < limit);
  return items.slice(0, limit).map(toTicket);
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
    return { result: 'ok', ticket: toTicket(res.Attributes ?? {}) };
  } catch (e) {
    if (e instanceof ConditionalCheckFailedException || (e as Error).name === 'ConditionalCheckFailedException') {
      const old = (e as ConditionalCheckFailedException).Item;
      if (!old) return { result: 'invalid' };
      // 失敗したときの Item は DynamoDB の生の形で返る
      const item = typeof (old as Record<string, unknown>).PK === 'object' ? unmarshall(old) : (old as Record<string, unknown>);
      return { result: 'already_used', ticket: toTicket(item) };
    }
    throw e;
  }
}

// ---------- 設定 ----------

export interface StoredSettings {
  mail?: MailSettings;
  pinHash?: string;
  pinSalt?: string;
  pinUpdatedAt?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export async function getSettings(): Promise<StoredSettings> {
  const res = await doc.send(new GetCommand({ TableName: TABLE, Key: SETTINGS_KEY }));
  if (!res.Item) return {};
  const { PK: _pk, SK: _sk, ...rest } = res.Item;
  return rest as StoredSettings;
}

export async function putSettings(s: StoredSettings): Promise<void> {
  await doc.send(new PutCommand({ TableName: TABLE, Item: { ...SETTINGS_KEY, ...s } }));
}
