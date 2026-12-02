import QRCode from 'qrcode';
import { formatDate } from '../../../api/src/logic';
import type { EventItem, Ticket } from '../../../api/src/types';
import { ticketUrl } from '../shared/config';

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // 古い Safari 向け
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

export const qrDataUrl = (text: string, width = 240) => QRCode.toDataURL(text, { width, margin: 1, errorCorrectionLevel: 'M' });

/** 自分のメールアプリで送るためのリンク (SES を使わない送り方) */
export function mailtoHref(t: Ticket, event: EventItem, footer: string): string {
  const subject = `【${event.name}】入場チケットのご案内`;
  const body = [
    `${t.holderName} 様`,
    '',
    `${event.name} の入場チケットを発行しました。`,
    ...(event.date ? [`開催日: ${formatDate(event.date)}`] : []),
    '当日は下記の URL を開き、会場の受付で QR コードをご提示ください。',
    '',
    ticketUrl(t.id),
    '',
    '※ この URL はご本人以外に共有しないでください。',
    ...(footer.trim() ? ['', footer.trim()] : []),
  ].join('\n');
  return `mailto:${encodeURIComponent(t.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
