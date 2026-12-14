/**
 * Parser.js — rule-based extraction (no external AI).
 *
 * Reads one order email (Japanese or English) and returns the order fields,
 * one entry per line item, and a list of problems. Anything uncertain is
 * reported as an issue ("要確認") instead of being guessed.
 *
 * Pure functions only, so it runs both in Google Apps Script and in Node (for local tests).
 */

// Order-level fields (one value per email).
var ORDER_FIELD_DEFS = [
  { key: 'company',      labels: ['会社名', '御社名', '貴社名', '発注元', 'Company Name', 'Company'] },
  { key: 'orderNo',      labels: ['注文番号', '発注番号', '注文No', '発注No', 'Order Number', 'Order No', 'PO Number', 'PO No', 'PO'] },
  { key: 'deliveryDate', labels: ['希望納期', '納品希望日', '納品日', '納期', 'Delivery Date', 'Delivery'] }
];

// Line-item fields (may appear several times, optionally numbered: 商品名1 / 数量1 ...).
var PRODUCT_LABELS  = ['商品名', '品名', '品番・品名', 'Product Name', 'Product', 'Item Name', 'Item'];
var QUANTITY_LABELS = ['数量', '個数', '注文数', 'Quantity', 'Qty'];

var FIELD_NAMES_JA = { company: '会社名', orderNo: '注文番号', deliveryDate: '納期', product: '商品名', quantity: '数量' };

var UNIT_PATTERN = '(?:個|点|箱|ケース|本|枚|袋|セット|台|冊|缶|パック|組|足|巻|ロール|束|kg|pcs?|units?|boxes?|cases?|sets?|packs?|bottles?|rolls?)';

