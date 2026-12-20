// ローカルの動作確認用 API (AWS も W-SSO も使わない。データはメモリ上で、止めると消える)
//   npm run dev:mock   → API: http://localhost:8788
//   npm run dev        → 画面: http://localhost:5173 (web/public/config.json が mock 用になっている必要がある)
// 管理者 API は、ログインした管理者として扱う。
import { existsSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import './memory-db.js';

const PORT = 8788;
const WEB = 'http://localhost:5173';
process.env.TABLE_NAME = 'mock';
process.env.SITE_URL = WEB;
process.env.MAIL_ENABLED = 'true'; // 送ったメールは送らずにコンソールに出す
process.env.MAIL_DOMAIN = 'wakalabo.net';
// 管理者の名前 (Cognito GetUser) は問い合わせずに固定の値を返す
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
  String(input).includes('cognito-idp')
    ? new Response(JSON.stringify({ UserAttributes: [{ Name: 'email', Value: 'admin@wakalabo.net' }] }))
    : realFetch(input, init)) as typeof fetch;
const { handler } = await import('../src/handler.js');
const { sentMails } = await import('./memory-db.js');

const ROUTES: [string, RegExp][] = [
  ['GET /events', /^\/events$/],
  ['POST /events', /^\/events$/],
  ['PUT /events/{id}', /^\/events\/([^/]+)$/],
  ['GET /events/{id}/tickets', /^\/events\/([^/]+)\/tickets$/],
  ['POST /events/{id}/tickets', /^\/events\/([^/]+)\/tickets$/],
  ['POST /tickets/{id}/email', /^\/tickets\/([^/]+)\/email$/],
  ['POST /tickets/{id}/status', /^\/tickets\/([^/]+)\/status$/],
  ['GET /settings', /^\/settings$/],
  ['PUT /settings', /^\/settings$/],
  ['POST /staff/session', /^\/staff\/session$/],
  ['POST /staff/checkin', /^\/staff\/checkin$/],
  ['POST /staff/tickets', /^\/staff\/tickets$/],
  ['POST /staff/undo', /^\/staff\/undo$/],
  ['GET /public/booking/{id}', /^\/public\/booking\/([^/]+)$/],
  ['POST /public/booking/{id}', /^\/public\/booking\/([^/]+)$/],
  ['GET /public/orders/{id}', /^\/public\/orders\/([^/]+)$/],
  ['POST /public/orders/{id}/cancel', /^\/public\/orders\/([^/]+)\/cancel$/],
  ['POST /public/booking/{id}/wait', /^\/public\/booking\/([^/]+)\/wait$/],
  ['GET /public/waits/{id}', /^\/public\/waits\/([^/]+)$/],
  ['POST /public/waits/{id}/cancel', /^\/public\/waits\/([^/]+)\/cancel$/],
  ['POST /public/mypage/link', /^\/public\/mypage\/link$/],
  ['POST /public/mypage', /^\/public\/mypage$/],
  ['GET /public/tickets/{id}', /^\/public\/tickets\/([^/]+)$/],
];

const configPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/public/config.json');
if (!existsSync(configPath)) {
  writeFileSync(
    configPath,
    JSON.stringify({ apiUrl: `http://localhost:${PORT}`, ssoUrl: '', wssoClientId: '', region: 'ap-southeast-2', siteUrl: WEB, mail: true, mock: true }, null, 2),
  );
  console.log('web/public/config.json を mock 用に作りました');
}

http
  .createServer(async (req, res) => {
    const cors = {
      'Access-Control-Allow-Origin': WEB,
      'Access-Control-Allow-Headers': 'authorization, content-type, x-staff-pin',
      'Access-Control-Allow-Methods': 'GET, POST, PUT',
    };
    if (req.method === 'OPTIONS') return void res.writeHead(204, cors).end();
    const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
    const found = ROUTES.map(([key, re]) => ({ key, m: url.pathname.match(re) })).find(
      (r) => r.m && r.key.startsWith(`${req.method} `),
    );
    if (!found) return void res.writeHead(404, cors).end('{}');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const admin = found.key.startsWith('GET /public') || found.key.startsWith('POST /staff') ? undefined : { sub: 'mock-admin', 'cognito:groups': '[admin]' };
    const before = sentMails.length;
    const r = await handler({
      routeKey: found.key,
      rawPath: url.pathname,
      headers: req.headers as Record<string, string>,
      body: chunks.length ? Buffer.concat(chunks).toString('utf8') : undefined,
      isBase64Encoded: false,
      pathParameters: found.m![1] ? { id: decodeURIComponent(found.m![1]) } : undefined,
      requestContext: {
        http: { method: req.method, sourceIp: req.socket.remoteAddress ?? '' },
        ...(admin && { authorizer: { jwt: { claims: admin, scopes: [] } } }),
      },
    } as unknown as APIGatewayProxyEventV2);
    if (typeof r === 'object' && sentMails.length > before) console.log('[メール (送らずに表示)]', JSON.stringify(sentMails.at(-1), null, 2));
    const out = typeof r === 'string' ? { statusCode: 200, body: r, headers: {} } : r;
    res.writeHead(out.statusCode ?? 200, { ...cors, ...(out.headers as Record<string, string>) }).end(out.body ?? '');
  })
  .listen(PORT, () => console.log(`mock API: http://localhost:${PORT}  (画面は別に npm run dev)`));
