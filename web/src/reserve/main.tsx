// 予約ページ (ログインなし)。日時 → 枚数 → お客様情報 → 確認 → 完了 の順に進む。支払いはない
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { availabilityMark, formatDate, formatSlot } from '../../../api/src/logic';
import type { BookingInput, PublicBooking, PublicSlot } from '../../../api/src/types';
import { getConfig, loadConfig } from '../shared/config';
import { HttpError, request } from '../shared/http';
import { orderPath, saveOrder, savedOrders, savedPath, waitPath } from './saved';
import { CLOSE_OPTIONS } from '../../../api/src/types';
import './reserve.css';

type Load = { name: 'loading' } | { name: 'notfound' } | { name: 'error' } | { name: 'ready'; booking: PublicBooking };
type Step = 0 | 1 | 2 | 3 | 4;
const STEPS = ['日時', '枚数', 'お客様情報', '確認', '完了'];
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const eventId = (new URLSearchParams(location.search).get('event') ?? '').trim();

function Brand() {
  return (
    <header className="rv-brand">
      <div className="rv-brand-in">
        <div>W-<span>ticket</span></div>
        <a className="rv-brand-link" href="/mypage.html">マイページ</a>
      </div>
    </header>
  );
}

function ReservePage() {
  const [load, setLoad] = useState<Load>({ name: 'loading' });

  const fetchBooking = async () => {
    const booking = await request<PublicBooking>(`/public/booking/${encodeURIComponent(eventId)}`);
    setLoad({ name: 'ready', booking });
    document.title = `${booking.eventName} のチケット予約`;
    return booking;
  };

  useEffect(() => {
    (async () => {
      if (!eventId) return setLoad({ name: 'notfound' });
      try {
        await loadConfig();
        await fetchBooking();
      } catch (e) {
        setLoad(e instanceof HttpError && e.status === 404 ? { name: 'notfound' } : { name: 'error' });
      }
    })();
  }, []);

  if (load.name === 'loading') return <><Brand /><p className="rv-message">読み込み中…</p></>;
  if (load.name === 'notfound') return <><Brand /><p className="rv-message">このイベントは予約を受け付けていません。<br />URL をご確認ください。</p></>;
  if (load.name === 'error') {
    return (
      <>
        <Brand />
        <div className="rv-message">
          <p>読み込めませんでした。電波の状態を確かめてください。</p>
          <button className="rv-btn" style={{ marginTop: 16 }} onClick={() => location.reload()}>再読み込み</button>
        </div>
      </>
    );
  }
  return <Flow booking={load.booking} refresh={fetchBooking} />;
}

