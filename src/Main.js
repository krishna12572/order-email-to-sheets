/**
 * Main.js — the scheduled job: Gmail → spreadsheet.
 *
 * Safety design:
 *  - LockService: two runs never overlap.
 *  - Message IDs already in the sheet are skipped, so retries never create duplicate rows.
 *  - A message is recorded only after its row is written; on error it is logged and retried next run.
 *  - Max N messages and ~4 minutes per run, below the 6-minute Apps Script limit.
 *  - Missing/invalid fields and repeated order numbers become "要確認", never guessed.
 */

function processOrderEmails() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30 * 1000)) {
    Logger.log('Another run is in progress. Skipping.');
    return;
  }

  var start = Date.now();
  var ss = getSpreadsheet_();
  var orders = ss.getSheetByName(CONFIG.SHEET_ORDERS) || ss.insertSheet(CONFIG.SHEET_ORDERS);
  ensureHeader_(orders); // repairs the header row if someone deleted or overwrote it
  var known = loadKnownIds_(orders); // { messageIds: Set, orderKeys: Set }
  var labelDone = getOrCreateLabel_(CONFIG.LABEL_DONE);
  var labelReview = getOrCreateLabel_(CONFIG.LABEL_REVIEW);

  var newRows = [];
  var reviewItems = [];
  var processed = 0;

  try {
    // Gmail returns newest first; process oldest first so the original order is kept
    // and a later resend is the one flagged as a duplicate.
    var threads = GmailApp.search(CONFIG.SEARCH_QUERY, 0, 50).reverse();

    outer:
    for (var t = 0; t < threads.length; t++) {
      var messages = threads[t].getMessages();
      var threadNeedsReview = false;
      var threadTouched = false;

      for (var i = 0; i < messages.length; i++) {
        if (processed >= CONFIG.MAX_MESSAGES_PER_RUN || Date.now() - start > CONFIG.TIME_LIMIT_MS) break outer;

        var msg = messages[i];
        var id = msg.getId();
        if (known.messageIds.has(id)) continue;

        try {
          var result = parseOrderEmail(msg.getPlainBody());

          // Same company + order number seen before (in an earlier email or earlier in this run)?
          // Different customers may both use "PO-1001", so the company name is part of the key.
          var key = orderKey_(result.fields.company, result.fields.orderNo);
          if (key && known.orderKeys.has(key)) {
            result.issues.push('同じ注文番号が既に登録されています（重複の可能性）');
            result.needsReview = true;
          }

          var row = buildRow_(msg, result);
          newRows.push(row);
          known.messageIds.add(id);
          if (key) known.orderKeys.add(key);
          if (result.needsReview) {
            threadNeedsReview = true;
            reviewItems.push({ subject: msg.getSubject(), from: msg.getFrom(), issues: result.issues });
          }
          threadTouched = true;
          processed++;
        } catch (err) {
          logError_(ss, id, err); // not recorded as processed, so it will be retried
        }
      }

      if (threadTouched) {
        threads[t].addLabel(labelDone);
        if (threadNeedsReview) threads[t].addLabel(labelReview);
      }
    }
  } finally {
    // Write all rows at once (faster and fewer quota calls).
    if (newRows.length > 0) {
      orders.getRange(orders.getLastRow() + 1, 1, newRows.length, ORDER_HEADERS.length).setValues(newRows);
      highlightReviewRows_(orders);
    }
    lock.releaseLock();
  }

  if (reviewItems.length > 0) sendReviewSummary_(ss, reviewItems);
  Logger.log('Processed ' + processed + ' message(s), ' + reviewItems.length + ' need review.');
}

function buildRow_(msg, result) {
  var f = result.fields;
  var tz = Session.getScriptTimeZone();
  return [
    Utilities.formatDate(msg.getDate(), tz, 'yyyy-MM-dd HH:mm'),
    msg.getId(),
    msg.getFrom(),
    msg.getSubject(),
    f.company || '',
    f.orderNo || '',
    f.product || '',
    f.quantity === '' || f.quantity === undefined ? '' : f.quantity,
    f.deliveryDate || '',
    result.needsReview ? '要確認' : 'OK',
    result.issues.join(' / '),
    Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm')
  ];
}

