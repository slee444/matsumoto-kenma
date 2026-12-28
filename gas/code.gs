/**
 * 松本研磨工業 お問い合わせフォーム受信スクリプト（Google Apps Script）
 *
 * できること
 *  - 研磨／Web集客 どちらのフォームからの送信も受け付ける
 *  - 管理者（ADMIN_EMAIL）に通知メールを送る（どのページから来たかも記載）
 *  - お客様に、受付メール（控え）を自動で送る（悪用防止のため回数制限あり・入力内容は載せない）
 *  - スプレッドシート（SHEET_ID）の「お問い合わせ」タブにも1件1行で記録する
 *    （記録に失敗してもメールは届き、その通知メールに失敗したことを書く）
 *  - フォームで添付された図面・写真を、管理者への通知メールに付けて届ける
 *    （お客様への控えメールには付けない。シートにはファイル名だけが残る）
 *
 * 設置・更新のしかた（今のフォームのURLを変えずに更新する方法）
 *  1. https://script.google.com を開き、今フォームで使っているプロジェクトを開く
 *  2. 「コード.gs」の中身をすべて、このファイルの内容に置きかえて保存
 *  3. 画面上の関数の一覧で「setupSheet」を選んで「実行」し、許可を求められたら「許可」する
 *     → スプレッドシートに「お問い合わせ」タブと見出しができれば成功
 *  4. 右上「デプロイ」→「デプロイを管理」→ 鉛筆マーク（編集）
 *     → バージョン：「新バージョン」を選んで「デプロイ」
 *     ※「新しいデプロイ」を作るとURLが変わるので、必ず「デプロイを管理」から更新する
 *  5. サイトのフォームからテスト送信し、メールが届くことと、シートに1行増えることを確認
 *
 * 送信元について
 *  メールは、このスクリプトを所有するGoogleアカウントから送られます。
 *  お客様への控えメールは「返信先」を ADMIN_EMAIL にしているので、
 *  お客様が返信すると ADMIN_EMAIL に届きます。
 */

var ADMIN_EMAIL = 'm.m@matsumoto-kenma.co.jp';
var COMPANY = '株式会社松本研磨工業';
var TEL = '044-333-8412';
var SHEET_ID = ''; // 記録するスプレッドシートのID（公開リポジトリなので空にしている。Apps Script に貼るときは、今入っているIDを必ず残す）
var SHEET_NAME = 'お問い合わせ'; // 記録するタブの名前（なければ自動で作る）
var SHEET_HEADERS = ['受付日時', 'フォーム', 'お名前', '会社名・屋号', 'メールアドレス', '電話番号',
  '送信内容（全項目）', '問い合わせ前に見ていたページ', 'フォームのページ'];

// 悪用対策（第三者へのメール大量送信を防ぐ）
var REPLY_INTERVAL_SEC = 600;  // 同じアドレスへの控えメールは10分に1通まで
var REPLY_PER_HOUR = 20;       // 控えメールは全体で1時間20通まで
var QUOTA_RESERVE = 20;        // 1日の送信上限が残りこれ以下なら控えを送らず、管理者通知を優先
var MAX_FIELD_LEN = 3000;      // 1項目あたりの最大文字数

// 添付ファイルの決まり（js/contact-form.js と合わせる）
var MAX_FILES = 5;
var MAX_FILES_BYTES = 10 * 1024 * 1024; // 合計の上限（10MB）
var FILE_TYPES = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic',
  dxf: 'application/octet-stream', dwg: 'application/octet-stream', step: 'application/octet-stream',
  stp: 'application/octet-stream', igs: 'application/octet-stream', iges: 'application/octet-stream',
  stl: 'application/octet-stream'
};

var FORM_NAMES = {
  polishing: '金属研磨',
  web: 'Web集客・AI活用支援'
};

