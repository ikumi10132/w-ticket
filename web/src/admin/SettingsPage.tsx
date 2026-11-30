import { useEffect, useState, type FormEvent } from 'react';
import { formatJst } from '../../../api/src/logic';
import { STAFF_PIN_MAX, STAFF_PIN_MIN, type MailSettings, type SettingsView } from '../../../api/src/types';
import type { Shared } from './App';
import { api } from './api';
import { copyText } from './util';

export function SettingsPage(p: Shared & { onSaved: (s: SettingsView) => void }) {
  const [view, setView] = useState<SettingsView | null>(null);

  useEffect(() => {
    api.settings().then(setView, p.handleError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!view) return <p className="muted">読み込み中…</p>;
  const saved = (s: SettingsView) => {
    setView(s);
    p.onSaved(s);
  };
  return (
    <>
      <StaffPin view={view} {...p} onSaved={saved} />
      <Mail view={view} {...p} onSaved={saved} />
    </>
  );
}

type Props = Shared & { view: SettingsView; onSaved: (s: SettingsView) => void };

function StaffPin({ view, onSaved, ...p }: Props) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const scanUrl = `${location.origin}/scan.html`;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      onSaved(await api.saveSettings({ staffPin: pin }));
      setPin('');
      p.toast('スタッフ用 PIN を変えました。スタッフに新しい PIN を伝えてください');
    } catch (err) {
      p.handleError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h1 className="card-title">入場ゲート (スキャナー)</h1>
      <p className="small">
        スタッフは W-SSO を使わず、ここで決めた <strong>PIN</strong> でスキャナーに入ります。スタッフのスマホ・タブレットで次の URL
        を開き、PIN を入力してもらってください。
      </p>
      <div className="url-box">
        <code>{scanUrl}</code>
        <button type="button" className="btn btn-small" onClick={() => copyText(scanUrl).then(() => p.toast('URL をコピーしました'))}>
          コピー
        </button>
      </div>
      {view.staffPinSet ? (
        <p className="small muted">PIN は設定済みです (最後に変えた日時: {formatJst(view.staffPinUpdatedAt)})。PIN そのものは保存していないので、ここには表示されません。</p>
      ) : (
        <div className="notice notice-warn">まだ PIN がありません。PIN を決めるまでスキャナーは使えません。</div>
      )}
      <label className="field">
        <span>
          {view.staffPinSet ? '新しい PIN' : 'PIN'}{' '}
          <span className="hint">
            ({STAFF_PIN_MIN}〜{STAFF_PIN_MAX} 文字。変えると、スタッフの端末は次のスキャンで入力し直しになります)
          </span>
        </span>
        <input
          className="input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          minLength={STAFF_PIN_MIN}
          maxLength={STAFF_PIN_MAX}
          required
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\s/g, ''))}
        />
      </label>
      <div className="btn-row">
        <button className="btn btn-primary" disabled={busy || pin.length < STAFF_PIN_MIN}>
          {view.staffPinSet ? 'PIN を変える' : 'PIN を決める'}
        </button>
      </div>
    </form>
  );
}

function Mail({ view, onSaved, ...p }: Props) {
  const [mail, setMail] = useState<MailSettings>(view.mail);
  const [busy, setBusy] = useState(false);
  const domain = view.mailDomain;
  const local = mail.fromAddress.endsWith(`@${domain}`) ? mail.fromAddress.slice(0, -(domain.length + 1)) : mail.fromAddress;
  const set = (patch: Partial<MailSettings>) => setMail((m) => ({ ...m, ...patch }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const s = await api.saveSettings({ mail });
      setMail(s.mail);
      onSaved(s);
      p.toast('メールの設定を保存しました');
    } catch (err) {
      p.handleError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h1 className="card-title">メール</h1>
      {!view.mailEnabled && (
        <div className="notice notice-warn">
          メールの送信はまだ有効になっていません (README の「メールを送れるようにする」)。それまでは発行画面の「自分のメールアプリで送る」を使ってください。
          設定は先に保存しておけます。
        </div>
      )}
      <div className="field-row">
        <label className="field">
          送信元の名前
          <input className="input" maxLength={60} value={mail.fromName} onChange={(e) => set({ fromName: e.target.value })} placeholder="例: wakalabo 受付" />
        </label>
        <label className="field">
          送信元のアドレス
          <div className="input-group">
            <input
              className="input"
              required
              maxLength={64}
              value={local}
              onChange={(e) => set({ fromAddress: `${e.target.value.replace(/[@\s]/g, '')}@${domain}` })}
              placeholder="ticket"
              aria-describedby="from-domain"
            />
            <span className="input-suffix" id="from-domain">
              @{domain}
            </span>
          </div>
        </label>
      </div>
      <label className="field">
        <span>
          返信先 <span className="hint">(任意。空なら送信元のアドレスに返信されます。@{domain} 以外でもかまいません)</span>
        </span>
        <input className="input" type="email" maxLength={254} value={mail.replyTo} onChange={(e) => set({ replyTo: e.target.value })} placeholder="例: info@wakalabo.net" />
      </label>
      <label className="field">
        <span>
          本文の最後に付ける文 <span className="hint">(任意。会場や問い合わせ先の案内など)</span>
        </span>
        <textarea className="input" maxLength={1000} value={mail.footer} onChange={(e) => set({ footer: e.target.value })} />
      </label>
      <div className="btn-row">
        <button className="btn btn-primary" disabled={busy}>
          保存
        </button>
      </div>
    </form>
  );
}
