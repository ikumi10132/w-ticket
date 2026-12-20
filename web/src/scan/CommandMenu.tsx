// 裏メニューのコマンド一覧。スキャン画面の下の左右のすみを同時に長押しすると開く (画面にボタンは出さない)。
// 上に今の入場の数を出し、下にできること (状況の一覧・チケットを探す・直前の入場の取り消し・手入力・音・PIN) を並べる
import { useEffect, useState } from 'react';
import type { StaffSession, StaffTickets } from '../../../api/src/types';
import { request } from '../shared/http';

export interface LastEntry {
  ticketId: string;
  holderName: string;
  at: number;
}

interface Props {
  event: StaffSession | null;
  pin: string;
  last: LastEntry | null;
  soundOn: boolean;
  onStatus: () => void;
  onSearch: () => void;
  onUndoLast: () => void;
  onManual: () => void;
  onToggleSound: () => void;
  onChangePin: () => void;
  onClose: () => void;
  onPinRejected: (e: unknown) => void;
}

const ago = (at: number) => {
  const min = Math.floor((Date.now() - at) / 60000);
  return min < 1 ? 'たった今' : min < 60 ? `${min} 分前` : `${Math.floor(min / 60)} 時間前`;
};

export function CommandMenu(p: Props) {
  const [stats, setStats] = useState<StaffTickets | null>(null);

  useEffect(() => {
    request<StaffTickets>('/staff/tickets', { method: 'POST', body: {}, headers: { 'X-Staff-Pin': p.pin } }).then(setStats, (e: unknown) => {
      const s = (e as { status?: number }).status;
      if (s === 401 || s === 403) p.onPinRejected(e);
    });
    // 開いたときに 1 回だけ読む (細かい一覧は「入場の状況」で)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const items: { icon: string; label: string; sub?: string; onClick: () => void; disabled?: boolean; danger?: boolean }[] = [
    { icon: '📊', label: '入場の状況と一覧', sub: '入場・未入場の人数、だれが入ったか。状態の変更もここから', onClick: p.onStatus },
    { icon: '🔍', label: 'チケットを探す', sub: 'お名前かチケット ID (チケット画面の ID) で探して、入場にする・取り消す', onClick: p.onSearch },
    {
      icon: '↩️',
      label: '直前の入場を取り消す',
      sub: p.last ? `${p.last.holderName} 様 (${ago(p.last.at)})` : 'この端末で入場にしたチケットはまだありません',
      onClick: p.onUndoLast,
      disabled: !p.last,
      danger: true,
    },
    { icon: '⌨️', label: 'チケット ID を手で入れて入場', sub: 'QR が読めないとき', onClick: p.onManual },
    { icon: p.soundOn ? '🔊' : '🔇', label: `読み取りの音: ${p.soundOn ? 'オン' : 'オフ'}`, sub: '押すと切り替わります', onClick: p.onToggleSound },
    { icon: '🔒', label: 'PIN を変える・別のイベントにする', sub: 'この端末に保存した PIN を消します', onClick: p.onChangePin },
  ];

  return (
    <div className="panel" role="dialog" aria-label="スタッフ用メニュー">
      <div className="panel-head">
        <div className="panel-title">
          スタッフ用メニュー
          {p.event && <div className="event-name">{p.event.eventName}</div>}
        </div>
        <button className="icon-btn" onClick={p.onClose} aria-label="閉じる" title="閉じる (スキャンに戻る)">
          ✕
        </button>
      </div>

      <div className="panel-stats">
        <div className="stat">
          <div className="stat-n">{stats ? stats.used : '–'}</div>
          <div className="stat-k">入場</div>
        </div>
        <div className="stat">
          <div className="stat-n">{stats ? stats.total - stats.used : '–'}</div>
          <div className="stat-k">未入場</div>
        </div>
        <div className="stat">
          <div className="stat-n">{stats ? stats.total : '–'}</div>
          <div className="stat-k">発行</div>
        </div>
      </div>

      <ul className="cmd-list">
        {items.map((it) => (
          <li key={it.label}>
            <button className={`cmd${it.danger ? ' danger' : ''}`} disabled={it.disabled} onClick={it.onClick}>
              <span className="cmd-icon" aria-hidden="true">{it.icon}</span>
              <span className="cmd-text">
                <span className="cmd-label">{it.label}</span>
                {it.sub && <span className="cmd-sub">{it.sub}</span>}
              </span>
              <span className="cmd-go" aria-hidden="true">›</span>
            </button>
          </li>
        ))}
      </ul>
      <button className="cmd-back" onClick={p.onClose}>スキャンに戻る</button>
    </div>
  );
}