function doPost(e) {
  try {
    var p = parsePayload_(e);
    if (p.hp) return json_({ ok: true }); // スパム対策（人には見えない欄に入力があれば捨てる）

    var formName = FORM_NAMES[p.formType] || 'お問い合わせ';
    var name = oneLine_(p.name).slice(0, 50) || '（お名前未記入）';
    var email = oneLine_(p.email);
    var receivedAt = new Date();
    var now = Utilities.formatDate(receivedAt, 'Asia/Tokyo', 'yyyy/MM/dd HH:mm');

    var body = (p.fields || [])
      .filter(function (f) { return f[1]; })
      .map(function (f) { return '■' + f[0] + '\n' + String(f[1]).slice(0, MAX_FIELD_LEN); })
      .join('\n\n');

    var meta =
      '■問い合わせ前に見ていたページ\n' + (p.sourceUrl || '（不明）') + '\n\n' +
      '■フォームのページ\n' + (p.pageUrl || '（不明）') + '\n\n' +
      '■受付日時\n' + now;

    // 1) スプレッドシートに記録（失敗してもメールは必ず送る）
    var sheetNote = '';
    if (SHEET_ID) {
      try {
        recordToSheet_(now, [formName, name, fieldValue_(p, '会社名・屋号'), email,
          fieldValue_(p, '電話番号'), body, p.sourceUrl, p.pageUrl]);
      } catch (sheetErr) {
        sheetNote = '\n\n※スプレッドシートに記録できませんでした（' + sheetErr + '）';
      }
    }

    // 2) 管理者への通知（添付が原因で送れないときは、添付なしで送り直す）
    var files = readFiles_(e);
    var notice = {
      to: ADMIN_EMAIL,
      replyTo: isEmail_(email) ? email : ADMIN_EMAIL,
      subject: '【' + formName + '】お問い合わせ：' + name + ' 様',
      name: COMPANY + ' ホームページ',
      body: formName + 'のフォームからお問い合わせがありました。\n\n' + body + '\n\n' +
            '──────────────\n' + meta + sheetNote + files.note
    };
    if (files.blobs.length) {
      try {
        notice.attachments = files.blobs;
        MailApp.sendEmail(notice);
      } catch (fileErr) {
        delete notice.attachments;
        notice.body += '\n\n※添付ファイルをメールに付けられませんでした。お客様に、メールで送り直していただくようお願いしてください（' + fileErr + '）';
        MailApp.sendEmail(notice);
      }
    } else {
      MailApp.sendEmail(notice);
    }

    // 3) お客様への控え
    //    Web集客・AI活用支援は、会社の電話ではなく専用フォームで受け付けるため電話番号を載せない
    //    悪用防止のため、送信回数を制限し、入力内容（自由記述）はメールに載せない
    if (isEmail_(email) && canSendReply_(email)) {
      var isWeb = p.formType === 'web';
      var sender = isWeb ? 'マツケンスタジオ（' + COMPANY + '）' : COMPANY;
      var footer = isWeb
        ? 'マツケンスタジオ by ' + COMPANY + '\n' + 'https://matsumoto-kenma.co.jp/web-ai/'
        : COMPANY + '\n' + '〒210-0851 神奈川県川崎市川崎区浜町3-9-22\n' + 'TEL ' + TEL + '\n' + 'https://matsumoto-kenma.co.jp/';
      var urgent = isWeb ? '' : '※お急ぎの場合は、お電話（' + TEL + '／平日8:30〜18:00）でもご連絡いただけます。\n';
      MailApp.sendEmail({
        to: email,
        replyTo: ADMIN_EMAIL,
        subject: '【' + sender + '】お問い合わせを受け付けました',
        name: sender,
        body: name + ' 様\n\n' +
              'このたびはお問い合わせいただき、ありがとうございます。\n' +
              '【' + formName + '】のお問い合わせを受け付けました。\n' +
              '内容を確認のうえ、担当者よりご連絡いたします。\n\n' +
              '※このメールは自動でお送りしています。\n' + urgent +
              '※このメールに返信いただくと、担当者に届きます。\n\n' + footer
      });
    }

    return json_({ ok: true });
  } catch (err) {
    // エラー通知も連続では送らない（10分に1通まで）
    var cache = CacheService.getScriptCache();
    if (!cache.get('err_notified')) {
      cache.put('err_notified', '1', 600);
      MailApp.sendEmail(ADMIN_EMAIL, '【要確認】フォームの送信処理でエラー',
        String(err) + '\n\n' + String((e && e.parameter && e.parameter.payload) || '').slice(0, 5000));
    }
    return json_({ ok: false });
  }
}

// 最初に1回だけ手動で実行する：スプレッドシートの利用を許可し、タブと見出しを用意する
function setupSheet() {
  var sheet = getSheet_();
  console.log('準備ができました：' + sheet.getParent().getName() + ' ／ ' + sheet.getName());
}

