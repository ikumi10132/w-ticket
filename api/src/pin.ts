// スタッフ用 PIN (イベントごと)。W-SSO は使わず、管理者がイベントごとに決めた PIN をスキャナーで入力する。
//
// スキャナーは PIN だけを送るので、PIN からイベントを引けるようにする:
//   pinKey = HMAC-SHA256(秘密の鍵, PIN)  →  DynamoDB の PIN#<pinKey> にイベント ID を置く
// PIN そのものは保存しない。秘密の鍵は最初に使うときに作り、設定の項目に置く (コードやリポジトリには置かない)。
// 同じ PIN を 2 つのイベントで使うことはできない (どのイベントか決められないため)。
import { createHmac, randomBytes } from 'node:crypto';

export const newPinSecret = () => randomBytes(32).toString('base64');

export function pinKey(pin: string, secret: string): string {
  return createHmac('sha256', Buffer.from(secret, 'base64')).update(pin, 'utf8').digest('base64url');
}
