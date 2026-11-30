import { useCallback, useEffect, useRef, useState } from 'react';
import type { Ticket } from '../../../api/src/types';
import { APP_ID, getConfig, loadConfig } from '../shared/config';
import { initLog, logError, logView } from '../shared/wakalabo-log';
import { getAccessToken, handleRedirect, isLoggedIn, login, logout } from '../shared/wsso-client';
import { api, AuthError } from './api';
import { IssuePage } from './IssuePage';
import { ListPage } from './ListPage';
import { SettingsPage } from './SettingsPage';

type Phase = { name: 'loading' } | { name: 'login' } | { name: 'ready' } | { name: 'error'; message: string };

export function App() {
  const [phase, setPhase] = useState<Phase>({ name: 'loading' });

  useEffect(() => {
    (async () => {
      try {
        const config = await loadConfig();
        handleRedirect();
        setPhase(config.mock || isLoggedIn() ? { name: 'ready' } : { name: 'login' });
      } catch (e) {
        setPhase({ name: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    })();
  }, []);

  if (phase.name === 'loading') return <div className="center muted">読み込み中…</div>;
  if (phase.name === 'error') {
    return (
      <div className="center">
        <p className="error-text">{phase.message}</p>
        <button className="btn" onClick={() => location.reload()}>再読み込み</button>
      </div>
    );
  }
  if (phase.name === 'login') {
    return (
      <div className="center login">
        <img src="/icon.svg" alt="" width={64} height={64} />
        <h1>W-ticket</h1>
        <p className="muted small">チケットの発行と管理。管理者は W-SSO でログインしてください。</p>
        <button className="btn btn-primary" style={{ width: '100%', maxWidth: 320 }} onClick={() => login()}>
          W-SSO でログイン
        </button>
        <p className="muted small">
          入場ゲートのスタッフは <a href="/scan.html">スキャナー</a> を開いてください (PIN で入れます)
        </p>
      </div>
    );
  }
  return <Main onAuthError={() => setPhase({ name: 'login' })} />;
}

export type Tab = 'issue' | 'list' | 'settings';
const TABS: { id: Tab; label: string }[] = [
  { id: 'issue', label: '発行' },
  { id: 'list', label: '発行済み一覧' },
  { id: 'settings', label: '設定' },
];

export interface Shared {
  tickets: Ticket[] | null;
  reload: () => Promise<void>;
  /** 発行・メール送信のあと、一覧を待たずに 1 件だけ差し替える */
  upsert: (t: Ticket) => void;
  toast: (text: string, error?: boolean) => void;
  handleError: (e: unknown) => void;
  go: (tab: Tab) => void;
  mailEnabled: boolean;
}

function Main({ onAuthError }: { onAuthError: () => void }) {
  const [tab, setTab] = useState<Tab>(() => {
    const t = new URLSearchParams(location.search).get('tab');
    return TABS.some((x) => x.id === t) ? (t as Tab) : 'issue';
  });
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [mailEnabled, setMailEnabled] = useState(false);
  const [toastMsg, setToastMsg] = useState<{ text: string; error: boolean } | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const toast = useCallback((text: string, error = false) => {
    setToastMsg({ text, error });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToastMsg(null), 3500);
  }, []);

  const handleError = useCallback(
    (e: unknown) => {
      if (e instanceof AuthError) {
        onAuthError();
        return;
      }
      logError(e);
      toast(e instanceof Error ? e.message : String(e), true);
    },
    [onAuthError, toast],
  );

  const reload = useCallback(async () => {
    try {
      setTickets(await api.tickets());
    } catch (e) {
      handleError(e);
    }
  }, [handleError]);

  useEffect(() => {
    initLog({ url: getConfig().logUrl, app: APP_ID, getToken: getAccessToken });
    void reload();
    api.settings().then((s) => setMailEnabled(s.mailEnabled), handleError);
  }, [reload, handleError]);

  useEffect(() => logView(tab), [tab]);

  const upsert = useCallback((t: Ticket) => {
    setTickets((cur) => (cur ? [t, ...cur.filter((x) => x.id !== t.id)].sort((a, b) => b.issuedAt.localeCompare(a.issuedAt)) : cur));
  }, []);

  const shared: Shared = { tickets, reload, upsert, toast, handleError, go: setTab, mailEnabled };

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="topbar-row">
            <div className="brand">
              <img src="/icon.svg" alt="" width={28} height={28} />
              W-ticket
            </div>
            <div className="who">
              <a className="btn btn-small" href="/scan.html" target="_blank" rel="noopener">
                スキャナー
              </a>
              {!getConfig().mock && (
                <button className="btn btn-small btn-ghost" onClick={() => logout()}>
                  ログアウト
                </button>
              )}
            </div>
          </div>
          <nav className="tabs" aria-label="画面">
            {TABS.map((t) => (
              <button key={t.id} className={tab === t.id ? 'active' : ''} aria-current={tab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}>
                {t.label}
              </button>
            ))}
          </nav>
        </div>
      </header>
      <main className="main">
        {tab === 'issue' && <IssuePage {...shared} />}
        {tab === 'list' && <ListPage {...shared} />}
        {tab === 'settings' && <SettingsPage {...shared} onSaved={(s) => setMailEnabled(s.mailEnabled)} />}
      </main>
      {toastMsg && (
        <div className={`toast${toastMsg.error ? ' toast-error' : ''}`} role="status">
          {toastMsg.text}
        </div>
      )}
    </>
  );
}
