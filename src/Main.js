/**
 * Main.js — the scheduled job: Gmail -> spreadsheet.
 *
 * Safety design:
 *  - LockService: two runs never overlap.
 *  - The Gmail message ID is written in the same row as the order, in one write,
 *    so a crash can never leave a row without its ID (no duplicates on retry).
 *  - Message IDs already in the sheet are skipped.
 *  - Max N messages and ~4 minutes per run, below the 6-minute Apps Script limit.
 *  - Anything uncertain becomes "要確認", never guessed.
 *  - Columns are found by header name, so staff can reorder or add columns.
 *  - Last run / last success are shown in the 状態 tab; errors and silent stops are emailed.
 *  - Optional AI mode (Ai.js): only emails the rules cannot read go to the AI, and every AI
 *    answer is checked against the email by code. AI failures never stop the run.
 *  - Optional product master (Products.js): code / unit price / amount, unknown products -> 要確認.
 */

function processOrderEmails() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30 * 1000)) {
    Logger.log('Another run is in progress. Skipping.');
    return;
  }

  var start = Date.now();
  var props = PropertiesService.getScriptProperties();
  var ss, settings;
  var processed = 0, errors = 0, aiCalls = 0, aiAccepted = 0;
  var reviewItems = [];

  try {
    ss = getSpreadsheet_();
    settings = getSettings_(ss);
    setStatus_(ss, { '最終実行（開始）': now_() });

    var orders = ss.getSheetByName(CONFIG.SHEET_ORDERS) || ss.insertSheet(CONFIG.SHEET_ORDERS);
    var map = ensureHeader_(orders);
    var known = loadKnownIds_(orders, map);
    var labelDone = getOrCreateLabel_(CONFIG.LABEL_DONE);
    var labelReview = getOrCreateLabel_(CONFIG.LABEL_REVIEW);
    var me = Session.getEffectiveUser().getEmail().toLowerCase();
    var master = loadProductMaster_(ss);
    var newRows = [];

    try {
      // Gmail returns newest first; process oldest first so the original order is kept
      // and a later resend is the one flagged as a duplicate.
      var threads = GmailApp.search(settings.searchQuery, 0, 50).reverse();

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
          if (!shouldProcess_(msg, me)) continue;

          try {
            var attachmentBlobs = msg.getAttachments({ includeInlineImages: false });
            var attachments = attachmentBlobs.map(function (a) { return a.getName(); });
            var hasPdf = attachmentBlobs.some(function (a) { return a.getContentType() === 'application/pdf' || /\.pdf$/i.test(a.getName()); });
            var result = parseOrderEmail(msg.getPlainBody(), {
              subject: msg.getSubject(), attachments: attachments, receivedAt: msg.getDate()
            });
            result.method = 'ルール';

            // AI mode: only for what the rules could not read (see Ai.js).
            var route = aiRoute(result, { aiOn: settings.aiEnabled, pdfOn: settings.aiPdfEnabled, hasPdf: hasPdf });
            if (route) {
              if (aiCalls >= 8 || Date.now() - start > CONFIG.TIME_LIMIT_MS - 30000) {
                // Leave the rest for the next run rather than risk the 6-minute limit.
                break outer;
              }
              if (!aiTakeBudget_(settings)) {
                result.issues.push('本日のAI読み取り上限（' + settings.aiDailyLimit + '件）に達したため、AIを使用していません');
              } else {
                aiCalls++;
                try {
                  var raw = aiExtract_(msg, route, settings);
                  var ai = validateAiResult(raw, msg.getPlainBody(), { receivedAt: msg.getDate(), fromPdf: route === 'pdf' });
                  ai.method = route === 'pdf' ? 'AI（PDF）' : (ai.needsReview ? 'AI（要確認）' : 'AI（照合済み）');
                  if (!ai.needsReview) aiAccepted++;
                  result = ai;
                } catch (aiErr) {
                  result.issues.push('AI読み取りに失敗しました（ルールの結果のまま）：' + String(aiErr && aiErr.message || aiErr).slice(0, 120));
                  result.needsReview = true;
                  logError_(ss, id + '（AI）', aiErr);
                }
              }
            }

            applyProductMaster(result, master, settings.reviewUnknownProducts);

            // Same company + order number seen before (in an earlier email or earlier in this run)?
            var key = orderKey_(result.fields.company, result.fields.orderNo);
            if (key && known.orderKeys.has(key)) {
              result.issues.push('同じ注文番号が既に登録されています（重複の可能性）');
              result.needsReview = true;
            }

            buildRows_(msg, result).forEach(function (r) { newRows.push(r); });
            known.messageIds.add(id);
            if (key) known.orderKeys.add(key);

            if (result.needsReview) {
              threadNeedsReview = true;
              var all = result.issues.slice();
              result.items.forEach(function (it) { all = all.concat(it.issues); });
              reviewItems.push({ subject: msg.getSubject(), from: msg.getFrom(), issues: all });
            }
            threadTouched = true;
            processed++;
          } catch (err) {
            errors++;
            logError_(ss, id, err); // not recorded as processed, so it will be retried
          }
        }

        if (threadTouched) {
          threads[t].addLabel(labelDone);
          if (threadNeedsReview) threads[t].addLabel(labelReview);
        }
      }
    } finally {
      // Write all rows at once (faster, fewer quota calls, and ID + data land together).
      if (newRows.length > 0) writeRows_(orders, map, newRows);
    }

    if (reviewItems.length > 0) sendReviewSummary_(ss, settings, reviewItems);
    if (errors > 0) sendErrorAlert_(ss, settings, errors + '件のメールを処理できませんでした。詳細は「ログ」タブを確認してください。次回の実行で自動的に再試行します。');

    // Count of orders processed today (for the daily check).
    var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
    var count = props.getProperty('COUNT_DATE') === today ? +props.getProperty('COUNT_TODAY') : 0;
    props.setProperties({ COUNT_DATE: today, COUNT_TODAY: String(count + processed), LAST_SUCCESS: String(Date.now()) });

    if (aiCalls > 0) setStatus_(ss, { '前回のAI読み取り': aiCalls + '件（うち自動確定 ' + aiAccepted + '件）' });
    setStatus_(ss, {
      '最終成功': now_(),
      '前回の処理件数': processed,
      '前回の要確認件数': reviewItems.length,
      '前回のエラー件数': errors,
      '本日の処理件数': count + processed
    });
    Logger.log('Processed ' + processed + ' message(s), ' + reviewItems.length + ' need review, ' + errors + ' error(s).');
  } catch (fatal) {
    // The whole run failed (e.g. spreadsheet deleted, Gmail unavailable). Record and alert.
    Logger.log('Run failed: ' + fatal);
    try {
      if (ss) { logError_(ss, '(実行全体)', fatal); setStatus_(ss, { '前回のエラー': now_() + ' ' + fatal }); }
      sendErrorAlert_(ss, settings, '自動処理が失敗しました：' + fatal);
    } catch (ignored) { /* nothing more we can do */ }
    throw fatal;
  } finally {
    lock.releaseLock();
  }
}

