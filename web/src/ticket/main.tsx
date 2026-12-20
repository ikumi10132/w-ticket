// 参加者に送るチケットの表示 (ログインなし)。QR コードにはこのページの URL をそのまま入れる
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import QRCode from 'qrcode';
import { formatDate, formatJst, formatSlot, shortTicketId } from '../../../api/src/logic';
import type { PublicTicket } from '../../../api/src/types';
import { loadConfig, ticketUrl } from '../shared/config';
import { HttpError, request } from '../shared/http';
import './ticket.css';

type State = { name: 'loading' } | { name: 'notfound' } | { name: 'error' } | { name: 'ready'; ticket: PublicTicket; qr: string };

function TicketPage() {
  const id = (new URLSearchParams(location.search).get('ticket') ?? '').trim().toLowerCase();
  const [state, setState] = useState<State>({ name: 'loading' });

  useEffect(() => {
    (async () => {
      if (!id) return setState({ name: 'notfound' });
      try {
        await loadConfig();
        const ticket = await request<PublicTicket>(`/public/tickets/${encodeURIComponent(id)}`);
        const qr = await QRCode.toDataURL(ticketUrl(id), { width: 480, margin: 1, errorCorrectionLevel: 'M' });
        setState({ name: 'ready', ticket, qr });
        document.title = `${ticket.eventName} 入場チケット`;
      } catch (e) {
        setState(e instanceof HttpError && e.status === 404 ? { name: 'notfound' } : { name: 'error' });
      }
    })();
  }, [id]);

  if (state.name === 'loading') return <p className="message">読み込み中…</p>;
  if (state.name === 'notfound') {
    return (
      <p className="message">
        チケットが見つかりませんでした。
        <br />
        URL をご確認ください。
      </p>
    );
  }
  if (state.name === 'error') {
    return (
      <div className="message">
        <p>
          チケットを読み込めませんでした。
          <br />
          電波の状態を確かめて、もう一度開いてください。
        </p>
        <button className="reload" onClick={() => location.reload()}>
          再読み込み
        </button>
      </div>
    );
  }

  const { ticket, qr } = state;
  const used = ticket.status === 'used';
  return (
    <main className="stub">
      <div className="stub-top">
        <div className="eyebrow">E-Ticket</div>
        <h1 className="event-name">{ticket.eventName}</h1>
        {ticket.slotDate ? (
          <p className="event-date">{formatSlot(ticket.slotDate, ticket.slotTime ?? '')}</p>
        ) : (
          ticket.eventDate && <p className="event-date">{formatDate(ticket.eventDate)}</p>
        )}
        {ticket.venue && <p className="event-date">{ticket.venue}</p>}
        <div className="field">
          <div className="k">お名前</div>
          <div className="v">{ticket.holderName} 様</div>
        </div>
        {ticket.quantity && ticket.quantity > 1 && ticket.seq && (
          <div className="field">
            <div className="k">枚数</div>
            <div className="v">
              {ticket.seq} / {ticket.quantity} 枚目
            </div>
          </div>
        )}
        <div className="field">
          <div className="k">チケット ID</div>
          <div className="v ticket-id">{shortTicketId(id)}</div>
        </div>
        <div className="field">
          <div className="k">状態</div>
          <span className={`status-pill ${used ? 'used' : 'unused'}`}>{used ? `使用済み (${formatJst(ticket.usedAt)})` : '未使用'}</span>
        </div>
      </div>
      <div className="perforation" aria-hidden="true" />
      <div className="stub-bottom">
        <img className={`qr${used ? ' dim' : ''}`} src={qr} alt="入場用の QR コード" width={220} height={220} />
        {used ? (
          <div className="used-banner">このチケットは使用済みです</div>
        ) : (
          <p className="qr-caption">入場ゲートでこの QR コードをご提示ください。画面を明るくすると読み取りやすくなります。</p>
        )}
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TicketPage />
  </StrictMode>,
);
