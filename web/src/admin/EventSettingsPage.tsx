import { useEffect, useState, type FormEvent } from 'react';
import { formatJst } from '../../../api/src/logic';
import { BOOKING_PASS_MAX, ORDER_MAX, SLOT_CAPACITY_MAX, SLOTS_MAX, STAFF_PIN_MAX, STAFF_PIN_MIN, type EventInput, type MailSettings } from '../../../api/src/types';
import { getConfig } from '../shared/config';
import type { Shared } from './App';
import { api } from './api';
import { MailFields, MailNotice } from './SettingsPage';
import { copyText, qrDataUrl } from './util';

/** イベントの設定: 名前・開催日、スタッフ用 PIN、メール、受付中/終了 */
export function EventSettingsPage(p: Shared) {
  async function save(input: EventInput, done: string): Promise<boolean> {
    try {
      p.onEventSaved(await api.saveEvent(p.event.id, input));
      p.toast(done);
      return true;
    } catch (err) {
      p.handleError(err);
      return false;
    }
  }
  return (
    <>
      <Basics {...p} save={save} />
      <StaffPin {...p} save={save} />
      <Booking {...p} save={save} />
      <Mail {...p} save={save} />
      <Status {...p} save={save} />
    </>
  );
}

type Props = Shared & { save: (input: EventInput, done: string) => Promise<boolean> };

function Basics({ event, save }: Props) {
  const [name, setName] = useState(event.name);
  const [date, setDate] = useState(event.date);
  const [busy, setBusy] = useState(false);
  const changed = name.trim() !== event.name || date !== event.date;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    await save({ name, date }, 'イベントを保存しました');
    setBusy(false);
  }

  return (
    <form className="card" onSubmit={submit}>
      <h1 className="card-title">イベント</h1>
      <div className="field-row">
        <label className="field">
          イベント名 (必須)
          <input className="input" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          開催日
          <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>
      <p className="small muted">名前と開催日を変えると、発行済みのチケットの表示にも反映されます。</p>
      <div className="btn-row">
        <button className="btn btn-primary" disabled={busy || !changed}>
          保存
        </button>
      </div>
    </form>
  );
}

function StaffPin({ event, save, ...p }: Props) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const scanUrl = `${location.origin}/scan.html`;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    if (await save({ staffPin: pin }, event.staffPinSet ? 'PIN を変えました。スタッフに新しい PIN を伝えてください' : 'PIN を決めました')) setPin('');
    setBusy(false);
  }

  return (
    <form className="card" onSubmit={submit}>
      <h2 className="card-title">入場ゲート (スキャナー)</h2>
      <p className="small">
        スタッフは W-SSO を使わず、<strong>このイベントの PIN</strong> でスキャナーに入ります。PIN でイベントが決まり、
        ほかのイベントのチケットは「別のイベントのチケット」として通しません。スタッフのスマホ・タブレットで次の URL を開き、PIN を入力してもらってください。
      </p>
      <div className="url-box">
        <code>{scanUrl}</code>
        <button type="button" className="btn btn-small" onClick={() => copyText(scanUrl).then(() => p.toast('URL をコピーしました'))}>
          コピー
        </button>
      </div>
      {event.staffPinSet ? (
        <p className="small muted">
          PIN は設定済みです (最後に変えた日時: {formatJst(event.staffPinUpdatedAt)})。PIN そのものは保存していないので、ここには表示されません。
        </p>
      ) : (
        <div className="notice notice-warn">まだ PIN がありません。PIN を決めるまで、このイベントのスキャナーは使えません。</div>
      )}
      <label className="field">
        <span>
          {event.staffPinSet ? '新しい PIN' : 'PIN'}{' '}
          <span className="hint">
            ({STAFF_PIN_MIN}〜{STAFF_PIN_MAX} 文字。ほかのイベントと同じ PIN は使えません。変えると、スタッフの端末は次のスキャンで入力し直しになります)
          </span>
        </span>
        <input
          className="input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          minLength={STAFF_PIN_MIN}
          maxLength={STAFF_PIN_MAX}
          required
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\s/g, ''))}
        />
      </label>
      <div className="btn-row">
        <button className="btn btn-primary" disabled={busy || pin.length < STAFF_PIN_MIN}>
          {event.staffPinSet ? 'PIN を変える' : 'PIN を決める'}
        </button>
      </div>
    </form>
  );
}

type SlotRow = { id: string; date: string; time: string; capacity: string; booked: number };
const newSlotId = () => Math.random().toString(36).slice(2, 10);
const TIME_IN_RE = /^([01]?\d|2[0-3])[:：]([0-5]\d)$/;

