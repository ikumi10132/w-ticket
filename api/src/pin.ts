// スタッフ用 PIN。W-SSO は使わず、管理者が「設定」で決めた PIN をスキャナーで入力する。
// PIN そのものは保存せず、scrypt のハッシュだけを DynamoDB に置く。
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const KEYLEN = 32;

export function hashPin(pin: string): { pinHash: string; pinSalt: string } {
  const salt = randomBytes(16);
  return { pinHash: scryptSync(pin, salt, KEYLEN).toString('base64'), pinSalt: salt.toString('base64') };
}

export function verifyPin(pin: string, pinHash: string | undefined, pinSalt: string | undefined): boolean {
  if (!pin || !pinHash || !pinSalt) return false;
  const expected = Buffer.from(pinHash, 'base64');
  const actual = scryptSync(pin, Buffer.from(pinSalt, 'base64'), KEYLEN);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
