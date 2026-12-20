// マイページ (ログインなし)。メールで届いたリンク (#t=<トークン>、7 日) で、そのアドレスの予約・キャンセル待ちをまとめて見る。
// トークンはこの端末の localStorage にだけ置く。メールが使えない間は、この端末に残っている予約の控えだけ出す
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { formatJst, formatSlot } from '../../../api/src/logic';
import type { MyItem, MyPage } from '../../../api/src/types';
import { getConfig, loadConfig } from '../shared/config';
import { HttpError, request } from '../shared/http';
import { orderPath, savedOrders, savedPath, waitPath } from './saved';
import './reserve.css';

const TOKEN_KEY = 'wt.mypage';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readToken(): string {
  // メールのリンクから来たら、トークンを控えて URL から消す (画面の共有・スクリーンショットで漏れないように)
  const m = /(?:^#|&)t=([A-Za-z0-9_-]{10,100})/.exec(location.hash);
  if (m?.[1]) {
    try {
      localStorage.setItem(TOKEN_KEY, m[1]);
    } catch {
      /* 控えられなくても、今回は開ける */
    }
    history.replaceState(null, '', location.pathname);
    return m[1];
  }
  try {
    return localStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

function forgetToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* なにもしない */
  }
}

const STATUS: Record<MyItem['status'], { label: string; cls: string }> = {
  active: { label: '予約済み', cls: 'ok' },
  promoted: { label: '繰り上がりで予約済み', cls: 'ok' },
  waiting: { label: 'キャンセル待ち', cls: 'wait' },
  used: { label: '入場済み', cls: 'done' },
  past: { label: '終了', cls: 'done' },
  cancelled: { label: 'キャンセル済み', cls: 'off' },
  expired: { label: '受付終了 (繰り上がらず)', cls: 'off' },
};
const isUpcoming = (i: MyItem) => i.status === 'active' || i.status === 'promoted' || i.status === 'waiting';
const itemPath = (i: MyItem) => (i.kind === 'wait' ? waitPath(i.id) : orderPath(i.id));

type View = { name: 'loading' } | { name: 'list'; data: MyPage } | { name: 'ask'; note?: string };

function App() {
  const [view, setView] = useState<View>({ name: 'loading' });
  const [mailOn, setMailOn] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        await loadConfig();
      } catch {
        /* 下の request でエラーを出す */
      }
      setMailOn(!!getConfig().mail);
      const token = readToken();
      if (!token) return setView({ name: 'ask' });
      try {
        setView({ name: 'list', data: await request<MyPage>('/public/mypage', { method: 'POST', body: { token } }) });
      } catch (e) {
        if (e instanceof HttpError && e.status === 401) forgetToken();
        setView({ name: 'ask', note: e instanceof Error ? e.message : '読み込めませんでした' });
      }
    })();
  }, []);

  return (
    <>
      <header className="rv-brand">
        <div className="rv-brand-in">
          <div>W-<span>ticket</span></div>
        </div>
      </header>
      <section className="rv-hero">
        <div className="rv-hero-in">
          <div className="rv-eyebrow">MY PAGE</div>
          <h1 className="rv-title">マイページ</h1>
          <div className="rv-meta">
            {view.name === 'list' ? <span>✉️ {view.data.email} の予約</span> : <span>予約したチケットをまとめて確認できます</span>}
          </div>
        </div>
      </section>
      <main className="rv-wrap" style={{ paddingBottom: 40 }}>
        {view.name === 'loading' && <p className="rv-message">読み込み中…</p>}
        {view.name === 'list' && <List data={view.data} onLogout={() => (forgetToken(), setView({ name: 'ask' }))} />}
        {view.name === 'ask' && (
          <>
            {view.note && <div className="rv-error" role="alert">{view.note}</div>}
            {mailOn && <AskLink />}
            <DeviceList />
          </>
        )}
      </main>
    </>
  );
}

function List({ data, onLogout }: { data: MyPage; onLogout: () => void }) {
  const upcoming = data.items.filter(isUpcoming).sort((a, b) => `${a.slotDate} ${a.slotTime}`.localeCompare(`${b.slotDate} ${b.slotTime}`));
  const others = data.items.filter((i) => !isUpcoming(i));
  return (
    <>
      <div className="rv-card">
        <h2 className="rv-card-title">これからの予約</h2>
        {upcoming.length ? <Items items={upcoming} /> : <p className="rv-note" style={{ marginTop: 0 }}>これからの予約はありません。</p>}
      </div>
      {others.length > 0 && (
        <div className="rv-card">
          <h2 className="rv-card-title">これまでの予約</h2>
          <Items items={others} />
        </div>
      )}
      <p className="rv-note" style={{ textAlign: 'center' }}>
        このページは {formatJst(data.expiresAt)} まで、この端末で開けます。
        <br />
        <button className="mp-link" onClick={onLogout}>この端末でマイページを閉じる</button>
      </p>
    </>
  );
}

