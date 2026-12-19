import { useCallback, useEffect, useRef, useState } from 'react';
import { formatDate } from '../../../api/src/logic';
import type { EventItem, SettingsView, Ticket } from '../../../api/src/types';
import { APP_ID, getConfig, loadConfig } from '../shared/config';
import { initLog, logError, logView } from '../shared/wakalabo-log';
import { getAccessToken, handleRedirect, isLoggedIn, login, logout } from '../shared/wsso-client';
import { api, AuthError } from './api';
import { BookingPage } from './BookingPage';
import { EventSettingsPage } from './EventSettingsPage';
import { EventsPage } from './EventsPage';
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
        <p className="muted small">イベントごとのチケットの発行と管理。管理者は W-SSO でログインしてください。</p>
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

/** イベントの中の画面 */
export type Tab = 'issue' | 'list' | 'booking' | 'settings';
const TABS: { id: Tab; label: string }[] = [
  { id: 'issue', label: '発行' },
  { id: 'list', label: '発行済み一覧' },
  { id: 'booking', label: '予約' },
  { id: 'settings', label: 'イベントの設定' },
];

/** 画面の場所。URL (?event=<id>&tab=issue / ?page=settings) と合わせる */
type Route = { page: 'events' } | { page: 'settings' } | { page: 'event'; id: string; tab: Tab };

function readRoute(): Route {
  const q = new URLSearchParams(location.search);
  const id = q.get('event');
  if (id) {
    const tab = q.get('tab');
    return { page: 'event', id, tab: TABS.some((t) => t.id === tab) ? (tab as Tab) : 'issue' };
  }
  return q.get('page') === 'settings' ? { page: 'settings' } : { page: 'events' };
}

function routeUrl(r: Route): string {
  if (r.page === 'event') return `/?event=${encodeURIComponent(r.id)}${r.tab === 'issue' ? '' : `&tab=${r.tab}`}`;
  return r.page === 'settings' ? '/?page=settings' : '/';
}

/** どの画面でも使うもの */
export interface Common {
  toast: (text: string, error?: boolean) => void;
  handleError: (e: unknown) => void;
  /** アプリ共通の設定 (メールの既定の送信元・メールが使えるか) */
  defaults: SettingsView | null;
}

/** イベントの中の画面で使うもの */
export interface Shared extends Common {
  event: EventItem;
  /** イベントを保存したあと、一覧の表示も変える */
  onEventSaved: (e: EventItem) => void;
  tickets: Ticket[] | null;
  reload: () => Promise<void>;
  /** 発行・メール送信のあと、一覧を待たずに 1 件だけ差し替える */
  upsert: (t: Ticket) => void;
  go: (tab: Tab) => void;
  mailEnabled: boolean;
}

