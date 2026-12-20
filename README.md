# W-ticket

QR コードの電子チケットを発行し、入場ゲートでスマホ・タブレットのカメラで読み取って着券 (使用済みにする) するアプリです。
管理画面は**イベントごと**です。イベントを作り、その中でチケットの発行・一覧・スタッフ用 PIN・メールの送信元を管理します。
Google Apps Script + スプレッドシートで作っていた版 (`legacy-gas/`) を、機能はそのままに wakalabo apps の 1 つとして AWS に作り直しました。

| 画面 | URL | 使う人 | ログイン |
|---|---|---|---|
| 発行管理 | `/` | 管理者 | **W-SSO** (wakalabo 共通ログイン。`admin` か `app-w-ticket` グループ) |
| スキャナー | `/scan.html` | 入場ゲートのスタッフ | **イベントごとのスタッフ用 PIN** (W-SSO は使わない) |
| チケット | `/ticket.html?ticket=<ID>` | 参加者 | なし |
| 予約 | `/reserve.html?event=<イベント ID>` | 参加者 | なし (合言葉を付けられる) |
| 予約の内容 | `/order.html?order=<予約 ID>` | 予約した人 | なし (URL を知っている人だけ) |
| マイページ | `/mypage.html` | 予約した人 | メールで届くリンク (7 日間) |

| 機能 | 内容 |
|---|---|
| **イベント** | はじめの画面はイベントの一覧 (発行・入場の枚数)。イベントを開くと「発行」「発行済み一覧」「イベントの設定」 |
| **発行** | イベントの中で、氏名 (・メールアドレス・メモ) を入れて発行。URL と QR コードが出る |
| **送付** | URL をコピーして LINE などで送る / 設定した `@wakalabo.net` のアドレスからメールで送る / 自分のメールアプリで送る |
| **チケット** | 参加者が URL を開くと、イベント名・開催日・氏名・QR コードが出る。使用済みになると表示が変わる |
| **着券** | スキャナーに入った PIN でイベントが決まる。QR を読むと、全画面の緑「入場 OK」/ 赤「使用済みです」「別のイベントのチケット」「無効なチケット」。QR が読めないときは手入力 |
| **予約** | 予約サイトのような流れ (日時 → 枚数 → お客様情報 → 確認 → 完了)。カレンダーと時間枠から回を選び、同行者の分もまとめて取れる (1 枚ずつ QR)。回ごとに定員。合言葉・メールアドレス必須にもできる。支払いはない |
| **裏メニュー** | スキャナーの画面の**左右のはしを同時に長押し** (約 1 秒) すると開く。入場・未入場・発行の数、だれが入ったか、着券の取り消し、手で入場にする |
| **一覧** | そのイベントのチケットを状態・氏名で絞り込み。発行・入場の枚数、入場した日時と担当者 |
| **イベントの設定** | 名前・開催日、スタッフ用 PIN、メールの送信元 (空の項目は共通設定)、受付中 / 終了 |
| **共通設定** | メールの既定の送信元 (名前・アドレス・返信先・本文の最後に付ける文) |

```
[管理者の PC/スマホ] ─▶ CloudFront + S3 (画面)  https://w-ticket.wakalabo.net
[スタッフのスマホ]    │
[参加者のスマホ]      └─▶ API Gateway ─▶ Lambda ─┬─▶ DynamoDB (チケット・設定)
                          ├ 管理者: W-SSO のトークン   └─▶ SES (メール。有効にしたときだけ)
                          ├ スタッフ: PIN
                          └ 参加者: ログインなし (イベント名・氏名・状態だけ返す)
```

| ディレクトリ | 内容 |
|---|---|
| `api/` | Lambda (TypeScript)。`logic.ts` は DynamoDB に依存しない処理 (画面からも読み込む) |
| `web/` | 画面 (React + Vite)。`index.html` / `scan.html` / `ticket.html` / `reserve.html` / `order.html` / `mypage.html` の 6 ページ |
| `infra/` | AWS CDK。S3 / CloudFront / API Gateway / Lambda / DynamoDB / SES |
| `docs/wakalabo-apps.patch` | wakalabo-apps に W-ticket を登録する変更 |
| `legacy-gas/` | 旧 GAS 版 (参考。デプロイしない) |

