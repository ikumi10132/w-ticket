import { useState, type FormEvent } from 'react';
import { formatJst } from '../../../api/src/logic';
import { STAFF_PIN_MAX, STAFF_PIN_MIN, type EventInput, type MailSettings } from '../../../api/src/types';
import type { Shared } from './App';
import { api } from './api';
import { MailFields, MailNotice } from './SettingsPage';
import { copyText } from './util';

/** イベントの設定: 名前・開催日、スタッフ用 PIN、メール、受付中/終了 (予約は BookingPage) */
export function EventSettingsPage(p: Shared) {
  const save = useSaveEvent(p);
  return (
    <>
      <Basics {...p} save={save} />
      <StaffPin {...p} save={save} />
      <Mail {...p} save={save} />
      <Status {...p} save={save} />
    </>
  );
}

export type Props = Shared & { save: (input: EventInput, done: string) => Promise<boolean> };

/** イベントを保存して、終わったら知らせる */
export function useSaveEvent(p: Shared) {
  return async function save(input: EventInput, done: string): Promise<boolean> {
    try {
      p.onEventSaved(await api.saveEvent(p.event.id, input));
      p.toast(done);
      return true;
    } catch (err) {
      p.handleError(err);
      return false;
    }
  };
}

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
