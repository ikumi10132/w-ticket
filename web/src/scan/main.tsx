// 入場ゲートのスキャナー。スタッフは W-SSO を使わず、管理者がイベントごとに決めた PIN で入る。
// PIN でイベントが決まり、そのイベントのチケットだけを着券する。
// PIN はこの端末 (localStorage) に覚えておき、着券のたびに X-Staff-Pin で送る。
import { StrictMode, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import jsQR from 'jsqr';
import { formatDate, formatJst } from '../../../api/src/logic';
import type { CheckinResult, StaffSession } from '../../../api/src/types';
import { loadConfig } from '../shared/config';
import { HttpError, request } from '../shared/http';
import { CommandMenu, type LastEntry } from './CommandMenu';
import { StaffPanel } from './StaffPanel';
import './scan.css';

const KEY_PIN = 'wt.staff.pin';
const KEY_OP = 'wt.staff.operator';
const KEY_EVENT = 'wt.staff.event';
const KEY_SOUND = 'wt.staff.sound';
/** 結果を出しておく時間 */
const RESULT_MS = 2500;
/** 使用済み・無効のときは長めに出す */
const RESULT_BAD_MS = 4000;
/**
 * 同じ QR が映り続けている間は読み直さない (結果を閉じた直後に、まだ映っている QR を「使用済み」にしないため)。
 * いったん画面から外れてこの時間がたてば、同じ QR でももう一度照合する (2 回目は「使用済み」のエラーになる)
 */
const GONE_MS = 1200;
/** 読み取りに使う画像の幅 (大きすぎると古い端末で遅くなる) */
const SCAN_WIDTH = 640;
/** スタッフ用メニュー: 画面の下の左右のすみ (この大きさの中) を、両方同時にこの時間押し続けると開く */
const CORNER_PX = 96;
const HOLD_MS = 800;

/** 下の左右のすみを同時に長押ししたら onOpen (画面にボタンは出さない) */
function useCornerHold(enabled: boolean, onOpen: () => void) {
  const open = useRef(onOpen);
  open.current = onOpen;
  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    const check = (e: TouchEvent) => {
      const bottom = Array.from(e.touches).filter((t) => t.clientY >= window.innerHeight - CORNER_PX);
      const both = bottom.some((t) => t.clientX <= CORNER_PX) && bottom.some((t) => t.clientX >= window.innerWidth - CORNER_PX);
      if (both && timer === undefined) {
        timer = window.setTimeout(() => {
          timer = undefined;
          navigator.vibrate?.(30);
          open.current();
        }, HOLD_MS);
      } else if (!both && timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };
    const opts = { passive: true } as const;
    for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) window.addEventListener(t, check, opts);
    return () => {
      window.clearTimeout(timer);
      for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) window.removeEventListener(t, check);
    };
  }, [enabled]);
}

type Shown = CheckinResult | { result: 'error'; message: string };

const savedPin = () => localStorage.getItem(KEY_PIN) ?? '';

function savedEvent(): StaffSession | null {
  try {
    return JSON.parse(localStorage.getItem(KEY_EVENT) ?? 'null') as StaffSession | null;
  } catch {
    return null;
  }
}

function forget() {
  localStorage.removeItem(KEY_PIN);
  localStorage.removeItem(KEY_EVENT);
}

/** PIN が違う (変わった)・イベントが終了した */
const isPinRejected = (e: unknown) => e instanceof HttpError && (e.status === 401 || e.status === 403 || e.status === 503);

