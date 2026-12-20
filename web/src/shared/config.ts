import { configure } from './wsso-client';

export interface AppConfig {
  apiUrl: string;
  /** W-SSO のログイン画面がある URL (例 https://apps.wakalabo.net) */
  ssoUrl: string;
  /** W-SSO のアプリ クライアント ID (全アプリ共通) */
  wssoClientId: string;
  region: string;
  /** 画面のログの送り先 (wakalabo-apps の POST /events) */
  logUrl?: string;
  /** チケットの URL に使う、この画面の URL (独自ドメインがあればそれ) */
  siteUrl: string;
  /** メール (SES) を送れるか。false の間は予約の確認メール・マイページのリンクを出さない */
  mail?: boolean;
  /** ローカルの動作確認用サーバー (npm run dev:mock) のときだけ true。W-SSO を通さない */
  mock?: boolean;
}

/** shared/apps.ts (wakalabo-apps) に登録する id。グループは app-w-ticket */
export const APP_ID = 'w-ticket';

let config: AppConfig | undefined;

/** デプロイ時に CDK が書き出す /config.json を読み込む */
export async function loadConfig(): Promise<AppConfig> {
  const res = await fetch('/config.json', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error('config.json が見つかりません。ローカル開発時は web/public/config.json を作成してください');
  }
  config = (await res.json()) as AppConfig;
  configure({
    ssoUrl: config.ssoUrl,
    userPoolClientId: config.wssoClientId,
    region: config.region,
    appId: APP_ID,
    storageKey: 'wt.session',
  });
  return config;
}

export function getConfig(): AppConfig {
  if (!config) throw new Error('config が読み込まれていません');
  return config;
}

/** 参加者に送るチケットの URL。QR コードにもこれを入れる */
export const ticketUrl = (id: string) => `${(getConfig().siteUrl || location.origin).replace(/\/+$/, '')}/ticket.html?ticket=${id}`;
