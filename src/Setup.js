/**
 * Setup.js — run setup() once per installation.
 * Creates the spreadsheet (if needed), sheets, Gmail labels and the timed trigger.
 */

function setup() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SHEET_ID');
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.create('受注メール一覧（自動転記）');
  props.setProperty('SHEET_ID', ss.getId());

  // Orders sheet
  var orders = ss.getSheetByName(CONFIG.SHEET_ORDERS) || ss.insertSheet(CONFIG.SHEET_ORDERS);
  orders.getRange(1, 1, 1, ORDER_HEADERS.length).setValues([ORDER_HEADERS])
    .setFontWeight('bold').setBackground('#e8eef7');
  orders.setFrozenRows(1);
  // Warn (not block) if someone edits the header row; data rows stay editable.
  orders.getRange(1, 1, 1, ORDER_HEADERS.length).protect()
    .setDescription('ヘッダー行は編集しないでください').setWarningOnly(true);

  // Log sheet
  var log = ss.getSheetByName(CONFIG.SHEET_LOG) || ss.insertSheet(CONFIG.SHEET_LOG);
  log.getRange(1, 1, 1, 3).setValues([['日時', 'メールID', 'エラー内容']]).setFontWeight('bold');

  // Remove the default empty sheet if present
  var def = ss.getSheetByName('シート1') || ss.getSheetByName('Sheet1');
  if (def && ss.getSheets().length > 1) ss.deleteSheet(def);

  // Gmail labels
  getOrCreateLabel_(CONFIG.LABEL_DONE);
  getOrCreateLabel_(CONFIG.LABEL_REVIEW);

  // Timed trigger (remove old ones first so there is only one)
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    if (tr.getHandlerFunction() === 'processOrderEmails') ScriptApp.deleteTrigger(tr);
  });
  ScriptApp.newTrigger('processOrderEmails').timeBased().everyMinutes(CONFIG.TRIGGER_MINUTES).create();

  Logger.log('Setup done. Spreadsheet: ' + ss.getUrl());
}

/** Stop automatic processing (removes the trigger). */
function stopAutomation() {
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    if (tr.getHandlerFunction() === 'processOrderEmails') ScriptApp.deleteTrigger(tr);
  });
  Logger.log('Trigger removed.');
}