function Scanner() {
  const [ready, setReady] = useState(false);
  const [pinOpen, setPinOpen] = useState(() => !savedPin());
  const [pinError, setPinError] = useState('');
  const [manualOpen, setManualOpen] = useState(false);
  const [operator, setOperator] = useState(() => localStorage.getItem(KEY_OP) ?? '');
  const [status, setStatus] = useState('');
  const [shown, setShown] = useState<Shown | null>(null);
  const [event, setEvent] = useState<StaffSession | null>(savedEvent);
  /** menu = コマンドの一覧、status = 入場の状況と一覧、search = チケットを探す */
  const [overlay, setOverlay] = useState<'menu' | 'status' | 'search' | null>(null);
  const panelOpen = overlay !== null;
  const setPanelOpen = (open: boolean) => setOverlay(open ? 'menu' : null);
  const panelRef = useRef(false);
  panelRef.current = panelOpen;
  const [lastEntry, setLastEntry] = useState<LastEntry | null>(null);
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem(KEY_SOUND) !== 'off');
  soundRef.on = soundOn;

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const busy = useRef(false);
  const last = useRef({ code: '', at: 0 });
  const operatorRef = useRef(operator);
  operatorRef.current = operator;
  const cameraStarted = useRef(false);

  const rejectPin = useCallback((e: unknown) => {
    forget();
    setEvent(null);
    setOverlay(null);
    busy.current = false;
    setPinError(e instanceof HttpError && e.status === 401 ? 'PIN が変わりました。新しい PIN を入力してください' : (e as Error).message);
    setPinOpen(true);
  }, []);

  useEffect(() => {
    loadConfig().then(
      async () => {
        // 保存した PIN がまだ使えるか、どのイベントかを確かめる (名前が変わっていれば表示も変える)
        const pin = savedPin();
        if (pin) {
          try {
            const s = await request<StaffSession>('/staff/session', { method: 'POST', body: {}, headers: { 'X-Staff-Pin': pin } });
            localStorage.setItem(KEY_EVENT, JSON.stringify(s));
            setEvent(s);
          } catch (e) {
            if (isPinRejected(e)) rejectPin(e);
          }
        }
        setReady(true);
      },
      (e: Error) => setStatus(e.message),
    );
  }, [rejectPin]);

  const showResult = useCallback((r: Shown) => {
    setStatus('');
    setShown(r);
    const ok = r.result === 'ok';
    navigator.vibrate?.(ok ? [80] : [200, 100, 200]);
    beep(ok);
    window.setTimeout(() => {
      setShown(null);
      busy.current = false;
      last.current.at = Date.now();
    }, ok ? RESULT_MS : RESULT_BAD_MS);
  }, []);

  const checkin = useCallback(
    async (text: string) => {
      busy.current = true;
      setStatus('照合しています…');
      try {
        const r = await request<CheckinResult>('/staff/checkin', {
          method: 'POST',
          body: { ticket: text, operator: operatorRef.current.trim() },
          headers: { 'X-Staff-Pin': savedPin() },
        });
        if (r.result === 'ok') setLastEntry({ ticketId: r.ticketId, holderName: r.holderName, at: Date.now() });
        showResult(r);
      } catch (e) {
        setStatus('');
        if (isPinRejected(e)) return rejectPin(e);
        showResult({ result: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    },
    [showResult, rejectPin],
  );

  const startCamera = useCallback(async () => {
    if (cameraStarted.current) return;
    cameraStarted.current = true;
    setStatus('カメラを起動しています…');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      const video = videoRef.current!;
      video.srcObject = stream;
      await video.play();
      setStatus('');
    } catch (e) {
      cameraStarted.current = false;
      setStatus(`カメラを起動できませんでした (${(e as Error).name})。⌨ から手入力もできます`);
      return;
    }
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const tick = () => {
      const video = videoRef.current;
      // 裏メニューを開いている間は読まない
      if (video && !busy.current && !panelRef.current && video.readyState === video.HAVE_ENOUGH_DATA && video.videoWidth) {
        const scale = Math.min(1, SCAN_WIDTH / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        if (code?.data) {
          const now = Date.now();
          const repeat = code.data === last.current.code && now - last.current.at < GONE_MS;
          last.current = { code: code.data, at: now };
          if (!repeat) void checkin(code.data);
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, [checkin]);

  useEffect(() => {
    if (ready && !pinOpen) void startCamera();
  }, [ready, pinOpen, startCamera]);

  useCornerHold(ready && !pinOpen && !!event && !panelOpen && !manualOpen, () => setPanelOpen(true));

  const closeOverlay = () => {
    setOverlay(null);
    // 閉じた直後に、まだ映っている QR を読み直さない
    last.current.at = Date.now();
  };

  const changePin = () => {
    if (!confirm('この端末に保存した PIN を消しますか？\n(別のイベントの PIN に切り替えるときも、ここから)')) return;
    forget();
    setEvent(null);
    setOverlay(null);
    setPinError('');
    setPinOpen(true);
  };

  const undoLast = async () => {
    if (!lastEntry || !confirm(`${lastEntry.holderName} 様の入場を取り消しますか？\n(未入場に戻り、もう一度 QR で入場できます)`)) return;
    try {
      await request('/staff/undo', { method: 'POST', body: { ticket: lastEntry.ticketId }, headers: { 'X-Staff-Pin': savedPin() } });
      alert(`${lastEntry.holderName} 様の入場を取り消しました`);
      setLastEntry(null);
    } catch (e) {
      if (isPinRejected(e)) return rejectPin(e);
      alert(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <video ref={videoRef} className="video" autoPlay playsInline muted />
      <canvas ref={canvasRef} hidden />

      <div className="topbar">
        <div className="title">
          入場チェック
          {event && (
            <div className="event-name">
              {event.eventName}
              {event.eventDate && ` ・ ${formatDate(event.eventDate)}`}
            </div>
          )}
        </div>
        <div className="topbar-right">
          <input
            className="operator"
            maxLength={40}
            placeholder="担当者名"
            aria-label="担当者名"
            value={operator}
            onChange={(e) => {
              setOperator(e.target.value);
              localStorage.setItem(KEY_OP, e.target.value.trim());
            }}
          />
          <button className="icon-btn" title="チケットを手入力" aria-label="チケットを手入力" onClick={() => setManualOpen(true)}>
            ⌨
          </button>
          <button
            className="icon-btn"
            title="この端末の PIN を消す"
            aria-label="この端末の PIN を消す"
            onClick={changePin}
          >
            🔒
          </button>
        </div>
      </div>

      <div className="frame" aria-hidden="true">
        <span />
      </div>
      <div className="hint">QR コードを枠の中に合わせてください</div>
      {status && (
        <div className="status" role="status">
          {status}
        </div>
      )}

      {shown && <ResultOverlay r={shown} />}
      {overlay === 'menu' && (
        <CommandMenu
          event={event}
          pin={savedPin()}
          last={lastEntry}
          soundOn={soundOn}
          onStatus={() => setOverlay('status')}
          onSearch={() => setOverlay('search')}
          onUndoLast={() => void undoLast()}
          onManual={() => {
            closeOverlay();
            setManualOpen(true);
          }}
          onToggleSound={() => {
            localStorage.setItem(KEY_SOUND, soundOn ? 'off' : 'on');
            setSoundOn(!soundOn);
          }}
          onChangePin={changePin}
          onClose={closeOverlay}
          onPinRejected={rejectPin}
        />
      )}
      {(overlay === 'status' || overlay === 'search') && (
        <StaffPanel
          event={event}
          pin={savedPin()}
          operator={operator}
          searchFirst={overlay === 'search'}
          onBack={() => setOverlay('menu')}
          onClose={closeOverlay}
          onPinRejected={rejectPin}
        />
      )}
      {pinOpen && ready && (
        <PinDialog
          error={pinError}
          onDone={(s) => {
            setEvent(s);
            setPinError('');
            setPinOpen(false);
          }}
        />
      )}
      {manualOpen && (
        <ManualDialog
          onClose={() => setManualOpen(false)}
          onSubmit={(text) => {
            setManualOpen(false);
            void checkin(text);
          }}
        />
      )}
    </>
  );
}

/** 「3 分前に入場済み」。2 回目の読み取りだと分かるように */
function agoText(usedAt: string | null): string {
  if (!usedAt) return 'すでに入場済みのチケットです';
  const min = Math.floor((Date.now() - new Date(usedAt).getTime()) / 60000);
  if (!(min >= 0)) return 'すでに入場済みのチケットです';
  if (min < 1) return 'たった今 入場済み (2 回目の読み取り)';
  if (min < 60) return `${min} 分前に入場済み`;
  return `${Math.floor(min / 60)} 時間前に入場済み`;
}

// 結果の音 (iPhone はバイブが使えないので音で知らせる)。音は画面に一度触れたあとでないと鳴らない
let audio: AudioContext | undefined;
function unlockAudio() {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume();
  } catch {
    /* 音が使えない端末 */
  }
}
/** 音のオン・オフ (スタッフ用メニューで切り替える) */
const soundRef = { on: true };
function beep(ok: boolean) {
  if (!soundRef.on || !audio || audio.state !== 'running') return;
  const tones = ok ? [[1320, 0, 0.12]] : [[330, 0, 0.18], [330, 0.25, 0.18]];
  for (const [freq, at, len] of tones) {
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.type = ok ? 'sine' : 'square';
    o.frequency.value = freq!;
    g.gain.value = ok ? 0.25 : 0.12;
    o.connect(g).connect(audio.destination);
    const t = audio.currentTime + at!;
    o.start(t);
    o.stop(t + len!);
  }
}
if (typeof window !== 'undefined') {
  for (const ev of ['touchend', 'click', 'keydown']) window.addEventListener(ev, unlockAudio, { passive: true });
}

function ResultOverlay({ r }: { r: Shown }) {
  const who = 'holderName' in r ? `${r.holderName} 様 (${r.eventName})` : '';
  if (r.result === 'ok') {
    return (
      <div className="result ok" role="alert">
        <div className="result-icon">✓</div>
        <div className="result-message">入場 OK</div>
        <div className="result-sub">{who}</div>
        {r.slot && <div className="result-detail">{r.slot} の回</div>}
        {r.party && (
          <div className="result-twice">
            {r.party.total} 枚の予約の {r.party.seq} 枚目 ・ 入場 {r.party.used}/{r.party.total}
            {r.party.used < r.party.total && ` (あと ${r.party.total - r.party.used} 人)`}
          </div>
        )}
      </div>
    );
  }
  if (r.result === 'already_used') {
    return (
      <div className="result bad" role="alert">
        <div className="result-icon">!</div>
        <div className="result-message">使用済みです</div>
        <div className="result-twice">{agoText(r.usedAt)}</div>
        <div className="result-sub">{who}</div>
        <div className="result-detail">
          {r.slot && `${r.slot} の回 ・ `}
          {r.usedAt && `使用: ${formatJst(r.usedAt)}`}
          {r.usedBy && ` (${r.usedBy})`}
        </div>
      </div>
    );
  }
  if (r.result === 'wrong_event') {
    return (
      <div className="result bad" role="alert">
        <div className="result-icon">✕</div>
        <div className="result-message">別のイベントのチケット</div>
        <div className="result-sub">{who}</div>
        <div className="result-detail">このイベントでは入場できません</div>
      </div>
    );
  }
  return (
    <div className="result bad" role="alert">
      <div className="result-icon">✕</div>
      <div className="result-message">{r.result === 'error' ? '照合できません' : '無効なチケット'}</div>
      <div className="result-sub">{r.result === 'error' ? r.message : 'このアプリで発行したチケットではありません'}</div>
    </div>
  );
}

function PinDialog({ error, onDone }: { error: string; onDone: (s: StaffSession) => void }) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(error);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg('');
    try {
      const s = await request<StaffSession>('/staff/session', { method: 'POST', body: {}, headers: { 'X-Staff-Pin': pin } });
      localStorage.setItem(KEY_PIN, pin);
      localStorage.setItem(KEY_EVENT, JSON.stringify(s));
      onDone(s);
    } catch (err) {
      setMsg(err instanceof HttpError && err.status === 401 ? 'PIN が違います' : (err as Error).message);
      setPin('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal">
      <form className="modal-box" onSubmit={submit}>
        <h2>スタッフ用 PIN</h2>
        <p>管理者から伝えられた、このイベントの PIN を入力してください。PIN でイベントが決まります。この端末に保存され、次からは入力しなくて済みます。</p>
        <label htmlFor="pin">PIN</label>
        <input id="pin" type="password" autoComplete="current-password" autoFocus required value={pin} onChange={(e) => setPin(e.target.value)} />
        <div className="modal-error" role="alert">
          {msg}
        </div>
        <button disabled={busy || !pin}>{busy ? '確認しています…' : 'スキャンを始める'}</button>
      </form>
    </div>
  );
}

function ManualDialog({ onClose, onSubmit }: { onClose: () => void; onSubmit: (text: string) => void }) {
  const [text, setText] = useState('');
  return (
    <div className="modal">
      <form
        className="modal-box"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) onSubmit(text.trim());
        }}
      >
        <h2>チケットを手入力</h2>
        <p>QR が読めないときは、チケットの URL か ID を入力してください。</p>
        <label htmlFor="manual">チケットの URL / ID</label>
        <input id="manual" type="text" autoComplete="off" autoFocus required value={text} onChange={(e) => setText(e.target.value)} />
        <button>照合する</button>
        <button type="button" className="secondary" onClick={onClose}>
          キャンセル
        </button>
      </form>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Scanner />
  </StrictMode>,
);
