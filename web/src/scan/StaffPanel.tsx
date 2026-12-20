// 裏メニュー: 入場の状況 (今何人・発行の枚数)、だれが入ったか、着券の取り消し・手で入場にする。
// スタッフ用メニュー (CommandMenu。スキャン画面の下の左右のすみを同時に長押し) の「入場の状況」「チケットを探す」から開く。
// 見られるのは PIN のイベントのチケットの氏名と状態だけ (メールアドレス・メモは API が返さない)
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatJst, formatSlot, matchesTicketId, shortTicketId } from '../../../api/src/logic';
import type { CheckinResult, StaffSession, StaffTicket, StaffTickets } from '../../../api/src/types';
import { HttpError, request } from '../shared/http';

const REFRESH_MS = 10_000;

interface Props {
  event: StaffSession | null;
  pin: string;
  operator: string;
  /** 「チケットを探す」から開いたとき: 検索の欄に入力できる状態で開く */
  searchFirst?: boolean;
  /** メニューに戻る */
  onBack: () => void;
  onClose: () => void;
  /** PIN が使えなくなった (変わった・イベントが終了した) */
  onPinRejected: (e: unknown) => void;
}

export function StaffPanel({ event, pin, operator, searchFirst, onBack, onClose, onPinRejected }: Props) {
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (searchFirst) searchRef.current?.focus();
  }, [searchFirst]);
  const [data, setData] = useState<StaffTickets | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'unused' | 'used'>('all');
  const [slot, setSlot] = useState('');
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

  const slotKey = (t: StaffTicket) => (t.slotDate ? `${t.slotDate} ${t.slotTime ?? ''}` : '');
  // 予約の回 (日時の順)。回があるときだけ絞り込みを出す
  const slots = useMemo(() => [...new Set((data?.tickets ?? []).map(slotKey).filter(Boolean))].sort(), [data]);
  const inSlot = useMemo(() => (data?.tickets ?? []).filter((t) => !slot || slotKey(t) === slot), [data, slot]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = inSlot.filter((t) => (filter === 'all' || t.status === filter) && (!q || t.holderName.toLowerCase().includes(q) || matchesTicketId(t.id, q)));
    // 入場済みは新しく入った順、未入場は名前の順
    return list.sort((a, b) =>
      a.status !== b.status ? (a.status === 'used' ? -1 : 1) : a.status === 'used' ? (b.usedAt ?? '').localeCompare(a.usedAt ?? '') : a.holderName.localeCompare(b.holderName, 'ja'),
    );
  }, [inSlot, query, filter]);

  const total = slot ? inSlot.length : (data?.total ?? 0);
  const used = slot ? inSlot.filter((t) => t.status === 'used').length : (data?.used ?? 0);
  const pct = total ? Math.round((used / total) * 100) : 0;

  return (
    <div className="panel" role="dialog" aria-label="入場の状況">
      <div className="panel-head">
        <button className="icon-btn" onClick={onBack} aria-label="メニューに戻る" title="メニューに戻る">
          ‹
        </button>
        <div className="panel-title">
          {searchFirst ? 'チケットを探す' : '入場の状況'}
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
        {slots.length > 0 && (
          <select className="panel-search" value={slot} onChange={(e) => setSlot(e.target.value)} aria-label="回で絞り込む">
            <option value="">すべての回</option>
            {slots.map((k) => (
              <option key={k} value={k}>
                {formatSlot(k.slice(0, 10), k.slice(11))}
              </option>
            ))}
          </select>
        )}
        <input ref={searchRef} className="panel-search" type="search" placeholder="名前・チケット ID で探す" value={query} onChange={(e) => setQuery(e.target.value)} />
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
                {t.source === 'booking' && <span className="tag">予約{t.quantity && t.quantity > 1 ? ` ${t.seq}/${t.quantity}` : ''}</span>}
              </div>
              <div className="row-sub">
                <span className="row-id">{shortTicketId(t.id)}</span> ・ {t.slotDate && !slot && `${formatSlot(t.slotDate, t.slotTime ?? '')} ・ `}
                {t.status === 'used' ? `${formatJst(t.usedAt)}${t.usedBy ? ` ・ ${t.usedBy}` : ''}` : '未入場'}
              </div>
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