/** Skip drafts, this tool's own notices, and replies the mailbox owner sent (they are not orders). */
function shouldProcess_(msg, me) {
  if (msg.isDraft()) return false;
  if (String(msg.getSubject()).indexOf(CONFIG.NOTICE_PREFIX) === 0) return false;
  var from = String(msg.getFrom()).toLowerCase();
  if (from.indexOf(me) !== -1 && !msg.isInInbox()) return false; // own sent reply
  return true;
}

/** One row per line item. Values keyed by header name. */
function buildRows_(msg, result) {
  var tz = Session.getScriptTimeZone();
  var f = result.fields;
  var total = result.items.length;
  return result.items.map(function (item, idx) {
    var issues = result.issues.concat(item.issues);
    return {
      '受信日時': Utilities.formatDate(msg.getDate(), tz, 'yyyy-MM-dd HH:mm'),
      'メールID': msg.getId(),
      '送信者': msg.getFrom(),
      '件名': msg.getSubject(),
      '会社名': f.company || '',
      '注文番号': f.orderNo || '',
      '明細': total > 1 ? (idx + 1) + '/' + total : '',
      '商品名': item.product,
      '商品コード': item.code || '',
      '数量': item.quantity === '' || item.quantity === undefined ? '' : item.quantity,
      '単価': item.price === undefined ? '' : item.price,
      '金額': item.amount === undefined ? '' : item.amount,
      '納期': f.deliveryDate || '',
      'ステータス': issues.length > 0 ? '要確認' : 'OK',
      '確認事項': issues.concat(result.notes.concat(item.matchNote ? [item.matchNote] : [])
        .map(function (n) { return '（参考）' + n; })).join(' / '),
      '読取方法': result.method || 'ルール',
      '処理日時': Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm')
    };
  });
}

