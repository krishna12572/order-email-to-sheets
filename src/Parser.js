/**
 * Parser.js — rule-based extraction (no external AI).
 *
 * Reads one fixed-format order email (Japanese or English) and returns the
 * fields plus a list of problems. Pure functions only, so it runs both in
 * Google Apps Script and in Node (for local tests).
 */

// Field definitions: key, Japanese/English labels the email may use, required?
var FIELD_DEFS = [
  { key: 'company',      labels: ['会社名', '御社名', '貴社名', 'Company', 'Company Name'],                 required: true },
  { key: 'orderNo',      labels: ['注文番号', '発注番号', 'Order No', 'Order Number', 'PO Number', 'PO'],  required: true },
  { key: 'product',      labels: ['商品名', '品名', 'Product', 'Item'],                                     required: true },
  { key: 'quantity',     labels: ['数量', 'Quantity', 'Qty'],                                               required: true },
  { key: 'deliveryDate', labels: ['納期', '希望納期', '納品日', 'Delivery Date', 'Delivery'],               required: true }
];

// Japanese label for each field, used in "needs review" notes.
var FIELD_NAMES_JA = {
  company: '会社名', orderNo: '注文番号', product: '商品名', quantity: '数量', deliveryDate: '納期'
};

/** Convert full-width digits/letters/symbols to half-width and normalize spaces. */
function normalizeText(text) {
  if (!text) return '';
  return String(text)
    .replace(/[！-～]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
    .replace(/　/g, ' ')   // full-width space
    .replace(/\r\n?/g, '\n');
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Find "Label: value" on its own line. Accepts ':' '：' or '=' and optional brackets like 【会社名】. */
function extractField(body, labels) {
  for (var i = 0; i < labels.length; i++) {
    var label = escapeRegExp(labels[i]);
    var re = new RegExp('^[\\s\\[【■・-]*' + label + '[\\]】]?\\s*[:：=]\\s*(.+?)\\s*$', 'im');
    var m = body.match(re);
    if (m && m[1].trim() !== '') return m[1].trim();
  }
  return '';
}

/** Parse a quantity like "10", "1,200", "10個", "10 pcs". Returns integer or null. */
function parseQuantity(raw) {
  if (!raw) return null;
  var m = String(raw).replace(/,/g, '').match(/^\s*(\d+)\s*(個|点|箱|ケース|本|枚|pcs?|units?|boxes?)?\s*$/i);
  if (!m) return null;
  var n = parseInt(m[1], 10);
  return n > 0 ? n : null;
}

/**
 * Parse a date like "2027/01/15", "2027-1-5", "2027年1月15日", "Jan 15, 2027", "15 January 2027".
 * Returns "YYYY-MM-DD" or null. Ambiguous formats such as "01/02/2027" are rejected on purpose.
 */
function parseDate(raw) {
  if (!raw) return null;
  var s = String(raw).trim();
  var y, mo, d, m;

  if ((m = s.match(/^(\d{4})\s*[\/\-.年]\s*(\d{1,2})\s*[\/\-.月]\s*(\d{1,2})\s*日?$/))) {
    y = +m[1]; mo = +m[2]; d = +m[3];
  } else {
    var months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
    if ((m = s.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/))) {
      mo = months[m[1].toLowerCase()]; d = +m[2]; y = +m[3];
    } else if ((m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})$/))) {
      d = +m[1]; mo = months[m[2].toLowerCase()]; y = +m[3];
    } else {
      return null;
    }
  }
  if (!mo || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  var dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1) return null; // e.g. Feb 30
  return y + '-' + (mo < 10 ? '0' : '') + mo + '-' + (d < 10 ? '0' : '') + d;
}

/**
 * Main entry: parse one email body.
 * @return {{fields: Object, issues: string[], needsReview: boolean}}
 */
function parseOrderEmail(body) {
  var text = normalizeText(body);
  var fields = {};
  var issues = [];

  FIELD_DEFS.forEach(function (def) {
    fields[def.key] = extractField(text, def.labels);
    if (def.required && !fields[def.key]) issues.push(FIELD_NAMES_JA[def.key] + 'が見つかりません');
  });

  if (fields.quantity) {
    var q = parseQuantity(fields.quantity);
    if (q === null) issues.push('数量を読み取れません（' + fields.quantity + '）');
    else fields.quantity = q;
  }
  if (fields.deliveryDate) {
    var dd = parseDate(fields.deliveryDate);
    if (dd === null) issues.push('納期の日付形式を確認してください（' + fields.deliveryDate + '）');
    else fields.deliveryDate = dd;
  }

  return { fields: fields, issues: issues, needsReview: issues.length > 0 };
}

// Allow Node tests to import these functions (ignored by Apps Script).
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parseOrderEmail: parseOrderEmail, parseQuantity: parseQuantity, parseDate: parseDate, normalizeText: normalizeText };
}
