/**
 * Setup.js — run setup() once per installation (safe to run again at any time).
 * Creates the spreadsheet (if needed), the 受注一覧 / 設定 / 商品マスタ / 状態 / ログ tabs,
 * Gmail labels, status colors and the two timed triggers.
 * Existing data and settings are never overwritten.
 */

function setup() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SHEET_ID');
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.create('受注メール一覧（自動転記）');
  props.setProperty('SHEET_ID', ss.getId());
  ss.setSpreadsheetTimeZone(Session.getScriptTimeZone());

  // Orders sheet
  var orders = ss.getSheetByName(CONFIG.SHEET_ORDERS) || ss.insertSheet(CONFIG.SHEET_ORDERS);
  var map = ensureHeader_(orders);
  applyStatusFormatting_(orders, map);

  // Settings sheet: missing rows are added, existing values (staff edits) are never changed.
  ensureSettings_(ss);

  // Product master (optional: leave empty to skip matching)
  ensureProductSheet_(ss);

  // Status sheet (written by the tool)
  var status = ss.getSheetByName(CONFIG.SHEET_STATUS) || ss.insertSheet(CONFIG.SHEET_STATUS);
  status.getRange(1, 1, 1, 2).setValues([['項目', '値']]).setFontWeight('bold').setBackground('#e8eef7');
  status.setColumnWidth(1, 180); status.setColumnWidth(2, 420);
  status.getRange(1, 1, 1, 2).protect().setDescription('ツールが自動で更新します').setWarningOnly(true);

  // Log sheet
  var log = ss.getSheetByName(CONFIG.SHEET_LOG) || ss.insertSheet(CONFIG.SHEET_LOG);
  if (log.getLastRow() === 0) log.getRange(1, 1, 1, 3).setValues([['日時', 'メールID', 'エラー内容']]).setFontWeight('bold');

  // Remove the default empty sheet if present
  var def = ss.getSheetByName('シート1') || ss.getSheetByName('Sheet1');
  if (def && ss.getSheets().length > 1 && def.getLastRow() === 0) ss.deleteSheet(def);

  // Gmail labels
  getOrCreateLabel_(CONFIG.LABEL_DONE);
  getOrCreateLabel_(CONFIG.LABEL_REVIEW);

  // Triggers (remove old ones first so there is exactly one of each)
  removeTriggers_();
  ScriptApp.newTrigger('processOrderEmails').timeBased().everyMinutes(CONFIG.TRIGGER_MINUTES).create();
  ScriptApp.newTrigger('dailyCheck').timeBased().atHour(CONFIG.DAILY_CHECK_HOUR).everyDays(1)
    .inTimezone(Session.getScriptTimeZone()).create();

  setStatus_(ss, { '自動実行': '有効', 'セットアップ': now_() });
  Logger.log('Setup done. Spreadsheet: ' + ss.getUrl());
}

var SETTING_ROWS = [
  ['検索条件', CONFIG.SEARCH_QUERY, '注文メールを探すGmailの検索条件（例：from:@example.co.jp subject:注文）'],
  ['通知先メール', CONFIG.NOTIFY_EMAIL, '要確認・エラーのお知らせの送り先。空欄の場合はこのツールの所有者'],
  ['注文0件の日に通知', CONFIG.NO_ORDER_ALERT ? 'はい' : 'いいえ', '平日に注文メールが1件もない場合、夕方にお知らせします（はい／いいえ）'],
  ['マスタにない商品は要確認', CONFIG.REVIEW_UNKNOWN_PRODUCTS ? 'はい' : 'いいえ', '「商品マスタ」タブに登録がある場合、該当しない商品を要確認にします（はい／いいえ）'],
  ['AI読み取り', CONFIG.AI_ENABLED ? 'はい' : 'いいえ', '文章で書かれた注文など、ルールで読めないメールだけをAI（Gemini または Claude）で読み取り、本文と照合します。メール本文が選択したAIのAPIに送信されます（Geminiの実データには課金を有効にしたキーを使用）。APIキーの設定が必要です（はい／いいえ）'],
  ['PDF注文書の読み取り', CONFIG.AI_PDF_ENABLED ? 'はい' : 'いいえ', '添付PDFの注文書をAIで読み取ります。読み取った行は必ず「要確認」になります（はい／いいえ）'],
  ['AIサービス', CONFIG.AI_PROVIDER, 'Gemini または Claude。キーはスクリプト プロパティに GEMINI_API_KEY または ANTHROPIC_API_KEY として保存'],
  ['AIモデル', '', '空欄で標準モデル（Gemini: ' + CONFIG.AI_MODEL + ' / Claude: ' + CONFIG.AI_MODEL_CLAUDE + '）。変更する場合のみモデル名を入力'],
  ['AI上限（1日）', CONFIG.AI_DAILY_LIMIT, '1日にAIで読み取る最大件数（費用の上限管理）']
];