## しくみの要点

- **二重着券しない**: DynamoDB の条件付き更新 (「未使用」のときだけ「使用済み」にする) で、2 台で同時に読んでも 1 回しか通らない
- **QR の中身はチケットの URL**。スキャナーは URL からも ID だけからもチケットを探せる (旧 GAS 版の QR も、ID が同じなら読める)
- **同じ QR を続けて読まない**: 結果を出したあと 6 秒間は、同じ QR が映っていても判定しない (「入場 OK」のすぐ後に「使用済み」が出ないように)
- **スタッフ用 PIN はイベントごと**。管理者が「イベントの設定」で決める。PIN からイベントを引くため、PIN の HMAC (鍵はテーブルの中で最初に作る) だけを保存し、PIN そのものは保存しない。同じ PIN を 2 つのイベントでは使えない。間違いが 1 つの端末から 10 分に 10 回を超えると止める。API 全体にもスロットリング
- **終了したイベント**は、その PIN でスキャナーに入れず、発行もできない (参加者はチケットを見られる。受付中に戻せる)
- **参加者向け**の API は、イベント名・氏名・状態・使用日時だけを返す (メールアドレス・メモ・担当者は返さない)
- **メールの送信元**は `@wakalabo.net` のアドレスだけ (画面・API・IAM の 3 か所で確かめる)
- **予約**: だれでも開けるページなので、回 (日時と定員 1〜1000 枚) を作らないと受け付けられない。回ごとの枚数 (`EVENT#<id>|SLOT#<回>`) は条件付きでまとめて足すので、同時に予約しても定員を超えない。
  同じ送り元からは 10 分に 5 回まで、合言葉の間違いは 10 分に 10 回まで。受け付けていないイベントは、予約ページがあることも分からない (404)。
  予約でメールは送らない (だれでも送れる窓口にしないため)。予約の内容のページ (推測できない ID) を開いてもらい、端末にも控えを残す。過ぎた回は出さない
- **裏メニュー**は画面にボタンを出さないだけで、守りは PIN。見られるのはそのイベントの氏名・状態・入場の日時と担当者だけ (メールアドレス・メモは返さない)

## はじめて使うまで (1 回だけ)

W-SSO はログイン後に、wakalabo-apps に登録した URL にしか戻りません。W-ticket は `https://w-ticket.wakalabo.net` で開くようにします (mytask・waripo と同じ)。

### 0. GitHub に公開リポジトリを作る

CloudShell から認証なしで clone するため、リポジトリは**公開**にします (メールアドレスなどの個人情報・秘密情報は置かない)。
このフォルダを `w-ticket` という名前のリポジトリに push してください。

### 1. 証明書を作る (CloudShell)

CloudFront で使う証明書は、AWS の決まりで **us-east-1** に作ります。

1. 証明書を申請し、確認用の CNAME を表示する
   ```bash
   ARN=$(aws acm request-certificate --region us-east-1 --domain-name w-ticket.wakalabo.net --validation-method DNS --query CertificateArn --output text) && echo "ARN=$ARN" && sleep 10 && aws acm describe-certificate --region us-east-1 --certificate-arn "$ARN" --query 'Certificate.DomainValidationOptions[0].ResourceRecord' --output table
   ```
2. 表示された CNAME (Name / Value) をお名前.com に登録し、状態が `ISSUED` になるまで待つ (数分〜30 分ほど)
   ```bash
   aws acm list-certificates --region us-east-1 --query 'CertificateSummaryList[].[DomainName,Status,CertificateArn]' --output table
   ```
3. `infra/cdk.json` の context に `"domainName": "w-ticket.wakalabo.net"` と `"certificateArn": "<表示された ARN>"` を書いて push する
   (ARN は秘密情報ではありません。Claude に ARN を伝えれば書き込みます)

### 2. W-ticket をデプロイする (CloudShell)

