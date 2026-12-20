import { useMemo, useState } from 'react';
import { formatJst, formatSlot, matchesTicketId, shortTicketId } from '../../../api/src/logic';
import { ticketUrl } from '../shared/config';
import type { Ticket } from '../../../api/src/types';
import type { Shared } from './App';
import { api } from './api';
import { copyText } from './util';

export function ListPage(p: Shared) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'' | 'unused' | 'used'>('');

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (p.tickets ?? []).filter(
      (t) =>
        (!status || t.status === status) &&
        (!q || `${t.holderName} ${t.email} ${t.notes}`.toLowerCase().includes(q) || matchesTicketId(t.id, q)),
    );
  }, [p.tickets, query, status]);
  const used = rows.filter((t) => t.status === 'used').length;
  const [busyId, setBusyId] = useState('');

  /** 入場の状態を手で直す (QR が読めなかった・間違えて読んだ) */
  async function toggle(t: Ticket) {
    const toUsed = t.status === 'unused';
    if (!confirm(toUsed ? `${t.holderName} 様を入場済みにしますか？` : `${t.holderName} 様の入場を取り消して、未使用に戻しますか？`)) return;
    setBusyId(t.id);
    try {
      p.upsert(await api.setStatus(t.id, toUsed ? 'used' : 'unused'));
      p.toast(toUsed ? '入場済みにしました' : '未使用に戻しました');
    } catch (e) {
      p.handleError(e);
      await p.reload();
    } finally {
      setBusyId('');
    }
  }

  return (
    <section className="card">
      <div className="card-head">
        <h1 className="card-title">発行済み一覧</h1>
        <button className="btn btn-small" onClick={() => p.reload().then(() => p.toast('最新にしました'))}>
          更新
        </button>
      </div>

      <div className="filters">
        <select className="input" value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label="状態">
          <option value="">すべての状態</option>
          <option value="unused">未使用</option>
          <option value="used">使用済み</option>
        </select>
        <input className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="氏名・メール・メモ・チケット ID で探す" />
      </div>

      {p.tickets && (
        <div className="stats" aria-live="polite">
          <span>
            発行 <strong>{rows.length}</strong> 枚
          </span>
          <span>
            入場済み <strong>{used}</strong> 枚
          </span>
          <span>
            未入場 <strong>{rows.length - used}</strong> 枚
          </span>
        </div>
      )}

      {!p.tickets ? (
        <p className="muted">読み込み中…</p>
      ) : !rows.length ? (
        <p className="muted">
          {p.tickets.length ? '条件に合うチケットはありません' : 'このイベントのチケットはまだ発行していません。'}
          {!p.tickets.length && (
            <button className="link-button" onClick={() => p.go('issue')}>
              発行する
            </button>
          )}
        </p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>氏名</th>
                <th>状態</th>
                <th>発行</th>
                <th>入場</th>
                <th>URL</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id}>
                  <td>
                    {t.holderName}
                    <div className="sub">ID {shortTicketId(t.id)}</div>
                    {t.slotDate && (
                      <div className="sub">
                        {formatSlot(t.slotDate, t.slotTime ?? '')}
                        {t.quantity && t.quantity > 1 && ` ・ ${t.seq}/${t.quantity} 枚目`}
                      </div>
                    )}
                    {t.notes && <div className="sub">{t.notes}</div>}
                    {t.email && (
                      <div className="sub">
                        {t.email}
                        {t.emailedAt && ' (送信済み)'}
                      </div>
                    )}
                  </td>
                  <td>
                    <span className={`badge badge-${t.status}`}>{t.status === 'used' ? '使用済み' : '未使用'}</span>
                    <div>
                      <button className="link-button small" disabled={busyId === t.id} onClick={() => void toggle(t)}>
                        {t.status === 'used' ? '取り消す' : '入場にする'}
                      </button>
                    </div>
                  </td>
                  <td className="nowrap">
                    {formatJst(t.issuedAt)}
                    <div className="sub">{t.issuedBy}</div>
                  </td>
                  <td className="nowrap">
                    {t.usedAt ? formatJst(t.usedAt) : '—'}
                    {t.usedBy && <div className="sub">{t.usedBy}</div>}
                  </td>
                  <td className="nowrap">
                    <a className="link-button" href={ticketUrl(t.id)} target="_blank" rel="noopener">
                      開く
                    </a>
                    <button className="link-button" onClick={() => copyText(ticketUrl(t.id)).then(() => p.toast('URL をコピーしました'))}>
                      コピー
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