function ensureSettings_(ss) {
  var st = ss.getSheetByName(CONFIG.SHEET_SETTINGS);
  if (!st) {
    st = ss.insertSheet(CONFIG.SHEET_SETTINGS);
    st.getRange(1, 1, 1, 3).setValues([['項目', '値', '説明']]).setFontWeight('bold').setBackground('#e8eef7');
    st.setColumnWidth(1, 180); st.setColumnWidth(2, 360); st.setColumnWidth(3, 620);
  }
  var last = st.getLastRow();
  var keys = last > 1 ? st.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return String(r[0]).trim(); }) : [];
  var yesNo = SpreadsheetApp.newDataValidation().requireValueInList(['はい', 'いいえ'], true).build();
  SETTING_ROWS.forEach(function (row) {
    var idx = keys.indexOf(row[0]);
    var r;
    if (idx === -1) {
      r = st.getLastRow() + 1;
      st.getRange(r, 1, 1, 3).setValues([row]);
      keys.push(row[0]);
    } else {
      r = idx + 2;
    }
    if (row[1] === 'はい' || row[1] === 'いいえ') st.getRange(r, 2).setDataValidation(yesNo);
    if (row[0] === 'AIサービス') st.getRange(r, 2).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['Gemini', 'Claude'], true).build());
  });
  st.getRange(2, 3, Math.max(st.getLastRow() - 1, 1), 1).setWrap(true);
}

function ensureProductSheet_(ss) {
  if (ss.getSheetByName(CONFIG.SHEET_PRODUCTS)) return;
  var sh = ss.insertSheet(CONFIG.SHEET_PRODUCTS);
  sh.getRange(1, 1, 1, PRODUCT_HEADERS.length).setValues([PRODUCT_HEADERS]).setFontWeight('bold').setBackground('#e8eef7');
  sh.setFrozenRows(1);
  sh.setColumnWidth(1, 110); sh.setColumnWidth(2, 260); sh.setColumnWidth(3, 320); sh.setColumnWidth(4, 90); sh.setColumnWidth(5, 70);
  sh.getRange('A:A').setNumberFormat('@');
  sh.getRange('D:D').setNumberFormat('#,##0');
  sh.getRange(1, 3).setNote('お客様の書き方の違いを登録します。例：ペーパータオル, ペーパータオル 業務用');
}

/** Demo only: fills the 商品マスタ tab with the fictional products used in the sample emails. */
function loadSampleProducts() {
  var ss = getSpreadsheet_();
  ensureProductSheet_(ss);
  var sh = ss.getSheetByName(CONFIG.SHEET_PRODUCTS);
  if (sh.getLastRow() > 1) { Logger.log('商品マスタには既にデータがあります。変更しませんでした。'); return; }
  var rows = SAMPLE_PRODUCTS;
  sh.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
  Logger.log('サンプル商品を ' + rows.length + ' 件登録しました。');
}

/**
 * Status column: dropdown (OK / 要確認 / 確認済み) and colors that update instantly
 * when staff change the status (yellow = 要確認, green = 確認済み).
 */
function applyStatusFormatting_(sheet, map) {
  var col = map['ステータス'];
  if (!col) return;
  var rows = Math.max(sheet.getMaxRows() - 1, 1);
  sheet.getRange(2, col, rows, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(STATUS_VALUES, true).setAllowInvalid(true).build());

  var letter = columnLetter_(col);
  var width = sheet.getMaxColumns();
  var area = sheet.getRange(2, 1, rows, width);
  var ours = [
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$' + letter + '2="要確認"')
      .setBackground('#fff1a8').setRanges([area]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$' + letter + '2="確認済み"')
      .setBackground('#d9f2d9').setRanges([area]).build()
  ];
  // Keep any rules the client added themselves; replace only ours.
  var others = sheet.getConditionalFormatRules().filter(function (r) {
    var c = r.getBooleanCondition();
    var f = c && c.getCriteriaValues && c.getCriteriaValues()[0];
    return !(typeof f === 'string' && (f.indexOf('"要確認"') !== -1 || f.indexOf('"確認済み"') !== -1));
  });
  sheet.setConditionalFormatRules(others.concat(ours));
}

function columnLetter_(n) {
  var s = '';
  while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function removeTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    var h = tr.getHandlerFunction();
    if (h === 'processOrderEmails' || h === 'dailyCheck') ScriptApp.deleteTrigger(tr);
  });
}

/** Stop automatic processing (removes both triggers). Run setup() to start again. */
function stopAutomation() {
  removeTriggers_();
  try { setStatus_(getSpreadsheet_(), { '自動実行': '停止中' }); } catch (e) { /* sheet may not exist */ }
  Logger.log('Triggers removed.');
}