function loadKnownIds_(sheet) {
  var messageIds = new Set();
  var orderKeys = new Set();
  var last = sheet.getLastRow();
  if (last > 1) {
    var data = sheet.getRange(2, 1, last - 1, ORDER_HEADERS.length).getValues();
    var idIdx = ORDER_HEADERS.indexOf('メールID');
    var coIdx = ORDER_HEADERS.indexOf('会社名');
    var noIdx = ORDER_HEADERS.indexOf('注文番号');
    data.forEach(function (r) {
      if (r[idIdx]) messageIds.add(String(r[idIdx]));
      var key = orderKey_(r[coIdx], r[noIdx]);
      if (key) orderKeys.add(key);
    });
  }
  return { messageIds: messageIds, orderKeys: orderKeys };
}

/** "株式会社 サンプル" + "PO-1001" -> "株式会社サンプル|PO-1001". Empty order number -> '' (no check). */
function orderKey_(company, orderNo) {
  var no = String(orderNo || '').trim();
  if (!no) return '';
  var co = String(company || '').replace(/\s+/g, '').toLowerCase();
  return co + '|' + no;
}

/**
 * Makes sure row 1 is the header row.
 * - Row 1 empty -> write the headers.
 * - Row 1 holds data (header deleted by mistake) -> insert a new row 1 with the headers.
 * Data rows are never deleted or overwritten.
 */
function ensureHeader_(sheet) {
  var width = ORDER_HEADERS.length;
  var row1 = sheet.getLastRow() >= 1 ? sheet.getRange(1, 1, 1, width).getValues()[0] : [];
  var isHeader = row1.length === width && row1.every(function (v, i) { return String(v) === ORDER_HEADERS[i]; });
  if (isHeader) return;
  var isEmpty = row1.every(function (v) { return v === '' || v === null; });
  if (!isEmpty) sheet.insertRowBefore(1);
  sheet.getRange(1, 1, 1, width).setValues([ORDER_HEADERS])
    .setFontWeight('bold').setBackground('#e8eef7');
  sheet.setFrozenRows(1);
}

function highlightReviewRows_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return;
  var statusCol = ORDER_HEADERS.indexOf('ステータス') + 1;
  var statuses = sheet.getRange(2, statusCol, last - 1, 1).getValues();
  var colors = statuses.map(function (r) {
    var c = r[0] === '要確認' ? '#fff1a8' : null;
    return ORDER_HEADERS.map(function () { return c; });
  });
  sheet.getRange(2, 1, last - 1, ORDER_HEADERS.length).setBackgrounds(colors);
}

function sendReviewSummary_(ss, items) {
  var to = CONFIG.NOTIFY_EMAIL || Session.getEffectiveUser().getEmail();
  var lines = items.map(function (it, n) {
    return (n + 1) + '. ' + it.subject + '（' + it.from + '）\n   → ' + it.issues.join(' / ');
  });
  var body =
    '確認が必要な注文メールが ' + items.length + ' 件あります。\n\n' +
    lines.join('\n') + '\n\n' +
    'スプレッドシート：\n' + ss.getUrl() + '\n\n' +
    '※このメールは自動送信です。内容を確認のうえ、スプレッドシートを修正してください。';
  MailApp.sendEmail(to, '【要確認】注文メール ' + items.length + ' 件', body);
}

function logError_(ss, messageId, err) {
  var log = ss.getSheetByName(CONFIG.SHEET_LOG);
  var tz = Session.getScriptTimeZone();
  log.appendRow([Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm:ss'), messageId, String(err && err.message || err)]);
}

function getSpreadsheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) throw new Error('SHEET_ID がありません。先に setup() を実行してください。');
  return SpreadsheetApp.openById(id);
}

function getOrCreateLabel_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}
