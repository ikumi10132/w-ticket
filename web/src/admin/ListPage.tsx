import { useMemo, useState } from 'react';
import { formatJst } from '../../../api/src/logic';
import { ticketUrl } from '../shared/config';
import type { Shared } from './App';
import { copyText } from './util';

export function ListPage(p: Shared) {
  const [event, setEvent] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'' | 'unused' | 'used'>('');

  const events = useMemo(() => [...new Set((p.tickets ?? []).map((t) => t.eventName))].sort(), [p.tickets]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (p.tickets ?? []).filter(
      (t) =>
        (!event || t.eventName === event) &&
        (!status || t.status === status) &&
        (!q || `${t.holderName} ${t.email} ${t.notes}`.toLowerCase().includes(q)),
    );
  }, [p.tickets, event, query, status]);
  const used = rows.filter((t) => t.status === 'used').length;

  return (
    <section className="card">
      <div className="card-head">
        <h1 className="card-title">発行済み一覧</h1>
        <button className="btn btn-small" onClick={() => p.reload().then(() => p.toast('最新にしました'))}>
          更新
        </button>
      </div>

      <div className="filters">
        <select className="input" value={event} onChange={(e) => setEvent(e.target.value)} aria-label="イベント">
          <option value="">すべてのイベント</option>
          {events.map((e) => (
            <option key={e} value={e}>
              {e}
            </option>
          ))}
        </select>
        <select className="input" value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label="状態">
          <option value="">すべての状態</option>
          <option value="unused">未使用</option>
          <option value="used">使用済み</option>
        </select>
        <input className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="氏名・メール・メモで探す" />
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
        <p className="muted">{p.tickets.length ? '条件に合うチケットはありません' : 'まだチケットを発行していません'}</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>イベント</th>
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
                    {t.eventName}
                    {t.notes && <div className="sub">{t.notes}</div>}
                  </td>
                  <td>
                    {t.holderName}
                    {t.email && (
                      <div className="sub">
                        {t.email}
                        {t.emailedAt && ' (送信済み)'}
                      </div>
                    )}
                  </td>
                  <td>
                    <span className={`badge badge-${t.status}`}>{t.status === 'used' ? '使用済み' : '未使用'}</span>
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
