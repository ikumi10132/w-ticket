// 予約: 使い方 (やること順のチェックリスト)、予約ページへのリンク・QR、予約の設定 (回の編集)
import { useEffect, useState, type ReactNode } from 'react';
import { formatSlot } from '../../../api/src/logic';
import { BOOKING_PASS_MAX, CLOSE_OPTIONS, ORDER_MAX, SLOT_CAPACITY_MAX, SLOTS_MAX, type EventInput } from '../../../api/src/types';
import { getConfig } from '../shared/config';
import type { Shared } from './App';
import { useSaveEvent, type Props } from './EventSettingsPage';
import { copyText, qrDataUrl } from './util';

export const reserveUrl = (eventId: string) => `${(getConfig().siteUrl || location.origin).replace(/\/+$/, '')}/reserve.html?event=${eventId}`;

export function BookingPage(p: Shared) {
  const save = useSaveEvent(p);
  return (
    <>
      <Guide {...p} save={save} />
      <BookingSettings {...p} save={save} />
    </>
  );
}

/** 使い方と、予約ページへの入口 */
function Guide({ event, go, toast }: Props) {
  const b = event.booking;
  const url = reserveUrl(event.id);
  const [qr, setQr] = useState('');
  const closed = event.status === 'closed';
  const live = b.open && !closed;
  useEffect(() => {
    qrDataUrl(url, 320).then(setQr, () => setQr(''));
  }, [url]);
  const totalCap = b.slots.reduce((a, s) => a + s.capacity, 0);
  const next = b.slots.find((s) => s.booked < s.capacity);

  const share = async () => {
    try {
      if (navigator.share) await navigator.share({ title: `${event.name} のチケット予約`, url });
      else await copyText(url).then(() => toast('URL をコピーしました'));
    } catch {
      /* 共有をやめた */
    }
  };

  const steps: { done: boolean; title: string; body: ReactNode }[] = [
    {
      done: b.slots.length > 0,
      title: '回 (日時と定員) を作る',
      body: <>下の「予約の設定」で、日付・時刻・定員を入れて「回を足す」→「保存」。会場や紹介文もここで入れます。</>,
    },
    {
      done: b.open,
      title: '「受付を始める」を押す',
      body: <>押すと予約ページが開けるようになります。止めるまで (または回が満席になるまで) 受け付けます。</>,
    },
    {
      done: false,
      title: '予約ページの URL か QR を配る',
      body: <>上の「予約ページを開く」で、参加者が見る画面を確かめられます。URL は LINE・SNS・チラシ (QR) や eventor のページに貼ってください。</>,
    },
    {
      done: event.staffPinSet,
      title: '当日はスキャナーで QR を読む',
      body: (
        <>
          スタッフ用 PIN を決めておき、スマホで <code>scan.html</code> を開いて PIN を入れます。左右のはしを同時に長押しすると入場の状況が見られます。
          {!event.staffPinSet && (
            <>
              {' '}
              <button type="button" className="link-btn" onClick={() => go('settings')}>
                PIN を決める ›
              </button>
            </>
          )}
        </>
      ),
    },
  ];

  return (
    <section className="card">
      <div className="bk-head">
        <h2 className="card-title">予約ページ</h2>
        <span className={`badge ${live ? 'badge-used' : closed ? 'badge-closed' : 'badge-warn'}`}>{live ? '受付中' : closed ? 'イベント終了' : '受付前'}</span>
      </div>
      <p className="small">
        参加者が自分で日時と枚数を選んでチケットを取るページです (ログインなし・支払いなし・その場で QR を発行)。
        {b.slots.length > 0 && (
          <>
            {' '}
            いまの予約は <strong>{event.bookedCount}</strong> / {totalCap} 枚{next && ` (次の空きは ${formatSlot(next.date, next.time)})`}。
          </>
        )}
      </p>

      <div className="bk-entry">
        {qr && <img className="bk-qr" src={qr} alt="予約ページの QR コード" width={140} height={140} />}
        <div className="bk-entry-main">
          <div className="url-box">
            <code>{url}</code>
          </div>
          <div className="btn-row">
            {live ? (
              <a className="btn btn-primary" href={url} target="_blank" rel="noopener">
                予約ページを開く ↗
              </a>
            ) : (
              <button type="button" className="btn btn-primary" disabled title="受付を始めると開けます">
                予約ページを開く ↗
              </button>
            )}
            <button type="button" className="btn" onClick={() => copyText(url).then(() => toast('URL をコピーしました'))}>
              URL をコピー
            </button>
            <button type="button" className="btn" onClick={() => void share()}>
              共有…
            </button>
          </div>
          {!live && <p className="small muted">{closed ? 'イベントが終了しているので、予約ページは開けません。' : '「受付を始める」までは、参加者が開いても「受け付けていません」と出ます。URL は先に配っておけます。'}</p>}
        </div>
      </div>

      <h3 className="card-subtitle" style={{ marginTop: 20 }}>使い方</h3>
      <ol className="bk-steps">
        {steps.map((s, i) => (
          <li key={s.title} className={s.done ? 'done' : ''}>
            <span className="bk-n" aria-hidden="true">{s.done ? '✓' : i + 1}</span>
            <div>
              <strong>{s.title}</strong>
              <div className="small muted">{s.body}</div>
            </div>
          </li>
        ))}
      </ol>
      <p className="small muted">
        予約で取られたチケットは「発行済み一覧」に、回の日時と「予約 + 予約番号」つきで出ます。予約した人は、完了画面か予約ページの「この端末で予約したもの」からチケットを開けます。
      </p>
    </section>
  );
}