function Main({ onAuthError }: { onAuthError: () => void }) {
  const [route, setRoute] = useState<Route>(readRoute);
  const [events, setEvents] = useState<EventItem[] | null>(null);
  const [defaults, setDefaults] = useState<SettingsView | null>(null);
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

  const reloadEvents = useCallback(async () => {
    try {
      setEvents(await api.events());
    } catch (e) {
      handleError(e);
    }
  }, [handleError]);

  useEffect(() => {
    initLog({ url: getConfig().logUrl, app: APP_ID, getToken: getAccessToken });
    void reloadEvents();
    api.settings().then(setDefaults, handleError);
  }, [reloadEvents, handleError]);

  useEffect(() => {
    const onPop = () => setRoute(readRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((r: Route) => {
    history.pushState(null, '', routeUrl(r));
    setRoute(r);
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => logView(route.page === 'event' ? `event-${route.tab}` : route.page), [route]);

  const upsertEvent = useCallback((e: EventItem) => {
    setEvents((cur) => (cur ? [e, ...cur.filter((x) => x.id !== e.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) : [e]));
  }, []);

  const common: Common = { toast, handleError, defaults };
  const current = route.page === 'event' ? events?.find((e) => e.id === route.id) : undefined;

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="topbar-row">
            <a
              className="brand"
              href="/"
              onClick={(e) => {
                e.preventDefault();
                navigate({ page: 'events' });
              }}
            >
              <img src="/icon.svg" alt="" width={28} height={28} />
              W-ticket
            </a>
            <div className="who">
              {route.page !== 'settings' && (
                <button className="btn btn-small btn-ghost" onClick={() => navigate({ page: 'settings' })}>
                  共通設定
                </button>
              )}
              {!getConfig().mock && (
                <button className="btn btn-small btn-ghost" onClick={() => logout()}>
                  ログアウト
                </button>
              )}
            </div>
          </div>
          {route.page === 'event' && current && (
            <>
              <div className="event-bar">
                <button className="link-button" onClick={() => navigate({ page: 'events' })}>
                  ← イベント一覧
                </button>
                <div className="event-bar-title">
                  <strong>{current.name}</strong>
                  {current.date && <span className="muted small"> {formatDate(current.date)}</span>}
                  {current.status === 'closed' && <span className="badge badge-closed">終了</span>}
                </div>
              </div>
              <nav className="tabs" aria-label="イベントの画面">
                {TABS.map((t) => (
                  <button
                    key={t.id}
                    className={route.tab === t.id ? 'active' : ''}
                    aria-current={route.tab === t.id ? 'page' : undefined}
                    onClick={() => navigate({ page: 'event', id: current.id, tab: t.id })}
                  >
                    {t.label}
                  </button>
                ))}
              </nav>
            </>
          )}
        </div>
      </header>
      <main className="main">
        {route.page === 'events' && (
          <EventsPage
            {...common}
            events={events}
            reload={reloadEvents}
            open={(id, tab = 'issue') => navigate({ page: 'event', id, tab })}
            onCreated={upsertEvent}
          />
        )}
        {route.page === 'settings' && (
          <SettingsPage {...common} onSaved={setDefaults} back={() => navigate({ page: 'events' })} />
        )}
        {route.page === 'event' &&
          (!events ? (
            <p className="muted">読み込み中…</p>
          ) : !current ? (
            <div className="card">
              <p>イベントが見つかりません。</p>
              <button className="btn" onClick={() => navigate({ page: 'events' })}>
                イベント一覧へ
              </button>
            </div>
          ) : (
            <EventConsole
              key={current.id}
              {...common}
              event={current}
              tab={route.tab}
              go={(tab) => navigate({ page: 'event', id: current.id, tab })}
              onEventSaved={upsertEvent}
            />
          ))}
      </main>
      {toastMsg && (
        <div className={`toast${toastMsg.error ? ' toast-error' : ''}`} role="status">
          {toastMsg.text}
        </div>
      )}
    </>
  );
}

/** 1 つのイベントの管理画面 (発行・一覧・設定) */
function EventConsole(
  p: Common & { event: EventItem; tab: Tab; go: (tab: Tab) => void; onEventSaved: (e: EventItem) => void },
) {
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const { event, handleError, onEventSaved } = p;

  const reload = useCallback(async () => {
    try {
      setTickets(await api.tickets(event.id));
    } catch (e) {
      handleError(e);
    }
  }, [event.id, handleError]);

  // イベント一覧の枚数も合わせる
  useEffect(() => {
    if (!tickets) return;
    const used = tickets.filter((t) => t.status === 'used').length;
    if (tickets.length !== event.ticketCount || used !== event.usedCount) {
      onEventSaved({ ...event, ticketCount: tickets.length, usedCount: used });
    }
  }, [tickets, event, onEventSaved]);

  useEffect(() => {
    void reload();
    // イベントを開いたとき・タブを変えたときに最新にする
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event.id, p.tab]);

  const upsert = useCallback((t: Ticket) => {
    setTickets((cur) => [t, ...(cur ?? []).filter((x) => x.id !== t.id)].sort((a, b) => b.issuedAt.localeCompare(a.issuedAt)));
  }, []);

  const shared: Shared = { ...p, tickets, reload, upsert, mailEnabled: p.defaults?.mailEnabled ?? false };
  if (p.tab === 'list') return <ListPage {...shared} />;
  if (p.tab === 'booking') return <BookingPage {...shared} />;
  if (p.tab === 'settings') return <EventSettingsPage {...shared} />;
  return <IssuePage {...shared} />;
}