function writeRows_(sheet, map, rowObjects) {
  var width = 0;
  Object.keys(map).forEach(function (k) { width = Math.max(width, map[k]); });
  var values = rowObjects.map(function (obj) {
    var row = [];
    for (var c = 0; c < width; c++) row.push('');
    Object.keys(obj).forEach(function (k) { if (map[k]) row[map[k] - 1] = obj[k]; });
    return row;
  });
  var startRow = sheet.getLastRow() + 1;
  // Plain-text format for the ID / order no. columns, so Sheets never turns an ID like "190e12..."
  // into a number (which would break duplicate detection).
  ['メールID', '注文番号', '商品コード'].forEach(function (h) {
    if (map[h]) sheet.getRange(startRow, map[h], values.length, 1).setNumberFormat('@');
  });
  ['単価', '金額'].forEach(function (h) {
    if (map[h]) sheet.getRange(startRow, map[h], values.length, 1).setNumberFormat('#,##0');
  });
  sheet.getRange(startRow, 1, values.length, width).setValues(values);
}

/**
 * Makes sure row 1 holds the headers and returns { headerName: columnNumber }.
 * - Row 1 empty -> write all headers.
 * - Row 1 holds data (header row deleted by mistake) -> insert a new row 1 with the headers.
 * - Row 1 is a header row with some headers missing/renamed -> add the missing ones at the end.
 * Data rows are never deleted or overwritten.
 */
function ensureHeader_(sheet) {
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var row1 = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  var isEmpty = row1.every(function (v) { return v === ''; });
  var present = row1.filter(function (v) { return ORDER_HEADERS.indexOf(v) !== -1; }).length;

  if (isEmpty || present === 0) {
    if (!isEmpty) sheet.insertRowBefore(1);
    sheet.getRange(1, 1, 1, ORDER_HEADERS.length).setValues([ORDER_HEADERS]);
    row1 = ORDER_HEADERS.slice();
  } else {
    var next = row1.length;
    while (next > 0 && row1[next - 1] === '') next--;
    ORDER_HEADERS.forEach(function (h) {
      if (row1.indexOf(h) === -1) {
        sheet.getRange(1, next + 1).setValue(h);
        row1[next] = h;
        next++;
      }
    });
  }
  sheet.getRange(1, 1, 1, row1.length).setFontWeight('bold').setBackground('#e8eef7');
  sheet.setFrozenRows(1);

  var map = {};
  row1.forEach(function (h, i) { if (ORDER_HEADERS.indexOf(h) !== -1 && !map[h]) map[h] = i + 1; });
  return map;
}