/** Convert full-width digits/letters/symbols to half-width and normalize spaces/newlines. */
function normalizeText(text) {
  if (!text) return '';
  return String(text)
    .replace(/[！-～]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
    .replace(/　/g, ' ')
    .replace(/\r\n?/g, '\n');
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Builds a regex matching "Label: value" lines. Longest labels first so "Order No" wins over "PO". */
function labelLineRegex_(labels, allowNumber, flags) {
  var alt = labels.slice().sort(function (a, b) { return b.length - a.length; }).map(escapeRegExp).join('|');
  var num = allowNumber ? '\\s*(\\d{0,2})' : '()';
  return new RegExp('^[\\s\\[【■・●◆*-]*(?:' + alt + ')' + num + '[\\]】]?\\s*[:：=]\\s*(.*?)\\s*$', flags);
}

/** First "Label: value" for an order-level field. */
function extractField(body, labels) {
  var m = body.match(labelLineRegex_(labels, false, 'im'));
  return m ? m[2].trim() : '';
}

/** All "Label: value" (or "Label1: value") lines, in order. */
function extractAll_(body, labels) {
  var re = labelLineRegex_(labels, true, 'gim');
  var out = [], m;
  while ((m = re.exec(body)) !== null) {
    if (m[2].trim() !== '') out.push({ num: m[1] ? +m[1] : null, value: m[2].trim() });
  }
  return out;
}

/**
 * Removes quoted replies (">" lines, "On ... wrote:", Gmail/Outlook reply headers) and the
 * "-- " signature, so an old order quoted under a reply is not read again.
 * Forwarded emails are kept whole: the forwarded part usually IS the order.
 */
function cleanBody(text, subject) {
  var isForward = /^\s*(fwd?|転送)\s*[:：]/i.test(subject || '');
  var lines = text.split('\n');
  var kept = [];
  var hadQuote = false;

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var next = (lines[i + 1] || '');

    if (!isForward) {
      var replyHeader =
        /^\s*-{2,}\s*(original message|元のメッセージ)\s*-{2,}/i.test(line) ||
        /^\s*On .+wrote:\s*$/.test(line) ||
        (/^\s*On .+/.test(line) && /^\s*.*wrote:\s*$/.test(next) && line.length < 200) ||
        (/^\s*\d{4}年\d{1,2}月\d{1,2}日.*[:：]\s*$/.test(line) && /<[^>]+@[^>]+>|書きました|wrote/.test(line)) ||
        (/^\s*(From|差出人)\s*[:：]/.test(line) &&
          lines.slice(i + 1, i + 4).some(function (l) { return /^\s*(Sent|送信日時|Date|日付)\s*[:：]/.test(l); }));
      if (replyHeader) { hadQuote = true; break; }
      if (/^\s*>/.test(line)) { hadQuote = true; continue; }
    }
    if (/^-- ?$/.test(line)) break; // standard signature delimiter
    kept.push(line);
  }
  return { text: kept.join('\n'), hadQuote: hadQuote };
}

/** Parse a quantity like "10", "1,200", "10個", "10 pcs". Returns integer or null. */
function parseQuantity(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  var re = new RegExp('^\\s*(\\d+)\\s*' + UNIT_PATTERN + '?\\s*$', 'i');
  var m = String(raw).replace(/,/g, '').match(re);
  if (!m) return null;
  var n = parseInt(m[1], 10);
  return n > 0 ? n : null;
}

var MONTHS_EN = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
var ASAP_PATTERN = /(最短|即日|至急|早急|大至急|なるべく早|できるだけ早|出来るだけ早|ASAP|as soon as possible|urgent)/i;

function ymd_(y, mo, d) {
  if (!y || !mo || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  var dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1) return null; // e.g. Feb 30
  return y + '-' + (mo < 10 ? '0' : '') + mo + '-' + (d < 10 ? '0' : '') + d;
}

/**
 * Parse a delivery date. Returns { value: 'YYYY-MM-DD' | null, note: string, asap: boolean }.
 * Supported: 2027/01/15, 2027-1-5, 2027年1月15日, 令和9年1月15日, R9.1.15, Jan 15 2027, 15 January 2027,
 * and dates without a year (1/15, 1月15日, Jan 15) when a reference date (the email's date) is given.
 * Trailing weekdays "(水)" and words like 必着 / まで are ignored.
 * Ambiguous formats such as "01/02/2027" are rejected on purpose.
 */
function parseDateInfo(raw, refDate) {
  var res = { value: null, note: '', asap: false };
  if (!raw) return res;
  var s = String(raw).trim();
  if (ASAP_PATTERN.test(s)) { res.asap = true; return res; }

  s = s.replace(/\s*\((?:[月火水木金土日]|mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?\)\s*/ig, ' ')
       .replace(/\s*(必着|着|まで|迄|納品|頃|ごろ|中)\s*$/, '')
       .replace(/\s*\((?:[月火水木金土日]|mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?\)\s*$/i, '')
       .trim();

  var m, y, mo, d;
  if ((m = s.match(/^(\d{4})\s*[\/\-.年]\s*(\d{1,2})\s*[\/\-.月]\s*(\d{1,2})\s*日?$/))) {
    res.value = ymd_(+m[1], +m[2], +m[3]);
  } else if ((m = s.match(/^(?:令和|R)\s*(\d{1,2}|元)\s*[年.\/\-]\s*(\d{1,2})\s*[月.\/\-]\s*(\d{1,2})\s*日?$/i))) {
    var n = m[1] === '元' ? 1 : +m[1];
    res.value = ymd_(2018 + n, +m[2], +m[3]);
  } else if ((m = s.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/))) {
    res.value = ymd_(+m[3], MONTHS_EN[m[1].toLowerCase()], +m[2]);
  } else if ((m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})$/))) {
    res.value = ymd_(+m[3], MONTHS_EN[m[2].toLowerCase()], +m[1]);
  } else if ((m = s.match(/^(\d{1,2})\s*[\/月]\s*(\d{1,2})\s*日?$/)) ||
             (m = s.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?$/))) {
    // No year: infer from the email's date. A date more than 60 days in the past means next year.
    mo = /^\d/.test(m[1]) ? +m[1] : MONTHS_EN[m[1].toLowerCase()];
    d = +m[2];
    if (!refDate) return res;
    var ref = new Date(refDate);
    y = ref.getFullYear();
    var candidate = new Date(y, mo - 1, d);
    if (candidate.getTime() < ref.getTime() - 60 * 24 * 3600 * 1000) y += 1;
    res.value = ymd_(y, mo, d);
    if (res.value) res.note = '納期の年を推定しました（' + raw + ' → ' + res.value + '）';
  }
  return res;
}

/** Backward-compatible helper: returns 'YYYY-MM-DD' or null. */
function parseDate(raw, refDate) {
  return parseDateInfo(raw, refDate).value;
}

// Lines that look like "name : number" but are not items (contact details, totals, order fields).
var NOT_ITEM_NAME = /(\bTEL\b|電話|\bFAX\b|ファックス|〒|郵便|携帯|\bphone\b|\bmobile\b|\bzip\b|内線|合計|小計|総数|総計|^計$|\btotal\b|\bsubtotal\b|会社|注文|発注|納期|納品|番号|\bNo\.?$|\bID$|\bdate\b|\border\b|\bcompany\b|\bdelivery\b)/i;

