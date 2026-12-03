import * as cdk from 'aws-cdk-lib';
import { WTicketStack } from '../lib/w-ticket-stack.js';

const app = new cdk.App();
const ctx = (k: string) => app.node.tryGetContext(k) as unknown;
const bool = (v: unknown) => v === true || v === 'true';

// 画面・API・データ。CloudShell からデプロイする (README 参照)
const stack = new WTicketStack(app, 'WTicket', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    // wakalabo の各アプリと同じリージョン (このアカウントはほかのリージョンにリソースを作れない)
    region: process.env.CDK_DEFAULT_REGION ?? 'ap-southeast-2',
  },
  // 独自ドメインとその証明書 (us-east-1 の ACM)。cdk.json の context に書く
  domainName: (ctx('domainName') as string | undefined) || undefined,
  certificateArn: (ctx('certificateArn') as string | undefined) || undefined,
  // メールを送るか (Amazon SES)。SES の準備ができたら cdk.json で true にする
  mail: bool(ctx('mail')),
  // 送信元に使えるドメイン。設定画面ではこのドメインのアドレスだけを選べる
  mailDomain: (ctx('mailDomain') as string | undefined) || 'wakalabo.net',
  // MAIL FROM に使うサブドメイン (ses → ses.wakalabo.net)。空にすると amazonses.com のまま
  mailFromSubdomain: (ctx('mailFromSubdomain') as string | undefined) || undefined,
});

// アプリごとの利用料を出すための目印。ダッシュボード (apps.wakalabo.net) が Cost Explorer でこのタグごとに集計する
cdk.Tags.of(stack).add('app', 'w-ticket');
