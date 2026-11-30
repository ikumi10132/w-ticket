/**
 * 電子チケット発行・着券システム
 * ---------------------------------------------
 * スプレッドシートに直接バインドしたスクリプトとして使う想定です。
 * (スプレッドシートを開く → 拡張機能 → Apps Script)
 *
 * シート構成 (自動作成されます): "Tickets"
 * A:TicketID  B:EventName  C:HolderName  D:Email  E:IssuedAt
 * F:Status(未使用/使用済み)  G:UsedAt  H:UsedBy  I:Notes
 */

const SHEET_NAME = 'Tickets';
const STATUS_UNUSED = '未使用';
const STATUS_USED = '使用済み';

// ------------------------------------------------------------
// シート取得（なければヘッダー付きで新規作成）
// ------------------------------------------------------------
function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    sheet.appendRow([
      'TicketID', 'EventName', 'HolderName', 'Email',
      'IssuedAt', 'Status', 'UsedAt', 'UsedBy', 'Notes'
    ]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// ------------------------------------------------------------
// Web アプリのエントリーポイント
//   ?              → 発行管理ページ (Index.html)
//   ?page=scanner  → スキャナーページ (Scanner.html)
//   ?ticket=xxxx   → チケット表示ページ (Ticket.html)
// ------------------------------------------------------------
function doGet(e) {
  // e はブラウザ等からの実際のアクセス時にのみ渡される。
  // エディタの「実行」ボタンで直接 doGet() を叩くと e は undefined になるため、
  // その場合でも落ちないようにガードしておく。
  // 動作確認は必ずデプロイ後のウェブアプリURLをブラウザで開いて行うこと。
  const params = (e && e.parameter) || {};

  // 注意: QRスキャナーはこのWebアプリの中には置かない。
  // Apps ScriptのHtmlServiceはサンドボックスiframe内で動作するため
  // カメラ(getUserMedia)がブロックされる。スキャナーは
  // Scanner-standalone.html を別ドメインでホストして使うこと。

  if (params.ticket) {
    const template = HtmlService.createTemplateFromFile('Ticket');
    template.ticketId = params.ticket;
    return template
      .evaluate()
      .setTitle('入場チケット')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }

  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('チケット発行管理')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// HTMLファイル内で <?!= include('Foo'); ?> として他ファイルを読み込むためのヘルパー
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

// ------------------------------------------------------------
// 外部ホストしたスキャナーページ (Scanner-standalone.html) から
// fetch() 経由で呼ばれるエンドポイント。
// Apps ScriptのHtmlServiceはサンドボックスiframe内で動作するため
// navigator.mediaDevices.getUserMedia() (カメラ) がブロックされる。
// そのためスキャナーだけは外部ドメインでホストし、ここに結果をPOSTしてもらう。
// ------------------------------------------------------------
function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.action === 'checkin') {
      const result = checkInTicket(body.ticket, body.operator);
      return ContentService.createTextOutput(JSON.stringify(result))
        .setMimeType(ContentService.MimeType.JSON);
    }
    return ContentService.createTextOutput(JSON.stringify({
      result: 'invalid', message: '不明なリクエストです'
    })).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      result: 'invalid', message: 'エラー: ' + err.message
    })).setMimeType(ContentService.MimeType.JSON);
  }
}

// 現在のWebアプリのURL（チケットURL生成に使用）
function getWebAppUrl_() {
  return ScriptApp.getService().getUrl();
}

// 管理画面から呼び出す公開版（外部スキャナーの設定にURLを貼り付けてもらうため）
function getWebAppUrl() {
  return getWebAppUrl_();
}

// ------------------------------------------------------------
// チケット発行
// ------------------------------------------------------------
function issueTicket(eventName, holderName, email, notes) {
  if (!eventName || !holderName) {
    throw new Error('イベント名と氏名は必須です');
  }
  const sheet = getSheet_();
  const ticketId = Utilities.getUuid();
  const now = new Date();

  sheet.appendRow([
    ticketId, eventName, holderName, email || '',
    now, STATUS_UNUSED, '', '', notes || ''
  ]);

  return {
    ticketId: ticketId,
    url: getWebAppUrl_() + '?ticket=' + ticketId
  };
}