1. AWS コンソール右上の `>_` アイコンで CloudShell を開く (リージョンは **ap-southeast-2**)
2. 次をまとめて貼り付けて Enter

```bash
curl -so- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash >/dev/null && source ~/.nvm/nvm.sh && nvm install 22 >/dev/null \
  && cd /tmp && rm -rf w-ticket && git clone --depth 1 https://github.com/ikumi10132/w-ticket.git && cd w-ticket \
  && npm ci && npm run build && cd infra && npx cdk deploy WTicket --require-approval never
```

- 最後に `WTicket.CloudFrontDomain` が表示されます。お名前.com で `w-ticket` の CNAME をこの値に向けてください
- コードを更新したときも、同じコマンドを貼り付けるだけです

### 3. wakalabo-apps に登録してデプロイする

wakalabo-apps の `shared/apps.ts` に W-ticket を足します (`docs/wakalabo-apps.patch`。ログの表示名 `shared/logs.ts` も含む)。

```bash
git apply /path/to/w-ticket/docs/wakalabo-apps.patch
```

wakalabo-apps をデプロイすると、グループ `app-w-ticket` が作られ、W-SSO のログイン画面から W-ticket に戻れるようになります
(wakalabo-apps の README のコマンド)。ダッシュボードにも W-ticket が出ます。

### 4. 使う人をグループに入れる

ダッシュボード (apps.wakalabo.net) の「ユーザー管理」で、チケットを発行する人を `app-w-ticket` に入れます (admin は最初から使えます)。
入場ゲートのスタッフは W-SSO のユーザーにする必要はありません。

### 5. イベントを作る

`https://w-ticket.wakalabo.net` に W-SSO でログインし、「新しいイベント」でイベント名・開催日・スタッフ用 PIN (6〜32 文字) を決めます。
スタッフには、スキャナーの URL (`/scan.html`) とそのイベントの PIN を伝えてください。PIN を変えると、スタッフの端末は次のスキャンで入力し直しになります。
別のイベントの受付をするときは、スキャナーの 🔒 で PIN を消して、そのイベントの PIN を入れ直します。

イベント機能より前に発行したチケット (イベントなし) は、イベント名が同じイベントのチケットとして扱います。

### 予約を受け付ける (任意)

イベントを開いて「予約」タブへ。上に使い方 (やること順のチェックリスト) と予約ページへの入口 (「予約ページを開く」・URL・QR・共有) があります。
下の「予約の設定」で、回 (日付と時刻をまとめて入れて「回を足す」、定員) と、会場・紹介文・1 回の予約で取れる枚数 (と合言葉・メールアドレスを必須にするか) を決めて「受付を始める」。
出てくる URL か QR コードを参加者に渡すと、参加者はカレンダーで日時を選び、枚数と名前を入れてチケットを受け取れます。回ごとに定員になるか、イベントを終了にすると締め切られます。
予約で取られたチケットは、一覧の「発行」の欄が「予約 <予約番号>」になり、回の日時が出ます。予約が入った回は消せません。
「締め切り・キャンセル」で、予約・キャンセルの締め切り (開始まで〜2 日前)、予約した人が自分でキャンセルできるか、満席の回のキャンセル待ちを決められます。キャンセル待ちは、空きが出ると先に並んだ人から自動で繰り上がります (メールを入れた人にはお知らせが届きます)。

予約のときにメールアドレスを入れた人には、予約の確認メール (チケットの URL・キャンセルの締め切り) が届きます。予約ページ・予約の内容の右上の「マイページ」で、メールアドレスを入れるとリンク (7 日間有効) が届き、そのアドレスの予約とキャンセル待ちをまとめて見られます。迷惑メールに使われないように、1 つのアドレスに送るのは 1 日 10 通まで、お名前に URL は入れられません。この機能より前の予約はマイページに出ません (予約の内容の URL・この端末の控えからは開けます)。

## メールを送れるようにする (Amazon SES)

`infra/cdk.json` の `"mail"` で切り替えます (いまは `true`)。`false` の間も「自分のメールアプリで送る」は使えます。
送信元は「共通設定」と「イベントの設定」で `@wakalabo.net` のアドレスから選べます。

