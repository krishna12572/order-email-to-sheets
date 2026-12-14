/**
 * Products.js — match product names in emails to the client's 商品マスタ (product master).
 *
 * Customers write the same product many ways (「ペーパータオル 業務用」「業務用ﾍﾟｰﾊﾟｰﾀｵﾙ」).
 * Each item is matched to one master row, which fills 商品コード / 単価 / 金額.
 *
 * Safe by design — a product is only matched automatically when there is no doubt:
 *  - exact:   same name or a registered alias (ignoring spaces, full/half width, case)
 *  - contains: the email's name contains exactly one master name/alias
 *             (「ゴミ袋 45L 10枚入」 contains 「ゴミ袋 45L」), longest wins only if unique
 *  Otherwise the row is 要確認 with the closest candidates shown, e.g. the email says
 *  only 「ゴミ袋」 and the master has both 45L and 70L.
 *
 * Pure functions are tested in Node: tests/ai.test.js (section "product master").
 */

/** Normalized form used for comparing names. */
function normalizeProductName(s) {
  return String(s || '').normalize('NFKC').toLowerCase()
    .replace(/[\s・･\/\\_「」『』【】\[\]()（）]/g, '');
}

/** rows: 2D array from the 商品マスタ sheet (without header) -> master entries. */
function buildProductMaster(rows) {
  var list = [];
  (rows || []).forEach(function (r) {
    var code = String(r[0] || '').trim();
    var name = String(r[1] || '').trim();
    if (!name) return;
    var aliases = String(r[2] || '').split(/[,、，\n]/).map(function (a) { return a.trim(); }).filter(String);
    var price = typeof r[3] === 'number' ? r[3] : parseFloat(String(r[3] || '').normalize('NFKC').replace(/[,¥￥円\s]/g, ''));
    var keys = [name].concat(aliases).map(normalizeProductName).filter(String);
    list.push({ code: code, name: name, price: isFinite(price) ? price : '', unit: String(r[4] || '').trim(), keys: keys });
  });
  return list;
}

/** Character-bigram similarity (0..1), for suggesting candidates only. */
function productSimilarity_(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  var grams = function (s) { var g = {}; for (var i = 0; i < s.length - 1; i++) { var k = s.substr(i, 2); g[k] = (g[k] || 0) + 1; } return g; };
  var ga = grams(a), gb = grams(b), inter = 0, na = 0, nb = 0, k;
  for (k in ga) { na += ga[k]; if (gb[k]) inter += Math.min(ga[k], gb[k]); }
  for (k in gb) nb += gb[k];
  return na + nb === 0 ? 0 : (2 * inter) / (na + nb);
}

/**
 * Returns { status: 'exact'|'contains'|'review'|'none', entry, candidates: [entry...] }.
 * 'exact' and 'contains' are safe automatic matches; 'review' means "probably one of these".
 */
function matchProduct(productName, master) {
  var p = normalizeProductName(productName);
  if (!p || !master || master.length === 0) return { status: 'none', entry: null, candidates: [] };

  var exact = master.filter(function (m) { return m.keys.indexOf(p) !== -1; });
  if (exact.length === 1) return { status: 'exact', entry: exact[0], candidates: [] };
  if (exact.length > 1) return { status: 'review', entry: null, candidates: exact.slice(0, 3) };

  // The email's name contains a master name: keep the longest key; it must be unique.
  var hits = [];
  master.forEach(function (m) {
    var best = 0;
    m.keys.forEach(function (k) { if (k.length >= 2 && p.indexOf(k) !== -1) best = Math.max(best, k.length); });
    if (best) hits.push({ entry: m, len: best });
  });
  if (hits.length) {
    hits.sort(function (a, b) { return b.len - a.len; });
    if (hits.length === 1 || hits[0].len > hits[1].len) {
      // Extra words must not be a different size/spec: 「ゴミ袋 70L」 must not match 「ゴミ袋」 alone
      // when the master also has 「ゴミ袋 70L」 (that case is exact) — and a different number is a different product.
      var rest = p.replace(hits[0].entry.keys.filter(function (k) { return p.indexOf(k) !== -1; })
        .sort(function (a, b) { return b.length - a.length; })[0], '');
      if (!/\d+(l|ml|kg|g|cm|mm|サイズ|号|インチ)/.test(rest)) return { status: 'contains', entry: hits[0].entry, candidates: [] };
    }
    return { status: 'review', entry: null, candidates: hits.slice(0, 3).map(function (h) { return h.entry; }) };
  }

  // A shorter name than the master ("ゴミ袋" vs "ゴミ袋 45L" / "ゴミ袋 70L"), or a near miss: suggest only.
  var scored = master.map(function (m) {
    var s = 0;
    m.keys.forEach(function (k) {
      var v = k.indexOf(p) !== -1 && p.length >= 2 ? 0.8 : productSimilarity_(p, k);
      if (v > s) s = v;
    });
    return { entry: m, score: s };
  }).filter(function (x) { return x.score >= 0.45; })
    .sort(function (a, b) { return b.score - a.score; });
  if (scored.length) return { status: 'review', entry: null, candidates: scored.slice(0, 3).map(function (x) { return x.entry; }) };
  return { status: 'none', entry: null, candidates: [] };
}

/**
 * Adds code / unit price / amount to each item of a parse result, and an issue when the
 * product cannot be matched safely. Returns the same result (mutated) for convenience.
 */
function applyProductMaster(result, master, reviewUnknown) {
  if (!master || master.length === 0) return result;
  result.items.forEach(function (it) {
    if (!it.product) return;
    var m = matchProduct(it.product, master);
    if (m.entry) {
      it.code = m.entry.code;
      it.price = m.entry.price;
      it.amount = (typeof it.quantity === 'number' && typeof m.entry.price === 'number') ? it.quantity * m.entry.price : '';
      if (m.status === 'contains') it.matchNote = '商品マスタ「' + m.entry.name + '」として照合';
    } else if (reviewUnknown) {
      it.issues.push(m.candidates.length
        ? '商品マスタと一致しません。候補：' + m.candidates.map(function (c) { return c.name + (c.code ? '（' + c.code + '）' : ''); }).join('、')
        : '商品マスタに該当する商品がありません');
    }
  });
  result.needsReview = result.issues.length > 0 || result.items.some(function (it) { return it.issues.length > 0; });
  return result;
}

/** Apps Script: reads the 商品マスタ tab (empty list if the tab is missing or empty). */
function loadProductMaster_(ss) {
  var sheet = ss.getSheetByName(CONFIG.SHEET_PRODUCTS);
  if (!sheet || sheet.getLastRow() < 2) return [];
  return buildProductMaster(sheet.getRange(2, 1, sheet.getLastRow() - 1, 5).getValues());
}
