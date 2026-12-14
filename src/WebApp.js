/**
 * Dashboard.js — a small web page for staff (Apps Script web app).
 * Shows today's orders, the 要確認 list with the reasons, and lets staff mark a row
 * 確認済み with one click. Deploy: Apps Script editor → デプロイ → 新しいデプロイ → ウェブアプリ.
 * The page reads and writes the same spreadsheet; the sheet stays the source of truth.
 */

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Dashboard')
    .setTitle('受注ダッシュボード')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Header name -> column number, read-only (does not repair or format the sheet). */
function readHeaderMap_(sheet) {
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var map = {};
  sheet.getRange(1, 1, 1, lastCol).getValues()[0].forEach(function (h, i) {
    h = String(h);
    if (h && !map[h]) map[h] = i + 1;
  });
  return map;
}

function toNumber_(v) {
  var n = parseFloat(String(v || '').replace(/[,¥￥円\s]/g, ''));
  return isFinite(n) ? n : 0;
}

/** Everything the page shows, in one call. */
function getDashboardData() {
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName(CONFIG.SHEET_ORDERS);
  var tz = Session.getScriptTimeZone();
  var today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  var weekAgo = Utilities.formatDate(new Date(Date.now() - 6 * 86400000), tz, 'yyyy-MM-dd');
  var monthAgo = Utilities.formatDate(new Date(Date.now() - 29 * 86400000), tz, 'yyyy-MM-dd');

  var rows = [];
  if (sheet && sheet.getLastRow() > 1) {
    var map = readHeaderMap_(sheet);
    var values = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getDisplayValues();
    var get = function (r, h) { return map[h] ? r[map[h] - 1] : ''; };
    values.forEach(function (r, i) {
      if (!get(r, 'メールID') && !get(r, '商品名')) return;
      rows.push({
        row: i + 2,
        receivedAt: get(r, '受信日時'), messageId: get(r, 'メールID'), detail: get(r, '明細'),
        from: get(r, '送信者'), subject: get(r, '件名'),
        company: get(r, '会社名'), orderNo: get(r, '注文番号'), product: get(r, '商品名'), code: get(r, '商品コード'),
        quantity: get(r, '数量'), price: get(r, '単価'), amount: get(r, '金額'), delivery: get(r, '納期'),
        status: get(r, 'ステータス'), notes: get(r, '確認事項'), method: get(r, '読取方法') || 'ルール'
      });
    });
  }

  var day = function (r) { return String(r.receivedAt).slice(0, 10); };
  var month = rows.filter(function (r) { return day(r) >= monthAgo; });
  var auto = month.filter(function (r) { return r.status === 'OK'; }).length;
  var stats = {
    today: rows.filter(function (r) { return day(r) === today; }).length,
    review: rows.filter(function (r) { return r.status === '要確認'; }).length,
    autoRate: month.length ? Math.round(100 * auto / month.length) : null,
    monthRows: month.length,
    weekAmount: rows.filter(function (r) { return day(r) >= weekAgo; })
      .reduce(function (sum, r) { return sum + toNumber_(r.amount); }, 0),
    aiRows: month.filter(function (r) { return /^AI/.test(r.method); }).length
  };

  var status = {};
  var st = ss.getSheetByName(CONFIG.SHEET_STATUS);
  if (st && st.getLastRow() > 0) {
    st.getRange(1, 1, st.getLastRow(), 2).getDisplayValues().forEach(function (r) { status[r[0]] = r[1]; });
  }

  var newestFirst = rows.slice().reverse();
  return {
    stats: stats,
    review: newestFirst.filter(function (r) { return r.status === '要確認'; }).slice(0, 200),
    recent: newestFirst.slice(0, 300),
    lastSuccess: status['最終成功'] || '',
    automation: status['自動実行'] || '',
    sheetUrl: ss.getUrl(),
    sheetGid: sheet ? sheet.getSheetId() : 0,
    now: Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm')
  };
}

/**
 * Marks one row 確認済み. The page sends the row number AND the email ID / 明細 it showed,
 * and the row is only changed if they still match (rows may have been sorted or deleted).
 */
function confirmOrder(row, messageId, detail) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = getSpreadsheet_().getSheetByName(CONFIG.SHEET_ORDERS);
    var map = readHeaderMap_(sheet);
    if (!map['ステータス'] || !map['メールID']) throw new Error('見出しが見つかりません');
    row = Number(row);
    if (!(row >= 2 && row <= sheet.getLastRow())) throw new Error('行が見つかりません。再読み込みしてください。');
    var r = sheet.getRange(row, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
    var sameDetail = !map['明細'] || String(r[map['明細'] - 1]) === String(detail || '');
    if (String(r[map['メールID'] - 1]) !== String(messageId) || !sameDetail) {
      throw new Error('シートの行が並べ替えられたようです。再読み込みしてください。');
    }
    sheet.getRange(row, map['ステータス']).setValue('確認済み');
    return true;
  } finally {
    lock.releaseLock();
  }
}
