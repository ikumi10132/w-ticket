# このプロジェクトについて

- 電子チケットの発行・着券アプリ「W-ticket」。wakalabo apps の 1 つ (id `w-ticket`、グループ `app-w-ticket`、スタック `WTicket`、`https://w-ticket.wakalabo.net`)
- 構成は mytask / kakeibo にそろえている (npm workspaces: `api` / `web` / `infra`、TypeScript、CDK、React + Vite)。リージョンは ap-southeast-2 のみ
- 旧版は Google Apps Script + スプレッドシート (`legacy-gas/`、参考用)。QR の中身 (`…?ticket=<ID>`) と ID の取り出し方 (`extractTicketId`) は旧版と同じ仕様
- ログインは 3 種類:
  - 管理者 (発行・一覧・設定) = W-SSO。`web/src/shared/wsso-client.ts` と `wakalabo-log.ts` は wakalabo-apps からのコピー。API は admin か app-w-ticket だけ許可
  - 入場ゲートのスタッフ (`scan.html`) = **イベントごと**の PIN だけ。**W-SSO は使わない** (ユーザーの指定)。PIN からイベントを引くため、PIN の HMAC (`PIN#<key>` → eventId) だけを DynamoDB に置く。PIN のイベントのチケットだけ着券する
  - 参加者 (`ticket.html`) = ログインなし。イベント名・氏名・状態・使用日時だけ返す
  - 予約 (`reserve.html?event=<イベント ID>`、web/src/reserve/) = ログインなし。予約サイト風の流れ (日時 → 枚数 → お客様情報 → 確認 → 完了)。支払い・券種はない (ユーザーの指定)。
    イベントの設定で回 (`booking.slots`: 日付・時刻・定員) を作って受付を始めたときだけ。合言葉は任意で HMAC だけ保存。その場で枚数分のチケット (source = booking、slotId・orderId・seq) と予約 (`ORDER#<id>|ORDER`) を作る。
    回ごとの枚数は `EVENT#<id>|SLOT#<slotId>` の n を条件付きで足す (定員を超えない)。予約が入った回は消せない・定員を予約数より減らせない。過ぎた回は出さない (JST)。
    送り元ごとに 10 分 5 回まで。予約の内容は `order.html?order=<UUID>` (端末の localStorage `wt.orders` にも控え)
    予約の確認メール: メールを入れた予約にだけ 1 通 (`bookedMail`)。だれでも使える窓口なので、1 アドレス 1 日 10 通まで (`MAILCAP#<アドレスの HMAC>|<日付>`)・お名前に URL は不可
    マイページ (`mypage.html`、web/src/reserve/mypage.tsx、ユーザーの指定でメールのリンク): `POST /public/mypage/link` で 7 日のリンク (`#t=<トークン>`) を送る。予約があるかどうかは答えに出さない。
    トークンはハッシュだけ `MYPAGE#<sha256>|TOKEN` (ttl で自動で消える)。一覧は `MAIL#<アドレスの HMAC>|REF#<日時>#<order|wait>#<id>` (予約・キャンセル待ちを作るときに入れる)。`POST /public/mypage` で一覧
    締め切り (`booking.closeMinutes`、CLOSE_OPTIONS): 回の開始の何分前まで予約・キャンセル・キャンセル待ちを受け付けるか。過ぎた回は「受付終了」で出す。
    キャンセル (`allowCancel`、既定 true): `POST /public/orders/{id}/cancel`。未使用のチケットだけ消して (条件付き Delete) 枠を返す。1 枚ずつもできる。
    キャンセル待ち (`waitlist`): 満席の回だけ並べる (`WAIT#<id>|WAIT` と並び `EVENT#<id>|WAITQ#<回>#<日時>#<id>`)。キャンセル・定員を増やしたときに、先に並んだ順に入る枚数の人を自動で繰り上げて予約を作る (`claimWait` で二重を防ぐ)。
    並んだ人がメールを入れていれば、繰り上がったときに 1 通送る。状況は `order.html?wait=<UUID>`
- スキャナー: 同じ QR は映り続けている間は読み直さない。いったん画面から外れて 1.2 秒たてば読み直す (2 回目は「使用済み」の赤い画面と「◯分前に入場済み」)。結果は音でも知らせる (iPhone はバイブなし)。
  複数枚の予約は 1 枚ずつ入場できる (部分着券)。着券の結果に同じ予約の入場の数 (`party`) を付ける
- 管理画面の一覧から入場の状態を直せる (`POST /tickets/{id}/status`、usedBy = 管理画面 (名前))
- スキャナーのスタッフ用メニュー (`web/src/scan/CommandMenu.tsx`): **下の左右のすみ**を同時に長押しで開く (ユーザーの指定)。コマンドの一覧 = 入場の状況と一覧・チケットを探す (名前・チケット ID)・直前の入場の取り消し・手入力・音のオン/オフ・PIN。
  状況・探すは `StaffPanel.tsx`。PIN のイベントの氏名・状態だけ (`POST /staff/tickets`)、着券の取り消し (`POST /staff/undo`)、手で入場にする (`/staff/checkin`)。隠しているだけなので、守りは PIN
- チケット ID: 画面に出すのは UUID の先頭 8 文字 (`shortTicketId`、例 3F2A-9C1B)。チケット画面・管理画面の一覧・スタッフの一覧に出し、`matchesTicketId` で探せる
- 複数枚の予約は 1 枚ずつお名前を入れる (`guestNames`、ユーザーの指定)。1 枚目 = 代表者 (予約・メールの宛名)
- 管理画面はイベントごと (ユーザーの指定): イベント一覧 → イベントを開いて 発行 / 一覧 / 予約 (使い方・予約ページへの入口・回の編集、web/src/admin/BookingPage.tsx) / イベントの設定 (PIN・メール・受付中/終了)。共通設定はメールの既定だけ
- メールは SES。送信元は設定画面 (共通 + イベントで上書き) で変えられるが `@wakalabo.net` (cdk.json の mailDomain) のアドレスだけ。`mail` が false の間は「自分のメールアプリで送る」(mailto) だけ (2026-12 から true)
- デプロイはユーザーが AWS CloudShell で README のコマンドを貼り付けて行う (SCP で GitHub の OIDC 連携が禁止されているため)。リポジトリは公開。個人情報や秘密情報は置かない
- 新しい API のルートを足したら、wakalabo-apps の `shared/logs.ts` の ACTION_LABELS にも足す (`docs/wakalabo-apps.patch` を更新)
- 費用はできるだけ 0 円に近づける (常時稼働のサービス・NAT・定期実行は使わない)
- 変更したら `npm run typecheck` と `npm test` を通す
