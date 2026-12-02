import { useEffect, useState, type FormEvent } from 'react';
import type { Ticket } from '../../../api/src/types';
import { ticketUrl } from '../shared/config';
import type { Shared } from './App';
import { api } from './api';
import { copyText, mailtoHref, qrDataUrl } from './util';

export function IssuePage(p: Shared) {
  const [holderName, setHolderName] = useState('');
  const [email, setEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<Ticket | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const t = await api.issue(p.event.id, { holderName, email, notes });
      setIssued(t);
      p.upsert(t);
      setHolderName('');
      setEmail('');
      setNotes('');
    } catch (err) {
      p.handleError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form className="card" onSubmit={submit}>
        <h1 className="card-title">チケットを発行</h1>
        {p.event.status === 'closed' && (
          <div className="notice notice-warn">このイベントは終了しています。発行するには「イベントの設定」で受付中に戻してください。</div>
        )}
        {p.event.status === 'open' && !p.event.staffPinSet && (
          <div className="notice notice-warn">
            スタッフ用 PIN がまだありません。入場ゲートで使う前に{' '}
            <button type="button" className="link-button" onClick={() => p.go('settings')}>
              イベントの設定
            </button>{' '}
            で決めてください。
          </div>
        )}
        <label className="field">
          氏名 (必須)
          <input className="input" required maxLength={100} value={holderName} onChange={(e) => setHolderName(e.target.value)} placeholder="例: 山田 太郎" />
        </label>
        <div className="field-row">
          <label className="field">
            <span>
              メールアドレス <span className="hint">(任意。メールで送るときに使う)</span>
            </span>
            <input className="input" type="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="example@mail.com" />
          </label>
          <label className="field">
            <span>
              メモ <span className="hint">(任意。参加者には見えません)</span>
            </span>
            <input className="input" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="例: VIP 席" />
          </label>
        </div>
        <div className="btn-row">
          <button className="btn btn-primary" disabled={busy || p.event.status === 'closed'}>
            {busy ? '発行しています…' : 'チケットを発行'}
          </button>
        </div>
      </form>

      {issued && <Issued ticket={issued} {...p} onChange={setIssued} />}
    </>
  );
}

function Issued({ ticket, onChange, ...p }: Shared & { ticket: Ticket; onChange: (t: Ticket) => void }) {
  const url = ticketUrl(ticket.id);
  const [qr, setQr] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    qrDataUrl(url).then(setQr, () => setQr(''));
  }, [url]);

  async function send() {
    setSending(true);
    try {
      const t = await api.email(ticket.id);
      onChange(t);
      p.upsert(t);
      p.toast(`${t.email} に送りました`);
    } catch (e) {
      p.handleError(e);
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="card" aria-live="polite">
      <div className="notice notice-ok">
        <strong>{ticket.holderName}</strong> さんのチケットを発行しました。下の URL を参加者に送ってください。
      </div>
      <div className="issued">
        {qr && (
          <div className="issued-qr">
            <img src={qr} alt="チケットの QR コード" width={160} height={160} />
          </div>
        )}
        <div className="issued-body">
          <div className="url-box">
            <code>{url}</code>
            <button
              type="button"
              className="btn btn-small"
              onClick={() => copyText(url).then(() => p.toast('URL をコピーしました'))}
            >
              コピー
            </button>
          </div>
          <div className="btn-row">
            {ticket.email && p.mailEnabled && (
              <button type="button" className="btn btn-primary btn-small" disabled={sending} onClick={send}>
                {sending ? '送っています…' : ticket.emailedAt ? 'もう一度メールで送る' : `${ticket.email} にメールで送る`}
              </button>
            )}
            {ticket.email && (
              <a className="btn btn-small" href={mailtoHref(ticket, p.event, p.event.mail.footer || p.defaults?.mail.footer || '')}>
                自分のメールアプリで送る
              </a>
            )}
            <a className="btn btn-small" href={url} target="_blank" rel="noopener">
              チケットを開く
            </a>
          </div>
          {ticket.emailedAt && <p className="small muted">メールで送りました</p>}
        </div>
      </div>
    </section>
  );
}
