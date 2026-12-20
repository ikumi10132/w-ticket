import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cdk from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as ses from 'aws-cdk-lib/aws-ses';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import { securityHeadersPolicy } from './csp.js';

// API Gateway のアクセスログの形 (1 リクエスト 1 行の JSON)。wakalabo-apps の ACCESS_LOG_FORMAT と同じにする。
// URL のパスやクエリ (チケット ID が入る) と本文 (PIN が入る) は残さず、ルートの名前 (routeKey) だけを残す
const ACCESS_LOG_FORMAT = JSON.stringify({
  t: '$context.requestTimeEpoch',
  id: '$context.requestId',
  route: '$context.routeKey',
  status: '$context.status',
  latency: '$context.responseLatency',
  ilatency: '$context.integrationLatency',
  sub: '$context.authorizer.claims.sub',
  ip: '$context.identity.sourceIp',
  ua: '$context.identity.userAgent',
  err: '$context.error.message',
  ierr: '$context.integrationErrorMessage',
})
  .replace('"$context.status"', '$context.status')
  .replace('"$context.responseLatency"', '$context.responseLatency');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LOCAL_DEV_URL = 'http://localhost:5173';
/** ローカル開発の画面からの呼び出し。`npx cdk deploy -c localDev=true` でデプロイしたときだけ許可する */
const devOrigins = (scope: Construct): string[] =>
  [true, 'true'].includes(scope.node.tryGetContext('localDev')) ? [LOCAL_DEV_URL] : [];

export interface WTicketStackProps extends cdk.StackProps {
  /** 独自ドメイン (例 w-ticket.wakalabo.net)。certificateArn (us-east-1 の ACM) とセットで指定する */
  domainName?: string;
  certificateArn?: string;
  /** メールを送るか (Amazon SES のドメイン認証を作る) */
  mail: boolean;
  /** 送信元に使えるドメイン (wakalabo.net) */
  mailDomain: string;
  /**
   * MAIL FROM (エンベロープの差出人) に使うサブドメイン (例 ses → ses.wakalabo.net)。
   * 空なら amazonses.com のまま。wakalabo.net に揃えると SPF も DMARC に合い、迷惑メールに入りにくくなる
   */
  mailFromSubdomain?: string;
}

export class WTicketStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: WTicketStackProps) {
    super(scope, id, props);

    // ---------- データ (DynamoDB) ----------
    // オンデマンド課金。チケット数百枚なら月 1 円にも満たない
    const table = new dynamodb.TableV2(this, 'Table', {
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      globalSecondaryIndexes: [
        {
          // 発行済みの一覧を新しい順に出す
          indexName: 'GSI1',
          partitionKey: { name: 'GSI1PK', type: dynamodb.AttributeType.STRING },
          sortKey: { name: 'GSI1SK', type: dynamodb.AttributeType.STRING },
        },
      ],
      billing: dynamodb.Billing.onDemand(),
      // マイページのリンク (7 日) を自動で消す
      timeToLiveAttribute: 'ttl',
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN, // スタックを消してもデータは残す
    });

    // ---------- 画面 (S3 + CloudFront) ----------
    const siteBucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    if (!!props.domainName !== !!props.certificateArn) {
      throw new Error('domainName と certificateArn は両方指定してください');
    }
    if (props.certificateArn && !props.certificateArn.startsWith('arn:aws:acm:us-east-1:')) {
      throw new Error('CloudFront で使う証明書は us-east-1 で作成したものを指定してください');
    }
    const customDomain =
      props.domainName && props.certificateArn ? { name: props.domainName, certificateArn: props.certificateArn } : undefined;

    // 応答ヘッダー: CSP (動かしてよいスクリプト・通信してよい相手) と安全のためのヘッダー (infra/lib/csp.ts)
    const securityHeaders = securityHeadersPolicy(this, 'SecurityHeaders', { distDir: path.join(root, 'web/dist'), region: this.region });

