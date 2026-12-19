// 予約の内容 (ログインなし。予約した人だけが知っている URL で開く)。チケットを 1 枚ずつ開く・同行者に送る
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { formatJst, formatSlot } from '../../../api/src/logic';
import type { PublicOrder } from '../../../api/src/types';
import { loadConfig, ticketUrl } from '../shared/config';
import { HttpError, request } from '../shared/http';
import './reserve.css';

type State = { name: 'loading' } | { name: 'notfound' } | { name: 'error' } | { name: 'ready'; order: PublicOrder };
const orderId = (new URLSearchParams(location.search).get('order') ?? '').trim().toLowerCase();

function OrderPage() {
  const [state, setState] = useState<State>({ name: 'loading' });
  const [copied, setCopied] = useState('');

  useEffect(() => {
    (async () => {
      if (!orderId) return setState({ name: 'notfound' });
      try {
        await loadConfig();
        const order = await request<PublicOrder>(`/public/orders/${encodeURIComponent(orderId)}`);
        setState({ name: 'ready', order });
        document.title = `予約の内容 | ${order.eventName}`;
      } catch (e) {
        setState(e instanceof HttpError && e.status === 404 ? { name: 'notfound' } : { name: 'error' });
      }
    })();
  }, []);

  const share = async (id: string, seq: number, eventName: string) => {
    const url = ticketUrl(id);
    try {
      if (navigator.share) {
        await navigator.share({ title: `${eventName} 入場チケット (${seq} 枚目)`, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setCopied(id);
      setTimeout(() => setCopied(''), 2000);
    } catch {
      /* 共有をやめたとき */
    }
  };

  const brand = (
    <header className="rv-brand">
      <div className="rv-brand-in">W-<span>ticket</span></div>
    </header>
  );
  if (state.name === 'loading') return <>{brand}<p className="rv-message">読み込み中…</p></>;
  if (state.name === 'notfound') return <>{brand}<p className="rv-message">予約が見つかりませんでした。<br />URL をご確認ください。</p></>;
  if (state.name === 'error') {
    return (
      <>
        {brand}
        <div className="rv-message">
          <p>読み込めませんでした。電波の状態を確かめてください。</p>
          <button className="rv-btn" style={{ marginTop: 16 }} onClick={() => location.reload()}>再読み込み</button>
        </div>
      </>
    );
  }

  const { order } = state;
  const used = order.tickets.filter((t) => t.status === 'used').length;
  return (
    <>
      {brand}
      <section className="rv-hero">
        <div className="rv-hero-in">
          <div className="rv-eyebrow">YOUR RESERVATION</div>
          <h1 className="rv-title">{order.eventName}</h1>
          <div className="rv-meta">
            <span>📅 {formatSlot(order.slotDate, order.slotTime)}</span>
            {order.venue && <span>📍 {order.venue}</span>}
          </div>
        </div>
      </section>
      <main className="rv-wrap" style={{ paddingBottom: 40 }}>
        <div className="rv-card">
          <h2 className="rv-card-title">予約の内容</h2>
          <table className="rv-table">
            <tbody>
              <tr><th>予約番号</th><td><b style={{ letterSpacing: '0.1em' }}>{order.orderNo}</b></td></tr>
              <tr><th>日時</th><td>{formatSlot(order.slotDate, order.slotTime)}</td></tr>
              {order.venue && <tr><th>会場</th><td>{order.venue}</td></tr>}
              <tr><th>お名前</th><td>{order.holderName} 様</td></tr>
              <tr><th>枚数</th><td>{order.quantity} 枚{used > 0 && ` (うち ${used} 枚 入場済み)`}</td></tr>
              <tr><th>予約日時</th><td>{formatJst(order.createdAt)}</td></tr>
            </tbody>
          </table>
        </div>

        <div className="rv-card">
          <h2 className="rv-card-title">入場チケット</h2>
          <div className="tix">
            {order.tickets.map((t) => (
              <div className="tix-row" key={t.id}>
                <div className="tix-n">{t.seq}</div>
                <div className="tix-main">
                  <div>{t.seq} 枚目</div>
                  <div className={`tix-st${t.status === 'used' ? ' used' : ''}`}>{t.status === 'used' ? `入場済み (${formatJst(t.usedAt)})` : '未使用'}</div>
                </div>
                {order.tickets.length > 1 && (
                  <button className="tix-btn" onClick={() => share(t.id, t.seq, order.eventName)}>{copied === t.id ? 'コピーしました' : '送る'}</button>
                )}
                <a className="tix-btn primary" href={ticketUrl(t.id)}>開く</a>
              </div>
            ))}
          </div>
          <p className="rv-note">
            入場ゲートで 1 人 1 枚ずつ QR コードを見せてください。お連れの方には「送る」でその方の分のチケットを送れます。
          </p>
        </div>
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <OrderPage />
  </StrictMode>,
);
