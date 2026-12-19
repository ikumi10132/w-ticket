# このプロジェクトについて

- 電子チケットの発行・着券アプリ「W-ticket」。wakalabo apps の 1 つ (id `w-ticket`、グループ `app-w-ticket`、スタック `WTicket`、`https://w-ticket.wakalabo.net`)
- 構成は mytask / kakeibo にそろえている (npm workspaces: `api` / `web` / `infra`、TypeScript、CDK、React + Vite)。リージョンは ap-southeast-2 のみ
- 旧版は Google Apps Script + スプレッドシート (`legacy-gas/`、参考用)。QR の中身 (`…?ticket=<ID>`) と ID の取り出し方 (`extractTicketId`) は旧版と同じ仕様
- ログインは 3 種類:
  - 管理者 (発行・一覧・設定) = W-SSO。`web/src/shared/wsso-client.ts` と `wakalabo-log.ts` は wakalabo-apps からのコピー。API は admin か app-w-ticket だけ許可
  - 入場ゲートのスタッフ (`scan.html`) = **イベントごと**の PIN だけ。**W-SSO は使わない** (ユーザーの指定)。PIN からイベントを引くため、PIN の HMAC (`PIN#<key>` → eventId) だけを DynamoDB に置く。PIN のイベントのチケットだけ着券する
  - 参加者 (`ticket.html`) = ログインなし。イベント名・氏名・状態・使用日時だけ返す
  - 申し込み (`apply.html?event=<イベント ID>`) = ログインなし。イベントの設定で受付を始めたときだけ (定員は必須、合言葉は任意で HMAC だけ保存)。その場でチケット (source = apply) を発行する。
    定員は `EVENT#<id>|APPLYCOUNT` の n を条件付きで足す。送り元ごとに 10 分 5 枚まで。だれでも使える窓口なので、申し込みではメールを送らない
- スキャナーの裏メニュー (`web/src/scan/StaffPanel.tsx`): 左右のはしを同時に長押しで開く。PIN のイベントの氏名・状態だけ (`POST /staff/tickets`)、着券の取り消し (`POST /staff/undo`)、手で入場にする (`/staff/checkin`)。隠しているだけなので、守りは PIN
- 管理画面はイベントごと (ユーザーの指定): イベント一覧 → イベントを開いて 発行 / 一覧 / イベントの設定 (PIN・メール・受付中/終了)。共通設定はメールの既定だけ
- メールは SES。送信元は設定画面 (共通 + イベントで上書き) で変えられるが `@wakalabo.net` (cdk.json の mailDomain) のアドレスだけ。`mail` が false の間は「自分のメールアプリで送る」(mailto) だけ (2026-12 から true)
- デプロイはユーザーが AWS CloudShell で README のコマンドを貼り付けて行う (SCP で GitHub の OIDC 連携が禁止されているため)。リポジトリは公開。個人情報や秘密情報は置かない
- 新しい API のルートを足したら、wakalabo-apps の `shared/logs.ts` の ACTION_LABELS にも足す (`docs/wakalabo-apps.patch` を更新)
- 費用はできるだけ 0 円に近づける (常時稼働のサービス・NAT・定期実行は使わない)
- 変更したら `npm run typecheck` と `npm test` を通す
