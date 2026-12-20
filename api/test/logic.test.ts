import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractTicketId, groupsFromClaim, isAddressInDomain, ticketUrl, matchesTicketId, shortTicketId } from '../src/logic.js';
import { encodeDisplayName } from '../src/mail.js';

const ID = '0120312a-4be0-4706-bea3-32efc52edb7a';

test('extractTicketId: URL でも ID だけでも取り出せる', () => {
  assert.equal(extractTicketId(`https://w-ticket.wakalabo.net/ticket.html?ticket=${ID}`), ID);
  assert.equal(extractTicketId(`https://script.google.com/macros/s/x/exec?ticket=${ID}`), ID); // 旧 GAS 版の QR
  assert.equal(extractTicketId(`https://x/?a=1&ticket=${ID}#top`), ID);
  assert.equal(extractTicketId(`  ${ID.toUpperCase()} `), ID);
  assert.equal(extractTicketId(undefined), '');
});

test('ticketUrl', () => {
  assert.equal(ticketUrl('https://w-ticket.wakalabo.net/', ID), `https://w-ticket.wakalabo.net/ticket.html?ticket=${ID}`);
});

test('groupsFromClaim', () => {
  assert.deepEqual(groupsFromClaim('[admin app-w-ticket]'), ['admin', 'app-w-ticket']);
  assert.deepEqual(groupsFromClaim(['admin']), ['admin']);
  assert.deepEqual(groupsFromClaim(undefined), []);
});

test('isAddressInDomain', () => {
  assert.equal(isAddressInDomain('ticket@wakalabo.net', 'wakalabo.net'), true);
  assert.equal(isAddressInDomain('ticket@evil-wakalabo.net', 'wakalabo.net'), false);
  assert.equal(isAddressInDomain('ticket@wakalabo.net.evil.com', 'wakalabo.net'), false);
  assert.equal(isAddressInDomain('ticket@sub.wakalabo.net', 'wakalabo.net'), false);
});

test('encodeDisplayName', () => {
  assert.equal(encodeDisplayName('W-ticket'), '"W-ticket"');
  assert.equal(encodeDisplayName('受付'), `=?UTF-8?B?${Buffer.from('受付').toString('base64')}?=`);
  assert.equal(encodeDisplayName(' "a\r\n" '), '"a"');
});

test('短いチケット ID と ID での検索', () => {
  const id = '3f2a9c1b-1234-4abc-8def-0123456789ab';
  assert.equal(shortTicketId(id), '3F2A-9C1B');
  assert.ok(matchesTicketId(id, '3F2A-9C1B'));
  assert.ok(matchesTicketId(id, '3f2a 9c'));
  assert.ok(!matchesTicketId(id, '3f')); // 短すぎる
  assert.ok(!matchesTicketId(id, '9c1b'));
  assert.ok(!matchesTicketId(id, '山田'));
});
