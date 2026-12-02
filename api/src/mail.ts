// チケットの URL をメールで送る (Amazon SES)。送信元は設定画面で決めた wakalabo.net のアドレス
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { formatDate, formatJst, ticketUrl } from './logic.js';
import type { MailSettings, Ticket } from './types.js';

const ses = new SESv2Client({});

/** ヘッダーに日本語の表示名を入れるための形 (RFC 2047) */
export function encodeDisplayName(name: string): string {
  const clean = name.replace(/["\r\n]/g, '').trim();
  if (!clean) return '';
  if (/^[\x20-\x7e]*$/.test(clean)) return `"${clean}"`;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

export function fromHeader(mail: MailSettings): string {
  const name = encodeDisplayName(mail.fromName);
  return name ? `${name} <${mail.fromAddress}>` : mail.fromAddress;
}

/** eventDate は YYYY-MM-DD か空 */
export function ticketMail(t: Ticket, eventDate: string, mail: MailSettings, siteUrl: string): { subject: string; body: string } {
  const lines = [
    `${t.holderName} 様`,
    '',
    `${t.eventName} の入場チケットを発行しました。`,
    ...(eventDate ? [`開催日: ${formatDate(eventDate)}`] : []),
    '当日は下記の URL を開き、会場の受付で QR コードをご提示ください。',
    '',
    ticketUrl(siteUrl, t.id),
    '',
    '※ この URL はご本人以外に共有しないでください。',
  ];
  if (mail.footer.trim()) lines.push('', mail.footer.trim());
  lines.push('', `発行日時: ${formatJst(t.issuedAt)}`);
  return { subject: `【${t.eventName}】入場チケットのご案内`, body: lines.join('\n') };
}

export async function sendTicketMail(t: Ticket, eventDate: string, mail: MailSettings, siteUrl: string): Promise<void> {
  const { subject, body } = ticketMail(t, eventDate, mail, siteUrl);
  await ses.send(
    new SendEmailCommand({
      FromEmailAddress: fromHeader(mail),
      Destination: { ToAddresses: [t.email] },
      ReplyToAddresses: mail.replyTo ? [mail.replyTo] : undefined,
      Content: {
        Simple: {
          Subject: { Data: subject, Charset: 'UTF-8' },
          Body: { Text: { Data: body, Charset: 'UTF-8' } },
        },
      },
    }),
  );
}