function Flow({ booking, refresh }: { booking: PublicBooking; refresh: () => Promise<PublicBooking> }) {
  const [step, setStep] = useState<Step>(0);
  const [slotId, setSlotId] = useState('');
  const [qty, setQty] = useState(1);
  const [name, setName] = useState('');
  /** 2 枚目からのお名前 (枚数を減らしても入れた分は残す) */
  const [guests, setGuests] = useState<string[]>([]);
  const [email, setEmail] = useState('');
  const [pass, setPass] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [orderId, setOrderId] = useState('');

  const slot = booking.slots.find((s) => s.id === slotId);
  // 満席の回を選んだときは、キャンセル待ちに並ぶ流れになる
  const waitMode = !!slot && booking.waitlist && slot.remaining <= 0;
  const maxQty = slot ? (waitMode ? booking.maxPerOrder : Math.max(0, Math.min(booking.maxPerOrder, slot.remaining))) : booking.maxPerOrder;
  const closeLabel = CLOSE_OPTIONS.find((o) => o.minutes === booking.closeMinutes)?.label ?? '開始まで';
  const mine = savedOrders().filter((o) => o.eventId === eventId);

  const go = (s: Step) => {
    setError('');
    setStep(s);
    window.scrollTo({ top: 0 });
  };

  useEffect(() => {
    if (qty > maxQty && maxQty > 0) setQty(maxQty);
  }, [maxQty, qty]);

  const emailOk = booking.askEmail ? EMAIL_RE.test(email.trim()) : !email.trim() || EMAIL_RE.test(email.trim());
  const guestNames = Array.from({ length: Math.max(0, qty - 1) }, (_, i) => (guests[i] ?? '').trim());
  const infoOk = name.trim().length > 0 && guestNames.every((g) => g) && emailOk && (!booking.needPass || pass.trim().length > 0);

  const submit = async () => {
    if (!slot) return;
    setSending(true);
    setError('');
    try {
      const body: BookingInput = { slotId: slot.id, quantity: qty, holderName: name.trim(), guestNames };
      if (email.trim()) body.email = email.trim();
      if (booking.needPass) body.pass = pass;
      const label = formatSlot(slot.date, slot.time);
      if (waitMode) {
        const r = await request<{ waitId: string }>(`/public/booking/${encodeURIComponent(eventId)}/wait`, { method: 'POST', body });
        saveOrder({ orderId: r.waitId, kind: 'wait', eventId, eventName: booking.eventName, slot: label, quantity: qty });
        setOrderId(r.waitId);
      } else {
        const r = await request<{ orderId: string }>(`/public/booking/${encodeURIComponent(eventId)}`, { method: 'POST', body });
        saveOrder({ orderId: r.orderId, eventId, eventName: booking.eventName, slot: label, quantity: qty });
        setOrderId(r.orderId);
      }
      go(4);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '予約できませんでした';
      if (e instanceof HttpError && e.status === 409) {
        // 先に埋まった。残りを取り直して日時の選び直しに戻す
        await refresh().catch(() => undefined);
        setStep(0);
        window.scrollTo({ top: 0 });
      } else if (e instanceof HttpError && e.status === 401) {
        setStep(2);
      }
      setError(msg);
    } finally {
      setSending(false);
    }
  };

  const closed = !booking.open || booking.slots.length === 0;

  return (
    <>
      <Brand />
      <section className="rv-hero">
        <div className="rv-hero-in">
          <div className="rv-eyebrow">TICKET RESERVATION</div>
          <h1 className="rv-title">{booking.eventName}</h1>
          <div className="rv-meta">
            {booking.eventDate && <span>📅 {formatDate(booking.eventDate)}</span>}
            {booking.venue && <span>📍 {booking.venue}</span>}
          </div>
        </div>
      </section>

      <main className="rv-wrap">
        <ol className="rv-steps" aria-label="予約の流れ">
          {STEPS.map((label, i) => (
            <li key={label} data-n={i < step ? '✓' : String(i + 1)} className={i < step ? 'done' : i === step ? 'now' : ''} aria-current={i === step ? 'step' : undefined}>
              {label}
            </li>
          ))}
        </ol>
        {error && <div className="rv-error" role="alert">{error}</div>}

        {step === 0 && (
          <>
            {booking.description && (
              <div className="rv-card">
                <h2 className="rv-card-title">イベントについて</h2>
                <p className="rv-desc">{booking.description}</p>
              </div>
            )}
            {!closed && (
              <p className="rv-policy">
                予約は各回<b>{closeLabel}</b>
                {booking.allowCancel ? ' ・ キャンセルも同じ締め切りまでできます' : ' ・ 予約後のキャンセルはできません'}
                {booking.waitlist && ' ・ 満席の回はキャンセル待ちに並べます'}
              </p>
            )}
            {closed ? (
              <div className="rv-card"><p>{booking.open ? '予約できる日時がありません。' : '現在、予約の受付を停止しています。'}</p></div>
            ) : (
              <SlotPicker slots={booking.slots} selected={slotId} onSelect={setSlotId} waitlist={booking.waitlist} />
            )}
            {mine.length > 0 && (
              <div className="rv-card">
                <h2 className="rv-card-title">この端末で予約したもの</h2>
                <div className="tix">
                  {mine.map((o) => (
                    <a key={o.orderId} className="tix-row" href={savedPath(o)} style={{ color: 'inherit', textDecoration: 'none' }}>
                      <div className="tix-main">
                        <div>{o.slot}</div>
                        <div className="tix-st">{o.quantity} 枚{o.kind === 'wait' ? ' ・ キャンセル待ち' : ''}</div>
                      </div>
                      <span className="tix-btn">見る</span>
                    </a>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {step === 1 && slot && (
          <div className="rv-card">
            <h2 className="rv-card-title">{waitMode ? 'キャンセル待ちの枚数' : '枚数を選ぶ'}</h2>
            <p className="rv-note" style={{ marginTop: 0 }}>{formatSlot(slot.date, slot.time)}</p>
            <div className="qty">
              <button type="button" aria-label="1 枚減らす" disabled={qty <= 1} onClick={() => setQty(qty - 1)}>−</button>
              <div className="qty-n" aria-live="polite">{qty}<small>枚</small></div>
              <button type="button" aria-label="1 枚増やす" disabled={qty >= maxQty} onClick={() => setQty(qty + 1)}>＋</button>
            </div>
            {waitMode ? (
              <p className="rv-note">
                この回は満席です。キャンセル待ちに並ぶと、空きが出たときに<b>先に並んだ人から自動で予約が取れます</b> (枚数分の空きが出たとき)。いま {slot.waiting} 組が待っています。
              </p>
            ) : (
              <p className="rv-note">1 回の予約で {booking.maxPerOrder} 枚まで。この回の残りは {slot.remaining} 枚です。お連れの方の分もまとめて予約でき、チケットは 1 枚ずつ発行されます。</p>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="rv-card">
            <h2 className="rv-card-title">お客様情報</h2>
            <label className="rv-field">
              <span>お名前<span className="req">必須</span></span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="name" />
              <small>{qty > 1 ? '代表者 (1 枚目) のお名前です。予約の確認や連絡はこの方あてになります' : '入場チケットに表示されます'}</small>
            </label>
            {guestNames.map((_, i) => (
              <label className="rv-field" key={i}>
                <span>{i + 2} 枚目のお名前<span className="req">必須</span></span>
                <input
                  value={guests[i] ?? ''}
                  onChange={(e) => setGuests((g) => Object.assign([...g], { [i]: e.target.value }))}
                  maxLength={60}
                  autoComplete="off"
                />
                {i === 0 && <small>チケットは 1 人 1 枚ずつ、それぞれのお名前で発行されます</small>}
              </label>
            ))}
            {(booking.askEmail || waitMode || getConfig().mail) && (
              <label className="rv-field">
                <span>
                  メールアドレス{booking.askEmail ? <span className="req">必須</span> : <span className="opt">任意</span>}
                </span>
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} autoComplete="email" inputMode="email" />
                <small>
                  {waitMode
                    ? '入れておくと、繰り上がって予約が取れたときにメールでお知らせします'
                    : getConfig().mail
                      ? '予約の確認メール (チケットの URL) が届きます。マイページでこのアドレスの予約をまとめて見られます'
                      : '主催者からの連絡用です。予約時にメールは届きません'}
                </small>
              </label>
            )}
            {booking.needPass && (
              <label className="rv-field">
                <span>合言葉<span className="req">必須</span></span>
                <input value={pass} onChange={(e) => setPass(e.target.value)} maxLength={40} autoComplete="off" />
                <small>主催者から聞いた合言葉を入れてください</small>
              </label>
            )}
          </div>
        )}

        {step === 3 && slot && (
          <div className="rv-card">
            <h2 className="rv-card-title">{waitMode ? 'キャンセル待ちの内容の確認' : '予約内容の確認'}</h2>
            <table className="rv-table">
              <tbody>
                <tr><th>イベント</th><td>{booking.eventName}</td></tr>
                <tr><th>日時</th><td>{formatSlot(slot.date, slot.time)}</td></tr>
                {booking.venue && <tr><th>会場</th><td>{booking.venue}</td></tr>}
                <tr><th>枚数</th><td>{qty} 枚</td></tr>
                <tr><th>お名前</th><td>{name.trim()} 様{qty > 1 && ' (代表者)'}</td></tr>
                {guestNames.map((g, i) => <tr key={i}><th>{i + 2} 枚目</th><td>{g} 様</td></tr>)}
                {email.trim() && <tr><th>メール</th><td style={{ wordBreak: 'break-all' }}>{email.trim()}</td></tr>}
              </tbody>
            </table>
            <p className="rv-note">
              {waitMode
                ? '「キャンセル待ちに並ぶ」を押すと順番が決まります。空きが出たら自動で予約が取れ、チケットが発行されます。締め切りまでに空きが出なければ、そのまま終わります。'
                : `「予約を確定する」を押すと、その場でチケットが発行されます。${booking.allowCancel ? `キャンセルは各回${closeLabel}できます。` : '予約後のキャンセルはできません。'}`}
            </p>
          </div>
        )}

        {step === 4 && waitMode && (
          <div className="rv-card">
            <div className="done-head">
              <div className="done-icon wait" aria-hidden="true">⌛</div>
              <h2 className="done-title">キャンセル待ちに並びました</h2>
            </div>
            <p className="rv-note" style={{ textAlign: 'center' }}>
              次のページで、何番目か・繰り上がったかを確かめられます。
              <br />
              ページの URL は他の人に教えないでください (この端末にも控えを残しています)。
              {email.trim() && getConfig().mail && (
                <>
                  <br />
                  <b>{email.trim()}</b> に確認メールを送りました。届かないときは迷惑メールのフォルダもご確認ください。
                </>
              )}
            </p>
            <a className="rv-btn gold wide" style={{ marginTop: 16 }} href={waitPath(orderId)}>キャンセル待ちの状況を見る</a>
          </div>
        )}

        {step === 4 && !waitMode && (
          <div className="rv-card">
            <div className="done-head">
              <div className="done-icon" aria-hidden="true">✓</div>
              <h2 className="done-title">予約が完了しました</h2>
              <div className="order-no">予約番号<b>{orderId.slice(0, 8).toUpperCase()}</b></div>
            </div>
            <p className="rv-note" style={{ textAlign: 'center' }}>
              次のページで、入場チケット ({qty} 枚) を開けます。
              <br />
              ページの URL は他の人に教えないでください (この端末にも控えを残しています)。
            </p>
            <a className="rv-btn gold wide" style={{ marginTop: 16 }} href={orderPath(orderId)}>チケットを表示する</a>
          </div>
        )}
      </main>

      {step < 4 && !closed && (
        <div className="rv-bar">
          <div className="rv-bar-in">
            {step > 0 && (
              <button className="rv-btn ghost" onClick={() => go((step - 1) as Step)} disabled={sending}>戻る</button>
            )}
            <div className="rv-sum">
              {slot ? (
                <>
                  <b>{formatSlot(slot.date, slot.time)}</b>
                  {step >= 1 && <><br />{qty} 枚</>}
                </>
              ) : (
                '日時を選んでください'
              )}
            </div>
            {step === 0 && <button className="rv-btn" disabled={!slot || maxQty < 1} onClick={() => go(1)}>{waitMode ? 'キャンセル待ちへ' : '次へ'}</button>}
            {step === 1 && <button className="rv-btn" disabled={qty < 1 || qty > maxQty} onClick={() => go(2)}>次へ</button>}
            {step === 2 && <button className="rv-btn" disabled={!infoOk} onClick={() => go(3)}>確認へ</button>}
            {step === 3 && (
              <button className="rv-btn gold" disabled={sending} onClick={submit}>
                {sending ? '送っています…' : waitMode ? 'キャンセル待ちに並ぶ' : '予約を確定する'}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}

const ymOf = (date: string) => date.slice(0, 7);
function addMonth(ym: string, n: number) {
  const [y = 2000, m = 1] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** カレンダーで日を選び、その日の回を選ぶ */
function SlotPicker({ slots, selected, onSelect, waitlist }: { slots: PublicSlot[]; selected: string; onSelect: (id: string) => void; waitlist: boolean }) {
  const byDate = useMemo(() => {
    const m = new Map<string, PublicSlot[]>();
    for (const s of slots) m.set(s.date, [...(m.get(s.date) ?? []), s]);
    return m;
  }, [slots]);
  const dates = [...byDate.keys()].sort();
  const firstOpen = dates.find((d) => byDate.get(d)!.some((s) => s.remaining > 0 && !s.closed)) ?? dates[0] ?? '';
  const selSlot = slots.find((s) => s.id === selected);
  const [day, setDay] = useState(selSlot?.date ?? firstOpen);
  const [ym, setYm] = useState(ymOf(day));
  const minYm = ymOf(dates[0] ?? '');
  const maxYm = ymOf(dates[dates.length - 1] ?? '');

  const [y = 2000, m = 1] = ym.split('-').map(Number);
  const startWd = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(startWd).fill(null)];
  for (let d = 1; d <= days; d++) cells.push(`${ym}-${String(d).padStart(2, '0')}`);

  const dayMark = (date: string) => {
    // 締め切った回は数えない
    const list = byDate.get(date)!.filter((s) => !s.closed);
    if (!list.length) return '×';
    const rest = list.reduce((a, s) => a + Math.max(0, s.remaining), 0);
    const cap = list.reduce((a, s) => a + s.capacity, 0);
    return availabilityMark(rest, cap);
  };
  const daySlots = byDate.get(day) ?? [];

  return (
    <>
      <div className="rv-card">
        <h2 className="rv-card-title">日付を選ぶ</h2>
        <div className="cal-head">
          <button className="cal-nav" aria-label="前の月" disabled={ym <= minYm} onClick={() => setYm(addMonth(ym, -1))}>‹</button>
          <div className="cal-month">{y}年{m}月</div>
          <button className="cal-nav" aria-label="次の月" disabled={ym >= maxYm} onClick={() => setYm(addMonth(ym, 1))}>›</button>
        </div>
        <div className="cal">
          {WEEK.map((w, i) => (
            <div key={w} className={`cal-wd${i === 0 ? ' sun' : i === 6 ? ' sat' : ''}`}>{w}</div>
          ))}
          {cells.map((date, i) => {
            if (!date) return <div key={`e${i}`} />;
            const has = byDate.has(date);
            const mark = has ? dayMark(date) : '';
            const wd = i % 7;
            const cls = ['cal-day', has && 'has', mark === '×' && 'full', date === day && has && 'sel', wd === 0 && 'sun', wd === 6 && 'sat'].filter(Boolean).join(' ');
            return (
              <button
                key={date}
                className={cls}
                disabled={!has}
                aria-pressed={date === day}
                aria-label={has ? `${formatDate(date)} ${mark}` : undefined}
                onClick={() => {
                  setDay(date);
                  if (!byDate.get(date)!.some((s) => s.id === selected)) onSelect('');
                }}
              >
                <span className="cal-n">{Number(date.slice(8))}</span>
                {has && <span className="cal-mark">{mark}</span>}
              </button>
            );
          })}
        </div>
        <div className="cal-legend">
          <span>◎ 空席あり</span>
          <span>○ 半分以下</span>
          <span>△ 残りわずか</span>
          <span>× 満席</span>
        </div>
      </div>

      <div className="rv-card">
        <h2 className="rv-card-title">{day ? `${formatDate(day)} の時間` : '時間を選ぶ'}</h2>
        <div className="slots">
          {daySlots.map((s) => {
            const mark = s.closed ? '−' : availabilityMark(s.remaining, s.capacity);
            const canWait = waitlist && !s.closed && s.remaining <= 0;
            const rest = s.closed ? '受付終了' : s.remaining > 0 ? `残り ${s.remaining} 枚` : canWait ? `満席 ・ キャンセル待ち${s.waiting ? ` ${s.waiting} 組` : 'できます'}` : '満席';
            return (
              <button
                key={s.id}
                className={`slot${s.id === selected ? ' sel' : ''}${canWait ? ' wait' : ''}`}
                disabled={s.closed || (s.remaining <= 0 && !canWait)}
                aria-pressed={s.id === selected}
                onClick={() => onSelect(s.id)}
              >
                <span className="slot-time">{s.time}</span>
                <span className="slot-mark">{mark}</span>
                <span className="slot-rest">{rest}</span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ReservePage />
  </StrictMode>,
);