/**
 * Finds list-style items such as:
 *   ・業務用ペーパータオル × 10箱      1. Glass Jar 1L x 60
 *   - Stainless Bottle: 100 pcs        ■ゴミ袋 45L 5袋
 */
function extractListItems_(body) {
  var items = [];
  items.unreadLines = 0;
  var bullet = '(?:[・\\-*•●■◆▪]|\\(?\\d{1,2}[.)．、）])';
  // After "×" any short unit is accepted (巻, ロール, ...): an unknown unit must never drop an item.
  var times = new RegExp('^\\s*' + bullet + '?\\s*(.+?)\\s*[×xX✕*]\\s*(\\d[\\d,]*)\\s*([^\\d\\s,、。]{0,10})\\s*$', 'i');
  var colon = new RegExp('^\\s*' + bullet + '\\s*(.+?)\\s*[:：]\\s*(\\d[\\d,]*)\\s*(' + UNIT_PATTERN + ')?\\s*$', 'i');
  var space = new RegExp('^\\s*' + bullet + '\\s*(.+?)\\s+(\\d[\\d,]*)\\s*(' + UNIT_PATTERN + ')\\s*$', 'i');

  body.split('\n').forEach(function (line) {
    var m = line.match(times) || line.match(colon) || line.match(space);
    if (!m) {
      // A bullet line with "× number" that we could not read: count it so the email gets flagged.
      if (/^\s*(?:[・\-*•●■◆▪]|\(?\d{1,2}[.)．、）])\s*\S.*[×xX✕*]\s*\d/.test(line)) items.unreadLines++;
      return;
    }
    var name = m[1].replace(/^[\s・\-*•●■◆▪]+/, '').trim();
    if (!name || name.length > 60 || /^\d+$/.test(name) || NOT_ITEM_NAME.test(name)) return;
    if (PRODUCT_LABELS.concat(QUANTITY_LABELS).some(function (l) { return l.toLowerCase() === name.toLowerCase(); })) return;
    items.push({ product: name, quantityRaw: m[2] });
  });
  return items;
}

/** Product cell says "see below / attached" instead of a real product. */
var REFERENCE_WORDS = /^(下記|以下|別紙|添付|後述|下記の通り|以下の通り|see below|below|see attached|attached|as attached)/i;

/**
 * Main entry: parse one email.
 * @param {string} body  plain-text body
 * @param {Object=} opts { subject: string, attachments: string[] (file names), receivedAt: Date }
 * @return {{fields: Object, items: Array<{product, quantity, issues}>, issues: string[], notes: string[], needsReview: boolean}}
 */
