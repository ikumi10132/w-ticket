// 裏メニュー: 入場の状況 (今何人・発行の枚数)、だれが入ったか、着券の取り消し・手で入場にする。
// スキャン画面の左右のはしを同時に長押しすると開く (画面にボタンは出さない)。
// 見られるのは PIN のイベントのチケットの氏名と状態だけ (メールアドレス・メモは API が返さない)
import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatJst } from '../../../api/src/logic';
import type { CheckinResult, StaffSession, StaffTicket, StaffTickets } from '../../../api/src/types';
import { HttpError, request } from '../shared/http';

const REFRESH_MS = 10_000;

interface Props {
  event: StaffSession | null;
  pin: string;
  operator: string;
  onClose: () => void;
  /** PIN が使えなくなった (変わった・イベントが終了した) */
  onPinRejected: (e: unknown) => void;
}

export function StaffPanel({ event, pin, operator, onClose, onPinRejected }: Props) {
  const [data, setData] = useState<StaffTickets | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'unused' | 'used'>('all');
  const [busyId, setBusyId] = useState('');

  const headers = useMemo(() => ({ 'X-Staff-Pin': pin }), [pin]);
  const fail = useCallback(
    (e: unknown) => {
      if (e instanceof HttpError && (e.status === 401 || e.status === 403)) return onPinRejected(e);
      setError(e instanceof Error ? e.message : String(e));
    },
    [onPinRejected],
  );

  const load = useCallback(async () => {
    try {
      setData(await request<StaffTickets>('/staff/tickets', { method: 'POST', body: {}, headers }));
      setError('');
    } catch (e) {
      fail(e);
    }
  }, [headers, fail]);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), REFRESH_MS);
    return () => window.clearInterval(t);
  }, [load]);

  async function undo(t: StaffTicket) {
    if (!confirm(`${t.holderName} 様の入場を取り消しますか？\n(未入場に戻り、もう一度 QR で入場できます)`)) return;
    setBusyId(t.id);
    try {
      await request('/staff/undo', { method: 'POST', body: { ticket: t.id }, headers });
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setBusyId('');
    }
  }

  async function admit(t: StaffTicket) {
    if (!confirm(`${t.holderName} 様を入場にしますか？ (QR が読めないときなど)`)) return;
    setBusyId(t.id);
    try {
      const r = await request<CheckinResult>('/staff/checkin', { method: 'POST', body: { ticket: t.id, operator: operator.trim() }, headers });
      if (r.result !== 'ok') setError(r.result === 'already_used' ? 'すでに入場済みでした' : '入場にできませんでした');
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setBusyId('');
    }
  }

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (data?.tickets ?? []).filter((t) => (filter === 'all' || t.status === filter) && (!q || t.holderName.toLowerCase().includes(q)));
    // 入場済みは新しく入った順、未入場は名前の順
    return list.sort((a, b) =>
      a.status !== b.status ? (a.status === 'used' ? -1 : 1) : a.status === 'used' ? (b.usedAt ?? '').localeCompare(a.usedAt ?? '') : a.holderName.localeCompare(b.holderName, 'ja'),
    );
  }, [data, query, filter]);

  const total = data?.total ?? 0;
  const used = data?.used ?? 0;
  const pct = total ? Math.round((used / total) * 100) : 0;

  return (
    <div className="panel" role="dialog" aria-label="入場の状況">
      <div className="panel-head">
        <div className="panel-title">
          入場の状況
          {event && <div className="event-name">{event.eventName}</div>}
        </div>
        <button className="icon-btn" onClick={() => void load()} aria-label="更新" title="更新">
          ↻
        </button>
        <button className="icon-btn" onClick={onClose} aria-label="閉じる" title="閉じる (スキャンに戻る)">
          ✕
        </button>
      </div>

      <div className="panel-stats">
        <div className="stat">
          <div className="stat-n">{used}</div>
          <div className="stat-k">入場</div>
        </div>
        <div className="stat">
          <div className="stat-n">{total - used}</div>
          <div className="stat-k">未入場</div>
        </div>
        <div className="stat">
          <div className="stat-n">{total}</div>
          <div className="stat-k">発行</div>
        </div>
      </div>
      <div className="bar" aria-label={`入場 ${pct}%`}>
        <span style={{ width: `${pct}%` }} />
      </div>

      <div className="panel-filters">
        <input className="panel-search" type="search" placeholder="名前で探す" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="seg">
          {(['all', 'unused', 'used'] as const).map((f) => (
            <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
              {f === 'all' ? 'すべて' : f === 'unused' ? '未入場' : '入場済み'}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <div className="panel-error" role="alert">
          {error}
        </div>
      )}

      <ul className="panel-list">
        {!data && !error && <li className="panel-empty">読み込み中…</li>}
        {data && !rows.length && <li className="panel-empty">該当するチケットはありません</li>}
        {rows.map((t) => (
          <li key={t.id} className="panel-row">
            <div className="grow">
              <div className="row-name">
                {t.holderName}
                {t.source === 'apply' && <span className="tag">申込</span>}
              </div>
              <div className="row-sub">{t.status === 'used' ? `${formatJst(t.usedAt)}${t.usedBy ? ` ・ ${t.usedBy}` : ''}` : '未入場'}</div>
            </div>
            {t.status === 'used' ? (
              <button className="row-btn danger" disabled={busyId === t.id} onClick={() => void undo(t)}>
                取り消し
              </button>
            ) : (
              <button className="row-btn" disabled={busyId === t.id} onClick={() => void admit(t)}>
                入場にする
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