// 記録用のタブを返す（なければ見出しつきで作る。ほかのタブには触れない）
function getSheet_() {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sheet = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, SHEET_HEADERS.length).setValues([SHEET_HEADERS]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// 1件を1行で追加する（同時に届いても行が重ならないように順番待ちする）
// 日時は日本時間の文字で渡す（Dateのまま渡すと、Apps Scriptのタイムゾーン設定しだいで時刻がずれるため）
function recordToSheet_(receivedAtText, texts) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getSheet_();
    sheet.appendRow([receivedAtText].concat(texts.map(asText_)));
    sheet.getRange(sheet.getLastRow(), 1).setNumberFormat('yyyy/mm/dd hh:mm');
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

// 必ず文字として入れる（電話番号の先頭の0が消えたり、「=」で始まる入力が数式になったりするのを防ぐ）
function asText_(v) {
  var s = String(v || '').slice(0, 45000); // 1セルの上限（5万文字）に収める
  return s ? "'" + s : '';
}

// 送信された項目から、見出しが一致する値を1行にして返す
function fieldValue_(p, label) {
  var hit = (p.fields || []).filter(function (f) { return f[0] === label; })[0];
  return hit ? oneLine_(hit[1]).slice(0, 200) : '';
}

// 新しい形式（payload）と、以前の形式（項目がそのまま届く）の両方に対応
function parsePayload_(e) {
  var prm = (e && e.parameter) || {};
  if (prm.payload) return JSON.parse(prm.payload);
  var labels = { name: 'お名前', company: '会社名・屋号', email: 'メールアドレス', tel: '電話番号',
    type: 'お問い合わせの種別', process: 'ご希望の加工', material: '材質', quantity: '数量（概算）',
    deadline: 'ご希望納期', message: 'お問い合わせ内容' };
  var fields = Object.keys(labels).map(function (k) { return [labels[k], prm[k] || '']; });
  return { formType: 'polishing', name: prm.name, email: prm.email, fields: fields };
}

// 添付ファイルを取り出す（種類・個数・大きさが決まりに合うものだけ。受け取れなかったものは note に書く）
function readFiles_(e) {
  var result = { blobs: [], note: '' };
  var raw = e && e.parameter && e.parameter.files;
  if (!raw) return result;
  var skipped = [], total = 0, list = [];
  try { list = JSON.parse(raw); } catch (parseErr) { skipped.push('（読み取れないデータ）'); }
  if (!Array.isArray(list)) list = [];
  list.forEach(function (f) {
    var name = oneLine_(f && f.name).replace(/[\\\/:*?"<>|]/g, '_').slice(-100) || '名前なし';
    var type = FILE_TYPES[(name.split('.').pop() || '').toLowerCase()];
    try {
      if (!type || result.blobs.length >= MAX_FILES) throw new Error('対象外');
      var bytes = Utilities.base64DecodeWebSafe(String(f.data || ''));
      if (!bytes.length || total + bytes.length > MAX_FILES_BYTES) throw new Error('大きさ');
      total += bytes.length;
      result.blobs.push(Utilities.newBlob(bytes, type, name));
    } catch (fileErr) {
      skipped.push(name);
    }
  });
  if (skipped.length) result.note = '\n\n※受け取れなかった添付ファイル：' + skipped.slice(0, 10).join('、');
  return result;
}

// 控えメールを送ってよいか（同じアドレスへの連続送信・全体の送信数・1日の上限を確認）
function canSendReply_(email) {
  if (MailApp.getRemainingDailyQuota() <= QUOTA_RESERVE) return false;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return false;
  try {
    var cache = CacheService.getScriptCache();
    var addrKey = 'r_' + Utilities.base64EncodeWebSafe(email.toLowerCase()).slice(0, 200);
    if (cache.get(addrKey)) return false;
    var hourKey = 'h_' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMddHH');
    var count = Number(cache.get(hourKey) || 0);
    if (count >= REPLY_PER_HOUR) return false;
    cache.put(hourKey, String(count + 1), 3600);
    cache.put(addrKey, '1', REPLY_INTERVAL_SEC);
    return true;
  } finally {
    lock.releaseLock();
  }
}

function oneLine_(s) { return String(s || '').replace(/[\r\n]+/g, ' ').trim(); }
function isEmail_(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s || ''); }
function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
