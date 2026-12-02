import { useEffect, useState, type FormEvent } from 'react';
import type { MailSettings, SettingsView } from '../../../api/src/types';
import type { Common } from './App';
import { api } from './api';

/** 共通設定: メールの既定の送信元 (イベントの設定で空にした項目はこれを使う) */
export function SettingsPage(p: Common & { onSaved: (s: SettingsView) => void; back: () => void }) {
  const [view, setView] = useState<SettingsView | null>(p.defaults);

  useEffect(() => {
    api.settings().then(setView, p.handleError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!view) return <p className="muted">読み込み中…</p>;
  return (
    <>
      <p>
        <button className="link-button" onClick={p.back}>
          ← イベント一覧
        </button>
      </p>
      <DefaultMail
        key={view.mail.fromAddress}
        view={view}
        {...p}
        onSaved={(s) => {
          setView(s);
          p.onSaved(s);
        }}
      />
    </>
  );
}

function DefaultMail({ view, onSaved, ...p }: Common & { view: SettingsView; onSaved: (s: SettingsView) => void }) {
  const [mail, setMail] = useState<MailSettings>(view.mail);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const s = await api.saveSettings({ mail });
      setMail(s.mail);
      onSaved(s);
      p.toast('共通のメールの設定を保存しました');
    } catch (err) {
      p.handleError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h1 className="card-title">共通設定: メールの送信元</h1>
      <p className="small muted">すべてのイベントの既定です。イベントごとに変えたい項目は、そのイベントの「イベントの設定」で入れてください。</p>
      <MailNotice view={view} />
      <MailFields mail={mail} onChange={setMail} domain={view.mailDomain} />
      <div className="btn-row">
        <button className="btn btn-primary" disabled={busy}>
          保存
        </button>
      </div>
    </form>
  );
}

export function MailNotice({ view }: { view: SettingsView }) {
  if (view.mailEnabled) return null;
  return (
    <div className="notice notice-warn">
      メールの送信はまだ有効になっていません (README の「メールを送れるようにする」)。それまでは発行画面の「自分のメールアプリで送る」を使ってください。設定は先に保存しておけます。
    </div>
  );
}

/**
 * メールの入力欄。defaults を渡すと「イベントで上書きする」形になる
 * (空のままにした項目は共通設定を使う。共通設定の値を薄く出す)
 */
export function MailFields({
  mail,
  onChange,
  domain,
  defaults,
}: {
  mail: MailSettings;
  onChange: (m: MailSettings) => void;
  domain: string;
  defaults?: MailSettings;
}) {
  const set = (patch: Partial<MailSettings>) => onChange({ ...mail, ...patch });
  const suffix = `@${domain}`;
  const local = mail.fromAddress.endsWith(suffix) ? mail.fromAddress.slice(0, -suffix.length) : mail.fromAddress;
  const defLocal = defaults?.fromAddress.endsWith(suffix) ? defaults.fromAddress.slice(0, -suffix.length) : 'ticket';
  const optional = !!defaults;
  const useDefault = optional ? ' 空なら共通設定' : '';

  return (
    <>
      <div className="field-row">
        <label className="field">
          <span>
            送信元の名前{optional && <span className="hint"> ({useDefault.trim()})</span>}
          </span>
          <input
            className="input"
            maxLength={60}
            value={mail.fromName}
            onChange={(e) => set({ fromName: e.target.value })}
            placeholder={defaults?.fromName || '例: wakalabo 受付'}
          />
        </label>
        <label className="field">
          <span>
            送信元のアドレス{optional && <span className="hint"> ({useDefault.trim()})</span>}
          </span>
          <div className="input-group">
            <input
              className="input"
              required={!optional}
              maxLength={64}
              value={local}
              onChange={(e) => {
                const v = e.target.value.replace(/[@\s]/g, '');
                set({ fromAddress: v ? `${v}${suffix}` : '' });
              }}
              placeholder={defLocal}
              aria-describedby="from-domain"
            />
            <span className="input-suffix" id="from-domain">
              {suffix}
            </span>
          </div>
        </label>
      </div>
      <label className="field">
        <span>
          返信先{' '}
          <span className="hint">
            (任意。{optional ? '空なら共通設定。' : ''}空なら送信元のアドレスに返信されます。{suffix} 以外でもかまいません)
          </span>
        </span>
        <input
          className="input"
          type="email"
          maxLength={254}
          value={mail.replyTo}
          onChange={(e) => set({ replyTo: e.target.value })}
          placeholder={defaults?.replyTo || '例: info@wakalabo.net'}
        />
      </label>
      <label className="field">
        <span>
          本文の最後に付ける文 <span className="hint">(任意。{optional ? '空なら共通設定。' : ''}会場や問い合わせ先の案内など)</span>
        </span>
        <textarea className="input" maxLength={1000} value={mail.footer} onChange={(e) => set({ footer: e.target.value })} placeholder={defaults?.footer} />
      </label>
    </>
  );
}
