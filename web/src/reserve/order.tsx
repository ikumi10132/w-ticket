// 予約の内容 (?order=) とキャンセル待ちの状況 (?wait=)。ログインなし。予約した人・並んだ人だけが知っている URL で開く
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { formatJst, formatSlot } from '../../../api/src/logic';
import type { PublicOrder, PublicWait } from '../../../api/src/types';
import { loadConfig, ticketUrl } from '../shared/config';
import { HttpError, request } from '../shared/http';
import { orderPath } from './saved';
import './reserve.css';

type Load<T> = { name: 'loading' } | { name: 'notfound' } | { name: 'error' } | { name: 'ready'; data: T };
const q = new URLSearchParams(location.search);
const orderId = (q.get('order') ?? '').trim().toLowerCase();
const waitId = (q.get('wait') ?? '').trim().toLowerCase();

const Brand = () => (
  <header className="rv-brand">
    <div className="rv-brand-in">
      <div>W-<span>ticket</span></div>
      <a className="rv-brand-link" href="/mypage.html">マイページ</a>
    </div>
  </header>
);

function Hero({ eyebrow, title, date, time, venue }: { eyebrow: string; title: string; date: string; time: string; venue: string }) {
  return (
    <section className="rv-hero">
      <div className="rv-hero-in">
        <div className="rv-eyebrow">{eyebrow}</div>
        <h1 className="rv-title">{title}</h1>
        <div className="rv-meta">
          {date && <span>📅 {formatSlot(date, time)}</span>}
          {venue && <span>📍 {venue}</span>}
        </div>
      </div>
    </section>
  );
}

/** 読み込み中・見つからない・エラー */
function useLoad<T>(path: string, ok: boolean) {
  const [state, setState] = useState<Load<T>>({ name: 'loading' });
  useEffect(() => {
    (async () => {
      if (!ok) return setState({ name: 'notfound' });
      try {
        await loadConfig();
        setState({ name: 'ready', data: await request<T>(path) });
      } catch (e) {
        setState(e instanceof HttpError && e.status === 404 ? { name: 'notfound' } : { name: 'error' });
      }
    })();
  }, [path, ok]);
  return [state, setState] as const;
}

function Status({ state, what }: { state: Load<unknown>; what: string }) {
  if (state.name === 'loading') return <p className="rv-message">読み込み中…</p>;
  if (state.name === 'notfound') return <p className="rv-message">{what}が見つかりませんでした。<br />URL をご確認ください。</p>;
  return (
    <div className="rv-message">
      <p>読み込めませんでした。電波の状態を確かめてください。</p>
      <button className="rv-btn" style={{ marginTop: 16 }} onClick={() => location.reload()}>再読み込み</button>
    </div>
  );
}