// ------------------------------------------------------------
// チケット1件を検索（行番号つきで返す。見つからなければ null）
// ------------------------------------------------------------
function findTicket_(ticketId) {
  const sheet = getSheet_();
  const values = sheet.getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (values[i][0] === ticketId) {
      return {
        row: i + 1,
        ticketId: values[i][0],
        eventName: values[i][1],
        holderName: values[i][2],
        email: values[i][3],
        issuedAt: values[i][4],
        status: values[i][5],
        usedAt: values[i][6],
        usedBy: values[i][7],
        notes: values[i][8]
      };
    }
  }
  return null;
}

// チケット情報取得（表示ページ用。存在しない場合は found:false を返す）
function getTicketInfo(ticketId) {
  const data = findTicket_(ticketId);
  if (!data) {
    return { found: false };
  }
  return {
    found: true,
    eventName: data.eventName,
    holderName: data.holderName,
    status: data.status,
    issuedAt: formatDate_(data.issuedAt),
    usedAt: data.usedAt ? formatDate_(data.usedAt) : '',
    ticketUrl: getWebAppUrl_() + '?ticket=' + ticketId
  };
}

function formatDate_(d) {
  if (!d) return '';
  return Utilities.formatDate(new Date(d), Session.getScriptTimeZone(), 'yyyy/MM/dd HH:mm');
}

// ------------------------------------------------------------
// 着券処理（スキャナーから呼ばれる）
// 同時アクセスによる二重着券を防ぐため LockService を使用
// ------------------------------------------------------------
function checkInTicket(rawScannedText, operatorName) {
  const ticketId = extractTicketId_(rawScannedText);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const data = findTicket_(ticketId);
    if (!data) {
      return { result: 'invalid', message: '無効なチケットです' };
    }
    if (data.status === STATUS_USED) {
      return {
        result: 'already_used',
        message: 'このチケットは使用済みです',
        holderName: data.holderName,
        eventName: data.eventName,
        usedAt: formatDate_(data.usedAt)
      };
    }
    const sheet = getSheet_();
    const now = new Date();
    sheet.getRange(data.row, 6).setValue(STATUS_USED); // F: Status
    sheet.getRange(data.row, 7).setValue(now);          // G: UsedAt
    sheet.getRange(data.row, 8).setValue(operatorName || ''); // H: UsedBy

    return {
      result: 'ok',
      message: '入場OK',
      holderName: data.holderName,
      eventName: data.eventName
    };
  } finally {
    lock.releaseLock();
  }
}

// QRに埋め込まれた文字列からチケットIDを取り出す
// (フルURLでもID単体でもどちらでも動くようにする)
function extractTicketId_(text) {
  if (!text) return '';
  const trimmed = text.trim();
  const match = trimmed.match(/[?&]ticket=([^&]+)/);
  if (match) {
    return decodeURIComponent(match[1]);
  }
  return trimmed;
}

// ------------------------------------------------------------
// 発行済みチケット一覧（管理画面用）
// ------------------------------------------------------------
function listTickets() {
  const sheet = getSheet_();
  const values = sheet.getDataRange().getValues();
  const result = [];
  for (let i = 1; i < values.length; i++) {
    result.push({
      ticketId: values[i][0],
      eventName: values[i][1],
      holderName: values[i][2],
      email: values[i][3],
      issuedAt: formatDate_(values[i][4]),
      status: values[i][5],
      usedAt: values[i][6] ? formatDate_(values[i][6]) : '',
      usedBy: values[i][7],
      url: getWebAppUrl_() + '?ticket=' + values[i][0]
    });
  }
  return result.reverse(); // 新しい順
}

// ------------------------------------------------------------
// 任意: メールでチケットURLを送付（メールアドレスが入力されている場合のみ使用）
// ------------------------------------------------------------
function sendTicketByEmail(ticketId, eventName, holderName, email) {
  if (!email) throw new Error('メールアドレスが指定されていません');
  const url = getWebAppUrl_() + '?ticket=' + ticketId;
  const subject = '【' + eventName + '】入場チケットのご案内';
  const body =
    holderName + ' 様\n\n' +
    eventName + ' の入場チケットを発行しました。\n' +
    '当日は下記URLを会場スタッフにご提示ください。\n\n' +
    url + '\n\n' +
    '※このURLはご本人以外に共有しないでください。';
  MailApp.sendEmail(email, subject, body);
  return { sent: true };
}