/** 予約 (参加者が日時と枚数を選んで自分でチケットを取る) */
function Booking({ event, save, ...p }: Props) {
  const b = event.booking;
  const [venue, setVenue] = useState(b.venue);
  const [description, setDescription] = useState(b.description);
  const [maxPerOrder, setMaxPerOrder] = useState(String(b.maxPerOrder));
  const [askEmail, setAskEmail] = useState(b.askEmail);
  const [pass, setPass] = useState('');
  const toRows = () => b.slots.map((s) => ({ id: s.id, date: s.date, time: s.time, capacity: String(s.capacity), booked: s.booked }));
  const [rows, setRows] = useState<SlotRow[]>(toRows);
  const [addDate, setAddDate] = useState(event.date || '');
  const [addTimes, setAddTimes] = useState('10:00, 13:00, 15:00');
  const [addCap, setAddCap] = useState('20');
  const [busy, setBusy] = useState(false);
  const [qr, setQr] = useState('');
  const url = `${(getConfig().siteUrl || location.origin).replace(/\/+$/, '')}/reserve.html?event=${event.id}`;

  useEffect(() => {
    if (b.open) qrDataUrl(url, 320).then(setQr, () => setQr(''));
  }, [b.open, url]);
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
      .map((t) => ({ id: newSlotId(), date: addDate, time: t, capacity: String(cap), booked: 0 }));
    const next = [...rows, ...added].sort((x, y) => `${x.date} ${x.time.padStart(5, '0')}`.localeCompare(`${y.date} ${y.time.padStart(5, '0')}`));
    if (next.length > SLOTS_MAX) return p.toast(`回は ${SLOTS_MAX} までです`, true);
    setRows(next);
  }
  const patch = (id: string, v: Partial<SlotRow>) => setRows(rows.map((r) => (r.id === id ? { ...r, ...v } : r)));
  const totalCap = b.slots.reduce((a, s) => a + s.capacity, 0);

  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        void run(input(), '予約の設定を保存しました');
      }}
    >
      <h2 className="card-title">予約</h2>
      <p className="small">
        受け付けると、参加者が予約ページで日時と枚数を選んで、自分でチケットを取れます (ログインなし・支払いなし・その場で発行)。
        回ごとに定員になると自動で締め切ります。イベントを「終了」にしても締め切られます。
      </p>
      {b.open ? (
        <>
          <div className="notice notice-ok">
            受付中です。予約 {event.bookedCount} / {totalCap} 枚
          </div>
          <div className="url-box">
            <code>{url}</code>
            <button type="button" className="btn btn-small" onClick={() => copyText(url).then(() => p.toast('URL をコピーしました'))}>
              コピー
            </button>
          </div>
          {qr && <img src={qr} alt="予約ページの QR コード" width={160} height={160} />}
          <p className="small muted">この URL を知っている人はだれでも予約できます。仲間うちだけにするときは合言葉を付けてください。</p>
        </>
      ) : (
        <p className="small muted">今は受け付けていません。{event.bookedCount > 0 && `(これまでの予約 ${event.bookedCount} 枚)`}</p>
      )}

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
              <tr><th>日付</th><th>時刻</th><th>定員</th><th>予約</th><th /></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><input className="input" type="date" value={r.date} disabled={r.booked > 0} onChange={(e) => patch(r.id, { date: e.target.value })} /></td>
                  <td><input className="input" type="time" value={r.time} disabled={r.booked > 0} onChange={(e) => patch(r.id, { time: e.target.value })} /></td>
                  <td><input className="input" type="number" min={Math.max(1, r.booked)} max={SLOT_CAPACITY_MAX} value={r.capacity} onChange={(e) => patch(r.id, { capacity: e.target.value })} /></td>
                  <td className="num">{r.booked}</td>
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

function Mail({ event, save, defaults }: Props) {
  const [mail, setMail] = useState<MailSettings>(event.mail);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    await save({ mail }, 'このイベントのメールの設定を保存しました');
    setBusy(false);
  }

  return (
    <form className="card" onSubmit={submit}>
      <h2 className="card-title">メール</h2>
      <p className="small muted">このイベントのチケットをメールで送るときの送信元です。空のままの項目は「共通設定」を使います。</p>
      {defaults && <MailNotice view={defaults} />}
      <MailFields mail={mail} onChange={setMail} domain={defaults?.mailDomain ?? 'wakalabo.net'} defaults={defaults?.mail} />
      <div className="btn-row">
        <button className="btn btn-primary" disabled={busy}>
          保存
        </button>
      </div>
    </form>
  );
}

function Status({ event, save }: Props) {
  const [busy, setBusy] = useState(false);
  const closed = event.status === 'closed';

  async function toggle() {
    if (!closed && !confirm(`「${event.name}」を終了にしますか？\nこのイベントの PIN ではスキャナーに入れなくなり、発行もできなくなります (あとで受付中に戻せます)。`)) return;
    setBusy(true);
    await save({ status: closed ? 'open' : 'closed' }, closed ? '受付中に戻しました' : '終了にしました');
    setBusy(false);
  }

  return (
    <section className="card">
      <h2 className="card-title">受付</h2>
      {closed ? (
        <p className="small">
          このイベントは<strong>終了</strong>しています。PIN でスキャナーに入れず、チケットも発行できません (参加者はチケットを見られます)。
        </p>
      ) : (
        <p className="small">イベントが終わったら終了にしてください。このイベントの PIN でスキャナーに入れなくなります。</p>
      )}
      <div className="btn-row">
        <button className={closed ? 'btn btn-primary' : 'btn'} disabled={busy} onClick={toggle}>
          {closed ? '受付中に戻す' : 'イベントを終了にする'}
        </button>
      </div>
    </section>
  );
}
