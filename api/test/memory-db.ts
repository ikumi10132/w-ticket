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
(DynamoDBDocumentClient.prototype as any).send = async function (cmd: { constructor: { name: string }; input: any }) {
  const i = cmd.input;
  switch (cmd.constructor.name) {
    case 'GetCommand':
      return { Item: structuredClone(store.get(key(i.Key))) };
    case 'PutCommand': {
      if (i.ConditionExpression?.includes('attribute_not_exists') && store.has(key(i.Item))) {
        throw new ConditionalCheckFailedException({ message: 'condition', $metadata: {} });
      }
      store.set(key(i.Item), structuredClone(i.Item));
      return {};
    }
    case 'UpdateCommand': {
      const cur = store.get(key(i.Key));
      const v = i.ExpressionAttributeValues;
      const unusedOnly = String(i.ConditionExpression ?? '').includes('#s = :unused');
      if (!cur || (unusedOnly && cur.status !== v[':unused'])) {
        throw new ConditionalCheckFailedException({
          message: 'condition',
          $metadata: {},
          Item: cur && i.ReturnValuesOnConditionCheckFailure === 'ALL_OLD' ? (marshall(cur) as any) : undefined,
        });
      }
      if (i.UpdateExpression.startsWith('SET #s')) Object.assign(cur, { status: v[':used'], usedAt: v[':at'], usedBy: v[':by'] });
      if (i.UpdateExpression === 'SET emailedAt = :at') cur.emailedAt = v[':at'];
      return { Attributes: structuredClone(cur) };
    }
    case 'QueryCommand': {
      const pk = i.ExpressionAttributeValues[':pk'];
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