function OrderPage() {
  const [state, setState] = useLoad<PublicOrder>(`/public/orders/${encodeURIComponent(orderId)}`, !!orderId);
  const [copied, setCopied] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (state.name === 'ready') document.title = `予約の内容 | ${state.data.eventName}`;
  }, [state]);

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

  const cancel = async (tickets: string[] | null, label: string) => {
    if (!confirm(`${label}をキャンセルしますか？\nキャンセルしたチケットは使えなくなり、元に戻せません。`)) return;
    setBusy(true);
    setError('');
    try {
      const data = await request<PublicOrder>(`/public/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST', body: tickets ? { tickets } : {} });
      setState({ name: 'ready', data });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'キャンセルできませんでした');
    } finally {
      setBusy(false);
    }
  };

  if (state.name !== 'ready') return <><Brand /><Status state={state} what="予約" /></>;
  const order = state.data;
  const used = order.tickets.filter((t) => t.status === 'used').length;
  const unused = order.tickets.filter((t) => t.status === 'unused');
  const allCancelled = order.quantity === 0;
  return (
    <>
      <Brand />
      <Hero eyebrow="YOUR RESERVATION" title={order.eventName} date={order.slotDate} time={order.slotTime} venue={order.venue} />
      <main className="rv-wrap" style={{ paddingBottom: 40 }}>
        {error && <div className="rv-error" role="alert">{error}</div>}
        <div className="rv-card">
          <h2 className="rv-card-title">予約の内容</h2>
          {allCancelled && <div className="rv-error" style={{ marginTop: 0 }}>この予約はキャンセルしました</div>}
          <table className="rv-table">
            <tbody>
              <tr><th>予約番号</th><td><b style={{ letterSpacing: '0.1em' }}>{order.orderNo}</b></td></tr>
              <tr><th>日時</th><td>{formatSlot(order.slotDate, order.slotTime)}</td></tr>
              {order.venue && <tr><th>会場</th><td>{order.venue}</td></tr>}
              <tr><th>お名前</th><td>{order.holderName} 様</td></tr>
              <tr>
                <th>枚数</th>
                <td>
                  {order.quantity} 枚{used > 0 && ` (うち ${used} 枚 入場済み)`}
                  {order.cancelled > 0 && <div className="rv-cancelled">{order.cancelled} 枚キャンセル済み</div>}
                </td>
              </tr>
              <tr><th>予約日時</th><td>{formatJst(order.createdAt)}</td></tr>
            </tbody>
          </table>
        </div>

        {!allCancelled && (
          <div className="rv-card">
            <h2 className="rv-card-title">入場チケット</h2>
            <div className="tix">
              {order.tickets.map((t) => (
                <div className="tix-row" key={t.id}>
                  <div className="tix-n">{t.seq}</div>
                  <div className="tix-main">
                    <div>{t.seq} 枚目 ・ {t.holderName} 様</div>
                    <div className={`tix-st${t.status === 'used' ? ' used' : ''}`}>{t.status === 'used' ? `入場済み (${formatJst(t.usedAt)})` : '未使用'}</div>
                  </div>
                  {order.tickets.length > 1 && t.status === 'unused' && (
                    <button className="tix-btn" onClick={() => share(t.id, t.seq, order.eventName)}>{copied === t.id ? 'コピーしました' : '送る'}</button>
                  )}
                  <a className="tix-btn primary" href={ticketUrl(t.id)}>開く</a>
                </div>
              ))}
            </div>
            <p className="rv-note">入場ゲートで 1 人 1 枚ずつ QR コードを見せてください。お連れの方には「送る」でその方の分のチケットを送れます。1 枚ずつ入場できるので、遅れて来る人がいても大丈夫です。</p>
          </div>
        )}

        {order.canCancel && (
          <div className="rv-card">
            <h2 className="rv-card-title">キャンセル</h2>
            <p className="rv-note" style={{ marginTop: 0 }}>
              {formatJst(order.closesAt)} までキャンセルできます。入場済みのチケットはキャンセルできません。
            </p>
            <div className="tix" style={{ marginTop: 12 }}>
              {unused.length > 1 &&
                unused.map((t) => (
                  <div className="tix-row" key={t.id}>
                    <div className="tix-main">{t.seq} 枚目 ({t.holderName} 様) だけ</div>
                    <button className="tix-btn danger" disabled={busy} onClick={() => void cancel([t.id], `${t.seq} 枚目 (${t.holderName} 様) のチケット`)}>キャンセル</button>
                  </div>
                ))}
            </div>
            <button className="rv-btn danger wide" style={{ marginTop: 12 }} disabled={busy} onClick={() => void cancel(null, unused.length > 1 ? `未使用のチケット ${unused.length} 枚すべて` : 'この予約')}>
              {busy ? 'キャンセルしています…' : unused.length > 1 ? `${unused.length} 枚すべてキャンセル` : '予約をキャンセル'}
            </button>
          </div>
        )}
      </main>
    </>
  );
}

function WaitPage() {
  const [state, setState] = useLoad<PublicWait>(`/public/waits/${encodeURIComponent(waitId)}`, !!waitId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (state.name !== 'ready') return;
    document.title = `キャンセル待ち | ${state.data.eventName}`;
  }, [state]);

  const stop = async () => {
    if (!confirm('キャンセル待ちをやめますか？ (順番は戻せません)')) return;
    setBusy(true);
    setError('');
    try {
      setState({ name: 'ready', data: await request<PublicWait>(`/public/waits/${encodeURIComponent(waitId)}/cancel`, { method: 'POST', body: {} }) });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'やめられませんでした');
    } finally {
      setBusy(false);
    }
  };

  if (state.name !== 'ready') return <><Brand /><Status state={state} what="キャンセル待ち" /></>;
  const w = state.data;
  return (
    <>
      <Brand />
      <Hero eyebrow="WAITING LIST" title={w.eventName} date={w.slotDate} time={w.slotTime} venue={w.venue} />
      <main className="rv-wrap" style={{ paddingBottom: 40 }}>
        {error && <div className="rv-error" role="alert">{error}</div>}
        <div className="rv-card">
          {w.status === 'waiting' && (
            <div className="done-head">
              <div className="done-icon wait" aria-hidden="true">⌛</div>
              <h2 className="done-title">キャンセル待ち中</h2>
              <p className="wait-pos">いま<b>{w.position}</b>番目</p>
              <p className="rv-note">
                空きが出たら自動で予約が取れます。{w.notify ? '取れたらメールでお知らせします。' : 'このページで確かめてください (メールは届きません)。'}
                <br />
                締め切り: {formatJst(w.closesAt)}
              </p>
            </div>
          )}
          {w.status === 'promoted' && (
            <div className="done-head">
              <div className="done-icon" aria-hidden="true">✓</div>
              <h2 className="done-title">予約が取れました</h2>
              <p className="rv-note">キャンセル待ちから繰り上がりました。次のページでチケットを開けます。</p>
              {w.orderId && <a className="rv-btn gold wide" style={{ marginTop: 16 }} href={orderPath(w.orderId)}>チケットを表示する</a>}
            </div>
          )}
          {w.status === 'cancelled' && <p className="rv-message" style={{ padding: 20 }}>キャンセル待ちをやめました。</p>}
          {w.status === 'expired' && <p className="rv-message" style={{ padding: 20 }}>締め切りまでに空きが出なかったため、キャンセル待ちは終わりました。</p>}
          <table className="rv-table" style={{ marginTop: 12 }}>
            <tbody>
              <tr><th>日時</th><td>{formatSlot(w.slotDate, w.slotTime)}</td></tr>
              <tr><th>お名前</th><td>{w.holderName} 様</td></tr>
              <tr><th>枚数</th><td>{w.quantity} 枚</td></tr>
              <tr><th>並んだ日時</th><td>{formatJst(w.createdAt)}</td></tr>
            </tbody>
          </table>
          {w.status === 'waiting' && (
            <>
              <button className="rv-btn ghost wide" style={{ marginTop: 16 }} onClick={() => location.reload()}>最新の状況にする</button>
              <button className="rv-btn danger wide" style={{ marginTop: 8 }} disabled={busy} onClick={() => void stop()}>キャンセル待ちをやめる</button>
            </>
          )}
        </div>
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode>{waitId ? <WaitPage /> : <OrderPage />}</StrictMode>);
