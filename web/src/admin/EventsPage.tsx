import { useState, type FormEvent } from 'react';
import { formatDate } from '../../../api/src/logic';
import { STAFF_PIN_MAX, STAFF_PIN_MIN, type EventItem } from '../../../api/src/types';
import type { Common, Tab } from './App';
import { api } from './api';

/** はじめの画面: イベントの一覧と、新しいイベントを作る */
export function EventsPage(
  p: Common & {
    events: EventItem[] | null;
    reload: () => Promise<void>;
    open: (id: string, tab?: Tab) => void;
    onCreated: (e: EventItem) => void;
  },
) {
  const [creating, setCreating] = useState(false);
  const [showClosed, setShowClosed] = useState(false);

  if (!p.events) return <p className="muted">読み込み中…</p>;
  const open = p.events.filter((e) => e.status === 'open');
  const closed = p.events.filter((e) => e.status === 'closed');

  return (
    <>
      <section className="card">
        <div className="card-head">
          <h1 className="card-title">イベント</h1>
          {!creating && (
            <button className="btn btn-primary btn-small" onClick={() => setCreating(true)}>
              ＋ 新しいイベント
            </button>
          )}
        </div>
        {creating && (
          <NewEvent
            {...p}
            onCancel={() => setCreating(false)}
            onCreated={(e) => {
              p.onCreated(e);
              p.toast(`「${e.name}」を作りました`);
              p.open(e.id);
            }}
          />
        )}
        {!p.events.length && !creating && (
          <p className="muted">まだイベントがありません。「新しいイベント」から作ると、そのイベントのチケットの発行・スタッフ用 PIN・メールの設定ができます。</p>
        )}
        {!!p.events.length && !open.length && <p className="muted">受付中のイベントはありません。</p>}
        <ul className="event-list">
          {open.map((e) => (
            <EventRow key={e.id} event={e} open={p.open} />
          ))}
        </ul>
      </section>

      {!!closed.length && (
        <section className="card">
          <div className="card-head">
            <h2 className="card-title">終了したイベント ({closed.length})</h2>
            <button className="btn btn-small btn-ghost" onClick={() => setShowClosed((v) => !v)}>
              {showClosed ? '隠す' : '表示'}
            </button>
          </div>
          {showClosed && (
            <ul className="event-list">
              {closed.map((e) => (
                <EventRow key={e.id} event={e} open={p.open} />
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}

function EventRow({ event: e, open }: { event: EventItem; open: (id: string, tab?: Tab) => void }) {
  return (
    <li>
      <button className="event-row" onClick={() => open(e.id)}>
        <span className="event-row-main">
          <strong>{e.name}</strong>
          <span className="sub">
            {e.date ? formatDate(e.date) : '開催日なし'}
            {e.status === 'closed' && <span className="badge badge-closed">終了</span>}
            {e.status === 'open' && !e.staffPinSet && <span className="badge badge-warn">PIN 未設定</span>}
            {e.status === 'open' && e.booking.open && <span className="badge badge-used">予約受付中</span>}
          </span>
        </span>
        <span className="event-row-stats">
          発行 <strong>{e.ticketCount}</strong> ・ 入場 <strong>{e.usedCount}</strong>
        </span>
        <span aria-hidden="true" className="chevron">
          ›
        </span>
      </button>
    </li>
  );
}

function NewEvent(p: Common & { onCancel: () => void; onCreated: (e: EventItem) => void }) {
  const [name, setName] = useState('');
  const [date, setDate] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true);
    try {
      p.onCreated(await api.createEvent({ name, date, staffPin: pin || undefined }));
    } catch (err) {
      p.handleError(err);
      setBusy(false);
    }
  }

  return (
    <form className="subcard" onSubmit={submit}>
      <div className="field-row">
        <label className="field">
          イベント名 (必須)
          <input className="input" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="例: 夏祭り 2026" autoFocus />
        </label>
        <label className="field">
          <span>
            開催日 <span className="hint">(任意。チケットとメールに出ます)</span>
          </span>
          <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>
      <label className="field">
        <span>
          スタッフ用 PIN{' '}
          <span className="hint">
            ({STAFF_PIN_MIN}〜{STAFF_PIN_MAX} 文字。入場ゲートのスタッフがスキャナーに入るときに使う。ほかのイベントと同じ PIN は使えません。あとからでも決められます)
          </span>
        </span>
        <input
          className="input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          minLength={STAFF_PIN_MIN}
          maxLength={STAFF_PIN_MAX}
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\s/g, ''))}
        />
      </label>
      <div className="btn-row">
        <button className="btn btn-primary" disabled={busy}>
          {busy ? '作っています…' : '作る'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={p.onCancel}>
          やめる
        </button>
      </div>
    </form>
  );
}