function parseOrderEmail(body, opts) {
  opts = opts || {};
  var subject = normalizeText(opts.subject || '');
  var cleaned = cleanBody(normalizeText(body), subject);
  var text = cleaned.text;
  var issues = [];
  var notes = [];
  var fields = {};

  // --- Email-level warnings ---------------------------------------------------
  if (/^\s*(re|返信)\s*[:：]/i.test(subject) || cleaned.hadQuote) {
    issues.push('返信メールです（引用部分は除外して読み取りました）：既存の注文と照合してください');
  }
  if (/(変更|訂正|修正|キャンセル|取消|取り消し|中止|cancel|change|revis|amend|correct)/i.test(subject) ||
      /(キャンセル(を|させて|します|いたします|願|お願)|取り?消し(を|させて|ます|願)|(変更|訂正)(を|して|させて|願|お願|いたします)|cancel (the|this|my|our) order|please cancel|please change|change the (quantity|delivery|order))/i.test(text)) {
    issues.push('変更・キャンセルの可能性があります：既存の注文を確認してください');
  }
  var files = (opts.attachments || []).filter(function (n) { return !/\.(png|jpe?g|gif|bmp|svg|webp)$/i.test(n); });
  if (files.length > 0) {
    issues.push('添付ファイルがあります（' + files.join(', ') + '）：添付内の注文内容は自動では読み取っていません');
  }

  // --- Order-level fields -----------------------------------------------------
  ORDER_FIELD_DEFS.forEach(function (def) {
    fields[def.key] = extractField(text, def.labels);
    if (!fields[def.key]) issues.push(FIELD_NAMES_JA[def.key] + 'が見つかりません');
  });

  if (fields.deliveryDate) {
    var di = parseDateInfo(fields.deliveryDate, opts.receivedAt);
    if (di.asap) issues.push('納期が日付で指定されていません（' + fields.deliveryDate + '）');
    else if (!di.value) issues.push('納期の日付形式を確認してください（' + fields.deliveryDate + '）');
    else {
      fields.deliveryDate = di.value;
      if (di.note) notes.push(di.note);
    }
  }

  // --- Line items -------------------------------------------------------------
  var products = extractAll_(text, PRODUCT_LABELS).filter(function (p) { return !REFERENCE_WORDS.test(p.value); });
  var quantities = extractAll_(text, QUANTITY_LABELS);
  var listItems = extractListItems_(text);
  if (listItems.unreadLines > 0) {
    issues.push('読み取れない明細行が' + listItems.unreadLines + '行あります：本文を確認してください');
  }
  var raw = [];

  if (products.length >= 2 || quantities.length >= 2) {
    var numbered = products.every(function (p) { return p.num !== null; }) &&
                   quantities.every(function (q) { return q.num !== null; });
    if (numbered) {
      var byNum = {};
      products.forEach(function (p) { (byNum[p.num] = byNum[p.num] || {}).product = p.value; });
      quantities.forEach(function (q) { (byNum[q.num] = byNum[q.num] || {}).quantityRaw = q.value; });
      Object.keys(byNum).sort(function (a, b) { return a - b; }).forEach(function (k) { raw.push(byNum[k]); });
    } else {
      for (var i = 0; i < Math.max(products.length, quantities.length); i++) {
        raw.push({ product: products[i] ? products[i].value : '', quantityRaw: quantities[i] ? quantities[i].value : '' });
      }
    }
    if (products.length !== quantities.length) {
      issues.push('商品名と数量の件数が一致しません（商品' + products.length + '件・数量' + quantities.length + '件）');
    }
  } else if (products.length === 1) {
    raw.push({ product: products[0].value, quantityRaw: quantities[0] ? quantities[0].value : '' });
    if (listItems.length >= 2) issues.push('ほかにも明細が書かれている可能性があります：本文を確認してください');
  } else if (listItems.length >= 1) {
    raw = listItems;
    if (quantities.length === 1) issues.push('数量の記載が明細と別にあります：本文を確認してください');
  } else {
    raw.push({ product: '', quantityRaw: quantities[0] ? quantities[0].value : '' });
  }

  var multi = raw.length > 1;
  var items = raw.map(function (r, idx) {
    var itemIssues = [];
    var prefix = multi ? '明細' + (idx + 1) + '：' : '';
    var q = '';
    if (!r.product) itemIssues.push(prefix + '商品名が見つかりません');
    if (!r.quantityRaw) itemIssues.push(prefix + '数量が見つかりません');
    else {
      q = parseQuantity(r.quantityRaw);
      if (q === null) { itemIssues.push(prefix + '数量を読み取れません（' + r.quantityRaw + '）'); q = ''; }
    }
    return { product: r.product || '', quantity: q, issues: itemIssues };
  });

  // For replies, change requests and attachment-only emails, "X が見つかりません" is expected noise:
  // keep only the main reason so staff see what actually matters.
  var mainReason = issues.some(function (i) { return /^(返信メール|変更・キャンセル|添付ファイル)/.test(i); });
  if (mainReason) {
    var notFound = function (i) { return /が見つかりません$/.test(i); };
    issues = issues.filter(function (i) { return !notFound(i); });
    items.forEach(function (it) { it.issues = it.issues.filter(function (i) { return !notFound(i); }); });
  }

  var needsReview = issues.length > 0 || items.some(function (it) { return it.issues.length > 0; });
  return { fields: fields, items: items, issues: issues, notes: notes, needsReview: needsReview };
}

// Allow Node tests to import these functions (ignored by Apps Script).
/**
 * Key for the duplicate-order check. The same order may be written differently
 * (by the customer, or by the AI): 「株式会社サンプル商事」「（株）サンプル商事」「サンプル商事」,
 * 「PO-1001」「ＰＯ１００１」. All give the same key. Returns '' without an order number.
 */
function normalizeOrderKey(company, orderNo) {
  var no = String(orderNo || '').normalize('NFKC').toUpperCase().replace(/[\s\-‐－―ー_#＃.]/g, '');
  if (!no) return '';
  var co = String(company || '').normalize('NFKC').toLowerCase()
    .replace(/株式会社|有限会社|合同会社|合資会社|合名会社|\(株\)|\(有\)|\(同\)|㈱|㈲/g, '')
    .replace(/\b(co|ltd|inc|corp|corporation|llc|limited|company)\b\.?/g, '')
    .replace(/[\s.,、。・()\[\]「」]/g, '');
  return co + '|' + no;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    parseOrderEmail: parseOrderEmail, parseQuantity: parseQuantity, parseDate: parseDate,
    parseDateInfo: parseDateInfo, normalizeText: normalizeText, cleanBody: cleanBody
  };
}