function loadKnownIds_(sheet, map) {
  var messageIds = new Set();
  var orderKeys = new Set();
  var last = sheet.getLastRow();
  if (last > 1) {
    var width = sheet.getLastColumn();
    var data = sheet.getRange(2, 1, last - 1, width).getValues();
    data.forEach(function (r) {
      var id = r[map['メールID'] - 1];
      if (id) messageIds.add(String(id));
      var key = orderKey_(r[map['会社名'] - 1], r[map['注文番号'] - 1]);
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

function sendReviewSummary_(ss, settings, items) {
  var lines = items.map(function (it, n) {
    return (n + 1) + '. ' + it.subject + '（' + it.from + '）\n   → ' + it.issues.join('\n   → ');
  });
  var body =
    '確認が必要な注文メールが ' + items.length + ' 件あります。\n\n' +
    lines.join('\n\n') + '\n\n' +
    'スプレッドシート：\n' + ss.getUrl() + '\n\n' +
    '確認が終わったら、ステータスを「確認済み」に変更してください。\n' +
    '※このメールは自動送信です。';
  MailApp.sendEmail(notifyTo_(settings), CONFIG.NOTICE_PREFIX + '要確認の注文 ' + items.length + ' 件', body);
}

/** Error notice, at most once every few hours (errors are retried on every run). */
function sendErrorAlert_(ss, settings, message) {
  var props = PropertiesService.getScriptProperties();
  var last = +(props.getProperty('LAST_ERROR_ALERT') || 0);
  if (Date.now() - last < CONFIG.ERROR_ALERT_INTERVAL_HOURS * 3600 * 1000) return;
  props.setProperty('LAST_ERROR_ALERT', String(Date.now()));
  var body = message + '\n\n' + (ss ? 'スプレッドシート：\n' + ss.getUrl() + '\n\n' : '') + '※このメールは自動送信です。';
  MailApp.sendEmail(notifyTo_(settings), CONFIG.NOTICE_PREFIX + 'エラーが発生しました', body);
}

/**
 * Daily health check (runs once a day, set up by setup()).
 * Emails a warning if automatic processing has stopped, or (on weekdays, if enabled)
 * if no order emails were processed today — silent failure is the most dangerous failure.
 */
function dailyCheck() {
  var ss = getSpreadsheet_();
  var settings = getSettings_(ss);
  var props = PropertiesService.getScriptProperties();
  var tz = Session.getScriptTimeZone();
  var problems = [];

  var triggerOn = ScriptApp.getProjectTriggers().some(function (tr) { return tr.getHandlerFunction() === 'processOrderEmails'; });
  if (!triggerOn) problems.push('自動実行が停止しています。setup を実行して再開してください。');

  var lastSuccess = +(props.getProperty('LAST_SUCCESS') || 0);
  if (Date.now() - lastSuccess > 60 * 60 * 1000) {
    problems.push('最後に正常に処理できたのは ' +
      (lastSuccess ? Utilities.formatDate(new Date(lastSuccess), tz, 'yyyy-MM-dd HH:mm') : '（記録なし）') +
      ' です。1時間以上処理が成功していません。');
  }

  var today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  var weekday = +Utilities.formatDate(new Date(), tz, 'u'); // 1 = Mon ... 7 = Sun
  var countToday = props.getProperty('COUNT_DATE') === today ? +props.getProperty('COUNT_TODAY') : 0;
  if (settings.noOrderAlert && weekday <= 5 && countToday === 0) {
    problems.push('本日は注文メールが 0 件でした。注文がなかっただけなら問題ありません。' +
      '注文があったはずの場合は、「設定」タブの検索条件を確認してください。');
  }

  setStatus_(ss, { '自動実行': triggerOn ? '有効' : '停止中', '最終チェック': now_() });
  if (problems.length > 0) {
    MailApp.sendEmail(notifyTo_(settings), CONFIG.NOTICE_PREFIX + '動作確認のお知らせ',
      problems.join('\n\n') + '\n\nスプレッドシート：\n' + ss.getUrl() + '\n\n※このメールは自動送信です。');
  }
}

/** Reads the 設定 tab; falls back to CONFIG defaults for empty cells. */
function getSettings_(ss) {
  var s = {
    searchQuery: CONFIG.SEARCH_QUERY, notifyEmail: CONFIG.NOTIFY_EMAIL, noOrderAlert: CONFIG.NO_ORDER_ALERT,
    aiEnabled: CONFIG.AI_ENABLED, aiPdfEnabled: CONFIG.AI_PDF_ENABLED, aiProvider: CONFIG.AI_PROVIDER, aiModel: '',
    aiDailyLimit: CONFIG.AI_DAILY_LIMIT, reviewUnknownProducts: CONFIG.REVIEW_UNKNOWN_PRODUCTS
  };
  var yes = function (v) { return /^(はい|yes|on|true|1)$/i.test(v); };
  var sheet = ss.getSheetByName(CONFIG.SHEET_SETTINGS);
  if (!sheet || sheet.getLastRow() < 2) return s;
  sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues().forEach(function (r) {
    var k = String(r[0]).trim(), v = String(r[1]).trim();
    if (v === '') return;
    if (k === '検索条件') s.searchQuery = v;
    else if (k === '通知先メール') s.notifyEmail = v;
    else if (k === '注文0件の日に通知') s.noOrderAlert = yes(v);
    else if (k === 'AI読み取り') s.aiEnabled = yes(v);
    else if (k === 'PDF注文書の読み取り') s.aiPdfEnabled = yes(v);
    else if (k === 'AIサービス') s.aiProvider = v;
    else if (k === 'AIモデル') s.aiModel = v;
    else if (k === 'AI上限（1日）' && +v >= 0) s.aiDailyLimit = +v;
    else if (k === 'マスタにない商品は要確認') s.reviewUnknownProducts = yes(v);
  });
  return s;
}

function notifyTo_(settings) {
  return (settings && settings.notifyEmail) || CONFIG.NOTIFY_EMAIL || Session.getEffectiveUser().getEmail();
}

/** Writes "label | value" pairs into the 状態 tab. */
function setStatus_(ss, values) {
  var sheet = ss.getSheetByName(CONFIG.SHEET_STATUS);
  if (!sheet) return;
  var last = sheet.getLastRow();
  var labels = last > 0 ? sheet.getRange(1, 1, last, 1).getValues().map(function (r) { return String(r[0]); }) : [];
  Object.keys(values).forEach(function (k) {
    var idx = labels.indexOf(k);
    if (idx === -1) { labels.push(k); idx = labels.length - 1; sheet.getRange(idx + 1, 1).setValue(k); }
    sheet.getRange(idx + 1, 2).setValue(values[k]);
  });
}

function now_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
}

function logError_(ss, messageId, err) {
  var log = ss.getSheetByName(CONFIG.SHEET_LOG) || ss.insertSheet(CONFIG.SHEET_LOG);
  log.appendRow([now_(), messageId, String(err && err.message || err)]);
}

function getSpreadsheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) throw new Error('SHEET_ID がありません。先に setup() を実行してください。');
  return SpreadsheetApp.openById(id);
}

function getOrCreateLabel_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}
