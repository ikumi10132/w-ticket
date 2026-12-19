// DynamoDB と SES をメモリ上の簡易版に差し替える (テストと、ローカルの動作確認用サーバーで使う)
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { marshall } from '@aws-sdk/util-dynamodb';

type Item = Record<string, unknown> & { PK: string; SK: string };
export const store = new Map<string, Item>();
export const sentMails: Record<string, unknown>[] = [];
const key = (k: { PK: unknown; SK: unknown }) => `${k.PK}|${k.SK}`;

/* eslint-disable @typescript-eslint/no-explicit-any */

/** このアプリで使う Put の条件だけを扱う */
function putAllowed(put: any): boolean {
  const cond = String(put.ConditionExpression ?? '');
  const cur = store.get(key(put.Item));
  if (cond === 'attribute_not_exists(PK)') return !cur;
  if (cond === 'attribute_exists(PK)') return !!cur;
  if (cond === 'attribute_not_exists(PK) OR eventId = :ev') return !cur || cur.eventId === put.ExpressionAttributeValues[':ev'];
  if (cond) throw new Error(`未対応の条件: ${cond}`);
  return true;
}
(DynamoDBDocumentClient.prototype as any).send = async function (cmd: { constructor: { name: string }; input: any }) {
  const i = cmd.input;
  switch (cmd.constructor.name) {
    case 'GetCommand':
      return { Item: structuredClone(store.get(key(i.Key))) };
    case 'PutCommand': {
      if (!putAllowed(i)) throw new ConditionalCheckFailedException({ message: 'condition', $metadata: {} });
      store.set(key(i.Item), structuredClone(i.Item));
      return {};
    }
    case 'DeleteCommand': {
      const cur = store.get(key(i.Key));
      const cond = String(i.ConditionExpression ?? '');
      if (cond === '#s = :unused' && (!cur || cur.status !== i.ExpressionAttributeValues[':unused'])) {
        throw new ConditionalCheckFailedException({ message: 'condition', $metadata: {} });
      } else if (cond && cond !== '#s = :unused') throw new Error(`未対応の条件: ${cond}`);
      store.delete(key(i.Key));
      return {};
    }
    case 'TransactWriteCommand': {
      // 全部の条件を先に確かめてから、まとめて書く
      const reasons = i.TransactItems.map((t: any) => ({ Code: !t.Put || putAllowed(t.Put) ? 'None' : 'ConditionalCheckFailed' }));
      if (reasons.some((r: { Code: string }) => r.Code !== 'None')) {
        throw Object.assign(new Error('Transaction cancelled'), { name: 'TransactionCanceledException', CancellationReasons: reasons });
      }
      for (const t of i.TransactItems) {
        if (t.Put) store.set(key(t.Put.Item), structuredClone(t.Put.Item));
        if (t.Delete) store.delete(key(t.Delete.Key));
      }
      return {};
    }
    case 'UpdateCommand': {
      const cur = store.get(key(i.Key));
      const v = i.ExpressionAttributeValues;
      const cond = String(i.ConditionExpression ?? '');
      const fail = (old?: Item) => {
        throw new ConditionalCheckFailedException({
          message: 'condition',
          $metadata: {},
          Item: old && i.ReturnValuesOnConditionCheckFailure === 'ALL_OLD' ? (marshall(old) as any) : undefined,
        });
      };
      // 予約の枚数 (なければ作る)
      if (i.UpdateExpression === 'ADD n :q') {
        const n = typeof cur?.n === 'number' ? cur.n : 0;
        if (cond.includes('n <= :max') && cur && n > v[':max']) fail();
        store.set(key(i.Key), { ...i.Key, ...cur, n: n + v[':q'] });
        return {};
      }
      if (!cur) fail();
      if (i.UpdateExpression === 'SET #s = :to') {
        if (cur!.status !== v[':from']) fail();
        cur!.status = v[':to'];
        return {};
      }
      if (cond.includes('#s = :unused') && cur!.status !== v[':unused']) fail(cur);
      if (cond.includes('#s = :used') && cur!.status !== v[':used']) fail(cur);
      if (i.UpdateExpression === 'SET #s = :used, usedAt = :at, usedBy = :by') Object.assign(cur!, { status: v[':used'], usedAt: v[':at'], usedBy: v[':by'] });
      if (i.UpdateExpression === 'SET #s = :unused, usedAt = :null, usedBy = :null') Object.assign(cur!, { status: 'unused', usedAt: null, usedBy: null });
      if (i.UpdateExpression === 'SET emailedAt = :at') cur!.emailedAt = v[':at'];
      return { Attributes: structuredClone(cur) };
    }
    case 'QueryCommand': {
      const pk = i.ExpressionAttributeValues[':pk'];
      if (i.KeyConditionExpression === 'PK = :pk AND begins_with(SK, :sk)') {
        const sk = i.ExpressionAttributeValues[':sk'];
        return { Items: [...store.values()].filter((x) => x.PK === pk && x.SK.startsWith(sk)).map((x) => structuredClone(x)) };
      }
      const Items = [...store.values()]
        .filter((x) => x.GSI1PK === pk)
        .sort((a, b) => String(a.GSI1SK).localeCompare(String(b.GSI1SK)) * (i.ScanIndexForward === false ? -1 : 1))
        .map((x) => structuredClone(x));
      return { Items };
    }
    default:
      throw new Error(`未対応のコマンド: ${cmd.constructor.name}`);
  }
};

(SESv2Client.prototype as any).send = async function (cmd: { input: Record<string, unknown> }) {
  sentMails.push(cmd.input);
  return { MessageId: 'test' };
};