type SlotRow = { id: string; date: string; time: string; capacity: string; booked: number; waiting: number };
const newSlotId = () => Math.random().toString(36).slice(2, 10);
const TIME_IN_RE = /^([01]?\d|2[0-3])[:：]([0-5]\d)$/;

/** 予約 (参加者が日時と枚数を選んで自分でチケットを取る) */
function BookingSettings({ event, save, ...p }: Props) {
  const b = event.booking;
  const [venue, setVenue] = useState(b.venue);
  const [description, setDescription] = useState(b.description);
  const [maxPerOrder, setMaxPerOrder] = useState(String(b.maxPerOrder));
  const [askEmail, setAskEmail] = useState(b.askEmail);
  const [closeMinutes, setCloseMinutes] = useState(b.closeMinutes);
  const [allowCancel, setAllowCancel] = useState(b.allowCancel);
  const [waitlist, setWaitlist] = useState(b.waitlist);
  const [pass, setPass] = useState('');
  const toRows = () => b.slots.map((s) => ({ id: s.id, date: s.date, time: s.time, capacity: String(s.capacity), booked: s.booked, waiting: s.waiting }));
  const [rows, setRows] = useState<SlotRow[]>(toRows);
  const [addDate, setAddDate] = useState(event.date || '');
  const [addTimes, setAddTimes] = useState('10:00, 13:00, 15:00');
  const [addCap, setAddCap] = useState('20');
  const [busy, setBusy] = useState(false);
  // 保存すると予約の数が新しくなるので、表を取り直す
  useEffect(() => setRows(toRows()), [event]); // eslint-disable-line react-hooks/exhaustive-deps

  const n = Number(maxPerOrder);
  const maxOk = Number.isInteger(n) && n >= 1 && n <= ORDER_MAX;
  const rowsOk = rows.every((r) => {
    const c = Number(r.capacity);
    return r.date && TIME_IN_RE.test(r.time) && Number.isInteger(c) && c >= Math.max(1, r.booked) && c <= SLOT_CAPACITY_MAX;
  });
  const ok = maxOk && rowsOk && rows.length <= SLOTS_MAX;

  function input(extra: NonNullable<EventInput['booking']> = {}): NonNullable<EventInput['booking']> {
    return {
      venue,
      description,
      maxPerOrder: n,
      askEmail,
      closeMinutes,
      allowCancel,
      waitlist,
      ...(pass && { pass }),
      slots: rows.map((r) => ({ id: r.id, date: r.date, time: r.time.replace('：', ':').padStart(5, '0'), capacity: Number(r.capacity) })),
      ...extra,
    };
  }
  async function run(data: NonNullable<EventInput['booking']>, done: string) {
    setBusy(true);
    if (await save({ booking: data }, done)) setPass('');
    setBusy(false);
  }

  function addSlots() {
    const cap = Number(addCap);
    if (!addDate) return p.toast('日付を選んでください', true);
    if (!Number.isInteger(cap) || cap < 1 || cap > SLOT_CAPACITY_MAX) return p.toast(`定員は 1〜${SLOT_CAPACITY_MAX} にしてください`, true);
    const times = addTimes.split(/[,、\s]+/).filter(Boolean);
    const bad = times.find((t) => !TIME_IN_RE.test(t));
    if (!times.length || bad) return p.toast(bad ? `「${bad}」は時刻として読めません (例 13:00)` : '時刻を入れてください', true);
    const exists = new Set(rows.map((r) => `${r.date} ${r.time.padStart(5, '0')}`));
    const added = times
      .map((t) => t.replace('：', ':').padStart(5, '0'))
      .filter((t) => !exists.has(`${addDate} ${t}`))
      .map((t) => ({ id: newSlotId(), date: addDate, time: t, capacity: String(cap), booked: 0, waiting: 0 }));
    const next = [...rows, ...added].sort((x, y) => `${x.date} ${x.time.padStart(5, '0')}`.localeCompare(`${y.date} ${y.time.padStart(5, '0')}`));
    if (next.length > SLOTS_MAX) return p.toast(`回は ${SLOTS_MAX} までです`, true);
    setRows(next);
  }
  const patch = (id: string, v: Partial<SlotRow>) => setRows(rows.map((r) => (r.id === id ? { ...r, ...v } : r)));

  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        void run(input(), '予約の設定を保存しました');
      }}
    >
      <h2 className="card-title">予約の設定</h2>
      <div className="field-row">
        <label className="field">
          <span>会場 <span className="hint">(任意)</span></span>
          <input className="input" maxLength={100} value={venue} onChange={(e) => setVenue(e.target.value)} />
        </label>
        <label className="field">
          <span>1 回の予約で取れる枚数 <span className="hint">(1〜{ORDER_MAX})</span></span>
          <input className="input" type="number" min={1} max={ORDER_MAX} required value={maxPerOrder} onChange={(e) => setMaxPerOrder(e.target.value)} />
        </label>
      </div>
      <label className="field">
        <span>紹介文 <span className="hint">(任意。予約ページの上に出ます)</span></span>
        <textarea className="input" maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <div className="field-row">
        <label className="field">
          <span>
            {b.hasPass ? '新しい合言葉' : '合言葉'} <span className="hint">(任意。全角・半角、ひらがな・カタカナは区別しない)</span>
          </span>
          <input className="input" type="text" autoComplete="off" maxLength={BOOKING_PASS_MAX} value={pass} onChange={(e) => setPass(e.target.value)} placeholder={b.hasPass ? '設定済み (変えるときだけ入力)' : 'なし'} />
        </label>
      </div>
      <label className="small">
        <input type="checkbox" checked={askEmail} onChange={(e) => setAskEmail(e.target.checked)} /> メールアドレスも入れてもらう (必須にする)
      </label>

      <h3 className="card-subtitle" style={{ marginTop: 20 }}>締め切り・キャンセル</h3>
      <div className="field-row">
        <label className="field">
          <span>予約・キャンセルの締め切り <span className="hint">(回ごと)</span></span>
          <select className="input" value={closeMinutes} onChange={(e) => setCloseMinutes(Number(e.target.value))}>
            {CLOSE_OPTIONS.map((o) => (
              <option key={o.minutes} value={o.minutes}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="small">
        <input type="checkbox" checked={allowCancel} onChange={(e) => setAllowCancel(e.target.checked)} /> 予約した人が自分でキャンセルできる (締め切りまで。入場済みのチケットはキャンセルできない)
      </label>
      <br />
      <label className="small">
        <input type="checkbox" checked={waitlist} onChange={(e) => setWaitlist(e.target.checked)} /> 満席の回にキャンセル待ちを受け付ける
      </label>
      <p className="small muted">
        キャンセルや定員を増やして空いたら、先に並んだ人から自動で繰り上げてチケットを出します (入る枚数の人から。締め切りを過ぎたら繰り上げない)。
        メールアドレスを入れた人には、繰り上がったときにお知らせを 1 通送ります。
      </p>

      <h3 className="card-subtitle" style={{ marginTop: 20 }}>回 (日時と定員)</h3>
      <div className="slot-add">
        <label className="field">
          <span>日付</span>
          <input className="input" type="date" value={addDate} onChange={(e) => setAddDate(e.target.value)} />
        </label>
        <label className="field">
          <span>時刻 <span className="hint">(「,」で区切ってまとめて)</span></span>
          <input className="input" value={addTimes} onChange={(e) => setAddTimes(e.target.value)} />
        </label>
        <label className="field">
          <span>定員</span>
          <input className="input" type="number" min={1} max={SLOT_CAPACITY_MAX} value={addCap} onChange={(e) => setAddCap(e.target.value)} />
        </label>
        <button type="button" className="btn" onClick={addSlots}>回を足す</button>
      </div>
      {rows.length === 0 ? (
        <p className="small muted">まだ回がありません。日付と時刻を入れて「回を足す」を押してください。</p>
      ) : (
        <div className="table-wrap">
          <table className="slot-table">
            <thead>
              <tr><th>日付</th><th>時刻</th><th>定員</th><th>予約</th><th>待ち</th><th /></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><input className="input" type="date" value={r.date} disabled={r.booked > 0} onChange={(e) => patch(r.id, { date: e.target.value })} /></td>
                  <td><input className="input" type="time" value={r.time} disabled={r.booked > 0} onChange={(e) => patch(r.id, { time: e.target.value })} /></td>
                  <td><input className="input" type="number" min={Math.max(1, r.booked)} max={SLOT_CAPACITY_MAX} value={r.capacity} onChange={(e) => patch(r.id, { capacity: e.target.value })} /></td>
                  <td className="num">{r.booked}</td>
                  <td className="num">{r.waiting || ''}</td>
                  <td>
                    <button type="button" className="btn btn-small" disabled={r.booked > 0} title={r.booked > 0 ? '予約が入っている回は消せません' : undefined} onClick={() => setRows(rows.filter((x) => x.id !== r.id))}>
                      消す
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="small muted">予約が入った回は日時を変えたり消したりできません (定員は予約の数まで減らせます)。過ぎた回は予約ページに出ません。</p>

      <div className="btn-row">
        {b.open ? (
          <button type="button" className="btn" disabled={busy} onClick={() => confirm('予約の受付を止めますか？ (取られたチケットはそのまま使えます)') && run({ open: false }, '予約の受付を止めました')}>
            受付を止める
          </button>
        ) : (
          <button type="button" className="btn btn-primary" disabled={busy || !ok || rows.length === 0} onClick={() => run(input({ open: true }), '予約の受付を始めました')}>
            受付を始める
          </button>
        )}
        {b.hasPass && (
          <button type="button" className="btn" disabled={busy} onClick={() => run({ pass: '' }, '合言葉を外しました')}>
            合言葉を外す
          </button>
        )}
        <button className="btn btn-primary" disabled={busy || !ok}>
          保存
        </button>
      </div>
    </form>
  );
}