    // スキャナーのカメラは、同じサイトのページなら追加の設定なしで使える (HTTPS のため)
    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: securityHeaders,
      },
      defaultRootObject: 'index.html',
      errorResponses: [403, 404].map((httpStatus) => ({ httpStatus, responseHttpStatus: 404, responsePagePath: '/index.html' })),
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200, // 日本を含む
      ...(customDomain && {
        domainNames: [customDomain.name],
        certificate: acm.Certificate.fromCertificateArn(this, 'Certificate', customDomain.certificateArn),
      }),
    });
    const cloudfrontUrl = `https://${distribution.distributionDomainName}`;
    const siteUrls = customDomain ? [`https://${customDomain.name}`, cloudfrontUrl] : [cloudfrontUrl];
    const siteUrl = siteUrls[0]!;

    // ---------- ログイン: W-SSO (wakalabo-apps が SSM に置いた値を読む) ----------
    const wssoPoolId = ssm.StringParameter.valueForStringParameter(this, '/wakalabo/auth/user-pool-id');
    const wssoClientId = ssm.StringParameter.valueForStringParameter(this, '/wakalabo/auth/wsso-client-id');
    const ssoUrl = ssm.StringParameter.valueForStringParameter(this, '/wakalabo/auth/sso-url');

    // ---------- メール (Amazon SES) ----------
    // wakalabo.net のドメイン認証 (DKIM)。表示される 3 つの CNAME をお名前.com に登録する (README)
    // MAIL FROM を ses.wakalabo.net にする。その MX と TXT もお名前.com に登録する。
    // 登録するまで (MX が見つからない間) は、送れなくならないように amazonses.com のまま送る
    let mailIdentity: ses.EmailIdentity | undefined;
    const mailFromDomain = props.mailFromSubdomain ? `${props.mailFromSubdomain}.${props.mailDomain}` : undefined;
    if (props.mail) {
      mailIdentity = new ses.EmailIdentity(this, 'MailDomain', {
        identity: ses.Identity.domain(props.mailDomain),
        mailFromDomain,
        mailFromBehaviorOnMxFailure: ses.MailFromBehaviorOnMxFailure.USE_DEFAULT_VALUE,
      });
    }

    // ---------- API (API Gateway + Lambda) ----------
    const fn = new nodejs.NodejsFunction(this, 'ApiFunction', {
      entry: path.join(root, 'api/src/handler.ts'),
      projectRoot: root,
      depsLockFilePath: path.join(root, 'package-lock.json'),
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(15),
      environment: {
        TABLE_NAME: table.tableName,
        SITE_URL: siteUrl,
        MAIL_ENABLED: String(props.mail),
        MAIL_DOMAIN: props.mailDomain,
        NODE_OPTIONS: '--enable-source-maps',
      },
      bundling: { minify: true, sourceMap: true, externalModules: [] },
      logGroup: new logs.LogGroup(this, 'ApiLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.DESTROY }),
    });
    table.grantReadWriteData(fn);
    if (mailIdentity) {
      // 送信元は wakalabo.net のアドレスだけ (設定画面でも API でも確かめている)。
      // SES のサンドボックス中は宛先も認証済みである必要があるので、identity/* にしておく
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['ses:SendEmail'],
          resources: [`arn:aws:ses:${this.region}:${this.account}:identity/*`],
          conditions: { StringLike: { 'ses:FromAddress': `*@${props.mailDomain}` } },
        }),
      );
    }

    const authorizer = new HttpJwtAuthorizer('WssoAuthorizer', `https://cognito-idp.${this.region}.amazonaws.com/${wssoPoolId}`, {
      jwtAudience: [wssoClientId],
    });
    const api = new apigw.HttpApi(this, 'HttpApi', {
      defaultAuthorizer: authorizer,
      corsPreflight: {
        allowOrigins: [...siteUrls, ...devOrigins(this)],
        allowMethods: [apigw.CorsHttpMethod.GET, apigw.CorsHttpMethod.POST, apigw.CorsHttpMethod.PUT],
        allowHeaders: ['authorization', 'content-type', 'x-staff-pin'],
        maxAge: cdk.Duration.hours(1),
      },
    });
    const integration = new HttpLambdaIntegration('ApiIntegration', fn);
    const { GET, POST, PUT } = apigw.HttpMethod;

    // 管理者 (W-SSO のトークン。グループは Lambda で確かめる)
    const adminRoutes: [string, apigw.HttpMethod[]][] = [
      ['/events', [GET, POST]],
      ['/events/{id}', [PUT]],
      ['/events/{id}/tickets', [GET, POST]],
      ['/tickets/{id}/email', [POST]],
      ['/tickets/{id}/status', [POST]],
      ['/settings', [GET, PUT]],
    ];
    for (const [p, methods] of adminRoutes) api.addRoutes({ path: p, methods, integration });

    // スタッフ (PIN を Lambda で確かめる) と参加者 (ログインなし)。W-SSO は通さない
    const none = new apigw.HttpNoneAuthorizer();
    api.addRoutes({ path: '/staff/session', methods: [POST], integration, authorizer: none });
    api.addRoutes({ path: '/staff/checkin', methods: [POST], integration, authorizer: none });
    // 裏メニュー (入場の状況・着券の取り消し)。PIN を Lambda で確かめる
    api.addRoutes({ path: '/staff/tickets', methods: [POST], integration, authorizer: none });
    api.addRoutes({ path: '/staff/undo', methods: [POST], integration, authorizer: none });
    api.addRoutes({ path: '/public/tickets/{id}', methods: [GET], integration, authorizer: none });
    // 予約 (参加者が回と枚数を選んでチケットを取る)。回の定員まで・送り元ごとに 10 分 5 回まで
    api.addRoutes({ path: '/public/booking/{id}', methods: [GET, POST], integration, authorizer: none });
    api.addRoutes({ path: '/public/orders/{id}', methods: [GET], integration, authorizer: none });
    api.addRoutes({ path: '/public/orders/{id}/cancel', methods: [POST], integration, authorizer: none });
    api.addRoutes({ path: '/public/booking/{id}/wait', methods: [POST], integration, authorizer: none });
    api.addRoutes({ path: '/public/waits/{id}', methods: [GET], integration, authorizer: none });
    api.addRoutes({ path: '/public/waits/{id}/cancel', methods: [POST], integration, authorizer: none });
    api.addRoutes({ path: '/public/mypage', methods: [POST], integration, authorizer: none });
    api.addRoutes({ path: '/public/mypage/link', methods: [POST], integration, authorizer: none });

    const stage = api.defaultStage?.node.defaultChild as apigw.CfnStage;
    // 総当たり・連打を防ぐ (入場ゲートで数台が同時に読んでも足りる量)
    stage.defaultRouteSettings = { throttlingBurstLimit: 20, throttlingRateLimit: 10 };
    // 操作のログ (誰が・どの操作を・結果・応答時間)。apps.wakalabo.net の「ログ」で見る (90 日で消える)
    const accessLogs = new logs.LogGroup(this, 'AccessLogs', {
      logGroupName: '/wakalabo/access/w-ticket',
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    stage.accessLogSettings = { destinationArn: accessLogs.logGroupArn, format: ACCESS_LOG_FORMAT };

    // ---------- 画面のデプロイ ----------
    new s3deploy.BucketDeployment(this, 'DeployWeb', {
      sources: [
        s3deploy.Source.asset(path.join(root, 'web/dist'), { exclude: ['config.example.json'] }),
        s3deploy.Source.jsonData('config.json', {
          // 画面のログ (開いた画面・画面のエラー) の送り先。wakalabo-apps が SSM に置く
          logUrl: ssm.StringParameter.valueForStringParameter(this, '/wakalabo/log/events-url'),
          apiUrl: api.apiEndpoint,
          ssoUrl,
          wssoClientId,
          region: this.region,
          siteUrl,
          // 予約の確認メール・マイページのリンクを送れるか
          mail: props.mail,
        }),
      ],
      destinationBucket: siteBucket,
      distribution,
      distributionPaths: ['/*'],
    });

    new cdk.CfnOutput(this, 'SiteUrl', { value: siteUrl, description: '発行管理 (W-SSO でログイン)' });
    new cdk.CfnOutput(this, 'ScannerUrl', { value: `${siteUrl}/scan.html`, description: 'スキャナー (スタッフ用 PIN)' });
    new cdk.CfnOutput(this, 'CloudFrontDomain', { value: distribution.distributionDomainName });
    new cdk.CfnOutput(this, 'ApiUrl', { value: api.apiEndpoint });
    new cdk.CfnOutput(this, 'TableName', { value: table.tableName });
    if (mailIdentity) {
      // お名前.com に登録する DKIM の CNAME (3 つ)
      const records = [
        [mailIdentity.dkimDnsTokenName1, mailIdentity.dkimDnsTokenValue1],
        [mailIdentity.dkimDnsTokenName2, mailIdentity.dkimDnsTokenValue2],
        [mailIdentity.dkimDnsTokenName3, mailIdentity.dkimDnsTokenValue3],
      ];
      records.forEach(([name, value], i) =>
        new cdk.CfnOutput(this, `MailDkim${i + 1}`, { value: cdk.Fn.join(' → ', [name!, value!]), description: `お名前.com に登録する CNAME ${i + 1}` }),
      );
      if (mailFromDomain) {
        // お名前.com に登録する MAIL FROM の MX と TXT
        new cdk.CfnOutput(this, 'MailFromMx', {
          value: `${mailFromDomain} → 10 feedback-smtp.${cdk.Aws.REGION}.amazonses.com`,
          description: 'お名前.com に登録する MX (優先度 10)',
        });
        new cdk.CfnOutput(this, 'MailFromSpf', {
          value: `${mailFromDomain} → v=spf1 include:amazonses.com ~all`,
          description: 'お名前.com に登録する TXT',
        });
      }
    }
  }
}
