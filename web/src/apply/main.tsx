// 申し込みページ (ログインなし)。apply.html?event=<イベント ID>
// 申し込むとその場でチケットが出て、チケットのページ (ticket.html) に移る。
// この端末で取ったチケットは localStorage に覚えておき、もう一度開いたときに「申し込んだチケットを見る」を出す
import { StrictMode, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { formatDate } from '../../../api/src/logic';
import type { PublicApply } from '../../../api/src/types';
import { loadConfig, ticketUrl } from '../shared/config';
import { HttpError, request } from '../shared/http';
import '../ticket/ticket.css';
import './apply.css';

const mineKey = (eventId: string) => `wt.applied.${eventId}`;

function readMine(eventId: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(mineKey(eventId)) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function addMine(eventId: string, ticketId: string) {
  try {
    localStorage.setItem(mineKey(eventId), JSON.stringify([...readMine(eventId), ticketId].slice(-10)));
  } catch {
    /* 覚えられなくても、チケットのページには移る */
  }
}

type State = { name: 'loading' } | { name: 'notfound' } | { name: 'error' } | { name: 'ready'; page: PublicApply };

function ApplyPage() {
  const eventId = (new URLSearchParams(location.search).get('event') ?? '').trim().toLowerCase();
  const [state, setState] = useState<State>({ name: 'loading' });
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mine = readMine(eventId);

  useEffect(() => {
    (async () => {
      if (!eventId) return setState({ name: 'notfound' });
      try {
        await loadConfig();
        const page = await request<PublicApply>(`/public/apply/${encodeURIComponent(eventId)}`);
        setState({ name: 'ready', page });
        document.title = `${page.eventName} 申し込み`;
      } catch (e) {
        setState(e instanceof HttpError && e.status === 404 ? { name: 'notfound' } : { name: 'error' });
      }
    })();
  }, [eventId]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mine.length && !confirm('この端末からはもう申し込んでいます。もう 1 枚申し込みますか？')) return;
    setBusy(true);
    setError('');
    try {
      const r = await request<{ ticketId: string }>(`/public/apply/${encodeURIComponent(eventId)}`, {
        method: 'POST',
        body: { holderName: name, email, pass },
      });
      addMine(eventId, r.ticketId);
      location.href = ticketUrl(r.ticketId);
    } catch (err) {
      setError((err as Error).message);
      if (err instanceof HttpError && err.status === 409 && state.name === 'ready') {
        setState({ name: 'ready', page: { ...state.page, open: false, full: true, remaining: 0 } });
      }
      setBusy(false);
    }
  }

  if (state.name === 'loading') return <p className="message">読み込み中…</p>;
  if (state.name === 'notfound') {
    return (
      <p className="message">
        申し込みページが見つかりませんでした。
        <br />
        URL をご確認ください。
      </p>
    );
  }
  if (state.name === 'error') {
    return (
      <div className="message">
        <p>読み込めませんでした。電波の状態を確かめて、もう一度開いてください。</p>
        <button className="reload" onClick={() => location.reload()}>
          再読み込み
        </button>
      </div>
    );
  }

  const { page } = state;
  return (
    <main className="stub">
      <div className="stub-top">
        <div className="eyebrow">Entry</div>
        <h1 className="event-name">{page.eventName}</h1>
        {page.eventDate && <p className="event-date">{formatDate(page.eventDate)}</p>}
        <span className={page.full ? 'remaining full' : 'remaining'}>
          {page.full ? '満員になりました' : page.open ? `残り ${page.remaining} 枚` : '受付を終了しました'}
        </span>
      </div>
      <div className="perforation" aria-hidden="true" />
      <div className="stub-bottom">
        {page.open ? (
          <form className="apply-form" onSubmit={submit} style={{ width: '100%' }}>
            <label>
              お名前 (チケットに出ます)
              <input required maxLength={60} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            {page.askEmail && (
              <label>
                メールアドレス (主催者だけが見ます)
                <input type="email" required maxLength={254} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </label>
            )}
            {page.needPass && (
              <label>
                合言葉 (主催者から聞いたもの)
                <input required maxLength={40} autoComplete="off" value={pass} onChange={(e) => setPass(e.target.value)} />
              </label>
            )}
            <div className="apply-error" role="alert">
              {error}
            </div>
            <button className="apply-btn" disabled={busy || !name.trim()}>
              {busy ? '申し込んでいます…' : '申し込んでチケットを受け取る'}
            </button>
            <p className="apply-note">申し込むと、その場で入場用のチケット (QR コード) が出ます。そのページをブックマークするか、画面を保存しておいてください。</p>
          </form>
        ) : (
          <p className="apply-note">{error || 'このイベントは申し込みを受け付けていません。'}</p>
        )}
        {mine.map((id, i) => (
          <a key={id} className="mine-link" href={ticketUrl(id)}>
            申し込んだチケットを見る{mine.length > 1 ? ` (${i + 1})` : ''}
          </a>
        ))}
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ApplyPage />
  </StrictMode>,
);