function Items({ items }: { items: MyItem[] }) {
  return (
    <ul className="mp-list">
      {items.map((i) => {
        const st = STATUS[i.status];
        return (
          <li key={`${i.kind}-${i.id}`}>
            <a className="mp-item" href={itemPath(i)}>
              <div className="mp-top">
                <span className={`mp-badge ${st.cls}`}>{st.label}{i.status === 'waiting' && i.position > 0 ? ` ${i.position} 番目` : ''}</span>
                <span className="mp-qty">{i.quantity} 枚</span>
              </div>
              <div className="mp-name">{i.eventName || '(イベント)'}</div>
              <div className="mp-meta">
                {i.slotDate && <span>📅 {formatSlot(i.slotDate, i.slotTime)}</span>}
                {i.venue && <span>📍 {i.venue}</span>}
              </div>
              <span className="mp-go" aria-hidden="true">›</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

function AskLink() {
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState('');
  const [error, setError] = useState('');
  const ok = EMAIL_RE.test(email.trim());

  const send = async () => {
    setSending(true);
    setError('');
    try {
      await request('/public/mypage/link', { method: 'POST', body: { email: email.trim() } });
      setSent(email.trim());
    } catch (e) {
      setError(e instanceof Error ? e.message : '送れませんでした');
    } finally {
      setSending(false);
    }
  };

  if (sent) {
    return (
      <div className="rv-card" style={{ textAlign: 'center' }}>
        <div className="done-icon wait" aria-hidden="true">✉</div>
        <h2 className="done-title" style={{ marginTop: 10 }}>メールを確認してください</h2>
        <p className="rv-note">
          <b>{sent}</b> で予約がある場合は、マイページを開くリンクを送りました (7 日間有効)。
          <br />
          数分たっても届かないときは、迷惑メールのフォルダと、予約のときに入れたアドレスかどうかをご確認ください。
        </p>
        <button className="rv-btn ghost" style={{ marginTop: 14 }} onClick={() => setSent('')}>別のアドレスで送る</button>
      </div>
    );
  }
  return (
    <div className="rv-card">
      <h2 className="rv-card-title">メールでマイページを開く</h2>
      <p className="rv-note" style={{ marginTop: 0 }}>予約のときに入れたメールアドレスに、マイページを開くリンクを送ります。パスワードはいりません。</p>
      {error && <div className="rv-error" role="alert">{error}</div>}
      <label className="rv-field" style={{ marginTop: 12 }}>
        <span>メールアドレス</span>
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} autoComplete="email" inputMode="email" onKeyDown={(e) => e.key === 'Enter' && ok && !sending && send()} />
      </label>
      <button className="rv-btn gold wide" style={{ marginTop: 14 }} disabled={!ok || sending} onClick={send}>
        {sending ? '送っています…' : 'リンクを送る'}
      </button>
    </div>
  );
}

/** この端末で予約したもの (メールを入れなかった予約もここに出る) */
function DeviceList() {
  const list = savedOrders();
  if (!list.length) return null;
  return (
    <div className="rv-card">
      <h2 className="rv-card-title">この端末で予約したもの</h2>
      <ul className="mp-list">
        {list.map((o) => (
          <li key={`${o.kind ?? 'order'}-${o.orderId}`}>
            <a className="mp-item" href={savedPath(o)}>
              <div className="mp-top">
                <span className={`mp-badge ${o.kind === 'wait' ? 'wait' : 'ok'}`}>{o.kind === 'wait' ? 'キャンセル待ち' : '予約'}</span>
                <span className="mp-qty">{o.quantity} 枚</span>
              </div>
              <div className="mp-name">{o.eventName}</div>
              <div className="mp-meta"><span>📅 {o.slot}</span></div>
              <span className="mp-go" aria-hidden="true">›</span>
            </a>
          </li>
        ))}
      </ul>
      <p className="rv-note">状態 (キャンセル・入場) は開いた先で確認できます。</p>
    </div>
  );
}

// 開いたままのページでメールのリンクを押したとき (# だけ変わる) も読み直す
window.addEventListener('hashchange', () => location.reload());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