1. `"mail": true` で 2. のコマンドでデプロイする
   - SES がこのアカウント (新しい AWS エクスペリエンス) で使えないと、ここでエラーになります。そのときは `false` に戻してデプロイし直してください
2. デプロイの最後に出る `WTicket.MailDkim1`〜`3` (`名前 → 値`) の 3 つを、お名前.com に **CNAME** で登録する (wakalabo.net のドメイン認証。数分〜72 時間)
   ```bash
   aws sesv2 get-email-identity --email-identity wakalabo.net --query '{verified:VerifiedForSendingStatus,dkim:DkimAttributes.Status}'
   ```
   `verified` が `true` になれば送れます
3. SES は最初「サンドボックス」で、認証済みのアドレスにしか送れません。参加者に送るには、SES コンソールの **アカウントダッシュボード → 本番アクセスをリクエスト** から申請します (用途: イベントの入場チケットの送付、1 日の送信数の目安など)
   - 申請が通るまでの確認用に、自分のアドレスを SES コンソールの「ID の作成 → E メールアドレス」で認証しておくと、そこには送れます
4. 迷惑メールに入りにくくするため、MAIL FROM (エンベロープの差出人) を `ses.wakalabo.net` にしています (cdk.json の `mailFromSubdomain`)。
   デプロイの最後に出る `WTicket.MailFromMx` と `WTicket.MailFromSpf` を、お名前.com に登録します
   - ホスト名 `ses`、種類 **MX**、優先度 `10`、値 `feedback-smtp.ap-southeast-2.amazonses.com`
   - ホスト名 `ses`、種類 **TXT**、値 `v=spf1 include:amazonses.com ~all`
   - wakalabo.net そのものの SPF・MX (Microsoft 365) は変えません。登録するまでは amazonses.com のまま送ります
   ```bash
   aws sesv2 get-email-identity --email-identity wakalabo.net --query 'MailFromAttributes'
   ```
   `MailFromDomainStatus` が `SUCCESS` になれば使われています
5. wakalabo.net に DMARC (`_dmarc` の TXT `v=DMARC1; p=none`) があることも確かめておきます (登録済み)

## ローカルで動かす (AWS なし)

```bash
npm install
npm run dev:mock   # API の代わり (http://localhost:8788)。データはメモリ上で、止めると消える
npm run dev        # 画面 (http://localhost:5173)
```

`dev:mock` は、`web/public/config.json` がなければ mock 用のものを作ります。W-SSO を通さず、管理者としてログインした状態になります。
メールは送らず、送る内容を `dev:mock` のコンソールに表示します。スキャナーのカメラは localhost なら使えます。

デプロイした API につなぐときは、デプロイ後の出力値で `web/public/config.json` を作り (`config.example.json` を参照)、
`npx cdk deploy -c localDev=true` でデプロイしてください (localhost:5173 からの呼び出しを許可する。終わったら付けずにデプロイし直す)。

```bash
npm run typecheck
npm test           # API のテスト (DynamoDB・SES はメモリ上の簡易版に差し替え)
```

## データとバックアップ

- DynamoDB のテーブルは削除保護あり。スタックを消してもテーブルは残ります
- ポイントインタイムリカバリ (過去 35 日の任意の時点に戻せる) を有効にしています
- 旧 GAS 版のスプレッドシートのデータは移していません。必要なら移行用のスクリプトを作ります (ID をそのまま使えば、配布済みの QR もそのまま読めます)

## 費用の目安

イベントでの利用なら、ほぼ無料枠に収まります。

- Lambda・API Gateway・CloudFront: 呼ばれたときだけ。個人・小規模イベントの量ならほぼ 0 円
- DynamoDB: オンデマンド。チケット数百枚なら月 1 円未満
- SES: 1,000 通あたり約 0.1 USD (有効にしたときだけ)
- CloudWatch Logs: API のログは 1 か月、操作のログは 90 日で自動削除

この AWS リソースには `app=w-ticket` のタグを付けてあり、ダッシュボードでアプリ別の利用料として集計されます。
