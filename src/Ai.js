/**
 * Ai.js — optional AI mode (Gemini API).
 *
 * Same design as the benchmark (bench/README.md: 74% -> 93% automated, 0 silent errors):
 *  1. Rules first. Only emails the rules could not read go to the AI.
 *     Replies, change/cancel requests and duplicates always stay with a human.
 *  2. The AI copies values exactly as written (it never converts or guesses).
 *  3. Tested code converts dates and checks every value against the email
 *     ("grounding"): a product name the email does not contain, a cut-off name or a
 *     quantity that is not the number written next to the product -> 要確認.
 *  4. PDF order forms: the AI reads the PDF, but the row is always 要確認
 *     (the code cannot check a PDF), so staff only compare instead of typing.
 *
 * Pure functions (prompt, validation, grounding) are tested in Node: tests/ai.test.js.
 * Apps Script-only functions (UrlFetchApp) are at the bottom.
 */

var AI_REVIEW_REASONS = ['none', 'missing_quantity', 'unclear_date', 'change_or_cancel', 'other'];

var AI_SYSTEM_PROMPT =
  'あなたは受注メールから注文情報を書き出すアシスタントです。\n' +
  '- 本文（または添付PDFの注文書）に書かれている文字をそのまま書き出し、推測で補ったり変換したりしない。\n' +
  '- delivery_date_text には、納期として書かれている文字列をそのまま入れる（例:「令和9年3月20日」「4 Feb 2027」「来週の金曜日」）。書かれていなければ null。\n' +
  '- items には注文された商品だけを入れる。product は書かれている商品名をサイズ・容量まで省略せずにそのまま入れる。quantity は数字のみ（単位は不要）。数量が書かれていなければ null。\n' +
  '- review_reason は次のどれか1つ: none（通常の注文）/ missing_quantity（数量がない商品がある）/ ' +
  'unclear_date（納期が相対表現・年がない・月日の順が不明）/ change_or_cancel（既存注文の変更・キャンセル依頼）/ other（その他、人の確認が必要）\n' +
  '- 出力はJSONのみ。';

var AI_FEW_SHOT_USER = '受信日: 2026-12-09\n件名: 注文\n\n本文:\n株式会社テスト商事の佐藤です。A4コピー用紙を20箱、令和9年1月15日までにお願いします。注文番号はPO-1111です。';
var AI_FEW_SHOT_ANSWER = JSON.stringify({
  company: '株式会社テスト商事', order_no: 'PO-1111', delivery_date_text: '令和9年1月15日',
  items: [{ product: 'A4コピー用紙', quantity: 20 }], review_reason: 'none'
});

// Gemini responseSchema (OpenAPI subset).
var AI_SCHEMA = {
  type: 'OBJECT',
  properties: {
    company: { type: 'STRING', nullable: true },
    order_no: { type: 'STRING', nullable: true },
    delivery_date_text: { type: 'STRING', nullable: true },
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { product: { type: 'STRING' }, quantity: { type: 'INTEGER', nullable: true } },
        required: ['product', 'quantity']
      }
    },
    review_reason: { type: 'STRING', enum: AI_REVIEW_REASONS }
  },
  required: ['company', 'order_no', 'delivery_date_text', 'items', 'review_reason']
};

// Rule issues that mean "a human must look at this" — never handed to the AI to resolve.
var AI_KEEP_WITH_HUMAN = /^(返信メール|変更・キャンセル|同じ注文番号)/;
var AI_ATTACHMENT_ISSUE = /^添付ファイル/;

/**
 * Should this email go to the AI, and how?
 * Returns 'text', 'pdf' or '' (no AI).
 */
function aiRoute(ruleResult, opts) {
  opts = opts || {};
  if (!opts.aiOn) return '';
  var all = ruleResult.issues.slice();
  ruleResult.items.forEach(function (it) { all = all.concat(it.issues); });
  if (all.some(function (x) { return AI_KEEP_WITH_HUMAN.test(x); })) return '';
  if (opts.hasPdf && opts.pdfOn) return 'pdf';
  if (!ruleResult.needsReview) return '';
  if (all.some(function (x) { return AI_ATTACHMENT_ISSUE.test(x); })) return ''; // attachment, PDF mode off
  return 'text';
}

/** The user message sent to the model. */
function aiUserText(subject, receivedYmd, body, withPdf) {
  return '受信日: ' + receivedYmd + '\n件名: ' + (subject || '') + '\n\n本文:\n' + (body || '') +
    (withPdf ? '\n\n（添付PDFの注文書があります。注文内容はPDFから読み取ってください）' : '');
}

// ---------------------------------------------------------------- validation (pure)

// Numbers that are part of a size or spec, not a quantity: "100サイズ", "205ml", "1L", "45L".
var AI_SPEC_SUFFIX = '(?:サイズ|ml|l|cm|mm|kg|g|号|インチ|w|v|%)';
var AI_JA_UNITS = '(?:個|点|箱|ケース|本|枚|袋|セット|台|冊|缶|パック|組|足|巻|ロール|束)';

/** NFKC + lowercase + no spaces + no thousands commas: 「段ボール 100サイズ」 == 「段ボール100サイズ」, 1,200 == 1200. */
function aiFlat_(text) {
  var t = String(text || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  return t.replace(/(\d),(?=\d{3})/g, '$1');
}

/** "500", 500, "500箱" -> 500. Anything else -> null. */
function aiToInt_(q) {
  if (typeof q === 'boolean' || q === null || q === undefined) return null;
  if (typeof q === 'number') return Number.isInteger(q) && q > 0 ? q : null;
  var m = String(q).normalize('NFKC').match(/^\s*([0-9,]+)\s*\D{0,6}\s*$/);
  if (!m) return null;
  var n = parseInt(m[1].replace(/,/g, ''), 10);
  return n > 0 ? n : null;
}

/** First number in text that is not a size/spec (skips 100サイズ, 205ml, 1L). */
function aiFirstQuantity_(text) {
  var re = /(\d+)/g, m;
  var spec = new RegExp('^' + AI_SPEC_SUFFIX);
  while ((m = re.exec(text))) {
    if (m.index > 0 && /\d/.test(text[m.index - 1])) continue;
    if (!spec.test(text.slice(m.index + m[1].length))) return parseInt(m[1], 10);
  }
  return null;
}

/** Wherever the product is written: the first real number after it (Japanese / labeled style),
 *  or the number right before it (English: "send us 1200 Glass Jar 1L"), must equal qty. */
function aiQuantityMatches_(bodyFlat, productFlat, qty) {
  var start = 0;
  while (true) {
    var i = bodyFlat.indexOf(productFlat, start);
    if (i < 0) return false;
    var after = bodyFlat.slice(i + productFlat.length, i + productFlat.length + 40);
    var before = bodyFlat.slice(Math.max(0, i - 15), i);
    if (aiFirstQuantity_(after) === qty) return true;
    var m = before.match(/(?:^|[^0-9])([0-9]+)(?:pcs|units?|boxes?|x|×)?$/);
    if (m && parseInt(m[1], 10) === qty) return true;
    start = i + 1;
  }
}

/** Checks that what the AI returned is really written in the email. Returns Japanese messages. */
function aiGroundingProblems(body, items) {
  var problems = [];
  var b = aiFlat_(body);
  var cutOff = new RegExp('^[0-9]+' + AI_SPEC_SUFFIX);
  items.forEach(function (it) {
    var pf = aiFlat_(it.product);
    if (!pf || b.indexOf(pf) === -1) {
      problems.push('AIが読み取った商品名が本文に見つかりません（' + it.product + '）');
      return;
    }
    var positions = [], k = b.indexOf(pf);
    while (k !== -1) { positions.push(k); k = b.indexOf(pf, k + 1); }
    if (positions.every(function (p) { return cutOff.test(b.slice(p + pf.length)); })) {
      problems.push('商品名が途中で切れている可能性があります（' + it.product + '）');
    }
    if (it.quantity !== null && !aiQuantityMatches_(b, pf, it.quantity)) {
      problems.push('数量 ' + it.quantity + ' が本文の記載と一致しません（' + it.product + '）');
    }
  });
  var jaQty = String(body || '').normalize('NFKC').match(new RegExp('(?:^|[^0-9])[0-9][0-9,]*' + AI_JA_UNITS, 'g')) || [];
  if (jaQty.length > items.length) {
    problems.push('本文には数量が' + jaQty.length + '件ありますが、読み取れた明細は' + items.length + '件です');
  }
  return problems;
}

/** Removes words around a date the AI may copy too ("までに", "納品希望"). */
function aiCleanDateText_(text) {
  return normalizeText(text || '').replace(/(までにお願い.*|までに|までで|納品希望|頃)$/, '').trim();
}

/**
 * Never trust the model's JSON blindly: check every field and flag anything off.
 * Returns the same shape as parseOrderEmail(), so the rest of the tool treats it the same way.
 * opts: { receivedAt, fromPdf }
 */
function validateAiResult(raw, body, opts) {
  opts = opts || {};
  var issues = [], notes = [], items = [];
  raw = raw || {};

  (Array.isArray(raw.items) ? raw.items : []).forEach(function (it) {
    var name = String((it && it.product) || '').trim();
    if (!name || /^(needs_review|review_reason|items|null|none)$/i.test(name)) return;
    var q = aiToInt_(it.quantity);
    items.push({ product: name, quantity: q === null ? '' : q, issues: q === null ? ['数量が見つかりません'] : [] });
  });
  if (items.length === 0) {
    issues.push('AIでも商品を読み取れませんでした');
    items.push({ product: '', quantity: '', issues: [] });
  }

  var company = raw.company ? String(raw.company).trim() : '';
  var orderNo = raw.order_no ? String(raw.order_no).trim() : '';
  if (!company) issues.push('会社名が見つかりません');
  if (!orderNo) issues.push('注文番号が見つかりません');

  var dateText = raw.delivery_date_text ? String(raw.delivery_date_text).trim() : '';
  var deliveryDate = '';
  if (!dateText) {
    issues.push('納期が見つかりません');
  } else {
    var di = parseDateInfo(aiCleanDateText_(dateText), opts.receivedAt);
    if (di.asap) issues.push('納期が日付で指定されていません（' + dateText + '）');
    else if (!di.value) issues.push('納期の日付形式を確認してください（' + dateText + '）');
    else { deliveryDate = di.value; if (di.note) notes.push(di.note); }
    if (!deliveryDate) deliveryDate = dateText;
  }

  var reason = AI_REVIEW_REASONS.indexOf(raw.review_reason) !== -1 ? raw.review_reason : 'other';
  if (reason === 'change_or_cancel') issues.push('変更・キャンセルの可能性があります：既存の注文を確認してください');
  else if (reason === 'unclear_date' && deliveryDate && /^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)) issues.push('AIが納期をあいまいと判断しました（' + dateText + '）');
  else if (reason === 'other') issues.push('AIが人の確認が必要と判断しました');
  // missing_quantity is already flagged per item.

  if (opts.fromPdf) {
    issues.push('PDFの注文書からAIで読み取りました：原本と照合してください');
  } else {
    var real = items.filter(function (it) { return it.product; })
      .map(function (it) { return { product: it.product, quantity: it.quantity === '' ? null : it.quantity }; });
    if (real.length) issues = issues.concat(aiGroundingProblems(body, real));
  }

  var needsReview = issues.length > 0 || items.some(function (it) { return it.issues.length > 0; });
  return {
    fields: { company: company, orderNo: orderNo, deliveryDate: deliveryDate },
    items: items, issues: issues, notes: notes, needsReview: needsReview
  };
}

/** Pulls the JSON object out of a Gemini response (tolerates ```json fences). */
function aiParseResponse(resp) {
  var cand = resp && resp.candidates && resp.candidates[0];
  var parts = (cand && cand.content && cand.content.parts) || [];
  var text = parts.map(function (p) { return p.text || ''; }).join('').trim();
  if (!text) throw new Error('AIの応答が空です' + (cand && cand.finishReason ? '（' + cand.finishReason + '）' : ''));
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  var start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('AIの応答がJSONではありません');
  return JSON.parse(text.slice(start, end + 1));
}

// ---------------------------------------------------------------- Apps Script only

/** Which AI service and model to use, from the 設定 tab. */
function aiProvider_(settings) {
  var claude = /^claude$/i.test(String(settings.aiProvider || '').trim());
  var model = String(settings.aiModel || '').trim();
  if (claude) return { name: 'claude', key: 'ANTHROPIC_API_KEY', model: /^claude/i.test(model) ? model : CONFIG.AI_MODEL_CLAUDE };
  return { name: 'gemini', key: 'GEMINI_API_KEY', model: /^gemini/i.test(model) ? model : CONFIG.AI_MODEL };
}

function aiApiKey_(provider) {
  var key = PropertiesService.getScriptProperties().getProperty(provider.key);
  if (!key) throw new Error(provider.key + ' が未設定です（プロジェクトの設定 → スクリプト プロパティ）');
  return key;
}

/** Calls the AI for one email. mode: 'text' or 'pdf'. Returns the raw JSON object. */
function aiExtract_(msg, mode, settings) {
  var provider = aiProvider_(settings);
  var apiKey = aiApiKey_(provider);
  var tz = Session.getScriptTimeZone();
  var userText = aiUserText(msg.getSubject(), Utilities.formatDate(msg.getDate(), tz, 'yyyy-MM-dd'), msg.getPlainBody(), mode === 'pdf');
  var pdfs = [];
  if (mode === 'pdf') {
    msg.getAttachments({ includeInlineImages: false }).forEach(function (a) {
      if (pdfs.length >= 2) return;
      var isPdf = a.getContentType() === 'application/pdf' || /\.pdf$/i.test(a.getName());
      if (isPdf && a.getSize() <= CONFIG.AI_MAX_PDF_BYTES) pdfs.push(Utilities.base64Encode(a.getBytes()));
    });
    if (pdfs.length === 0) throw new Error('読み取れるPDFがありません（サイズ上限 ' + Math.round(CONFIG.AI_MAX_PDF_BYTES / 1048576) + 'MB）');
  }
  return provider.name === 'claude'
    ? callClaude_(userText, pdfs, apiKey, provider.model)
    : callGemini_([{ text: userText }].concat(pdfs.map(function (d) {
        return { inlineData: { mimeType: 'application/pdf', data: d } };
      })), apiKey, provider.model);
}

function callGemini_(parts, apiKey, model) {
  var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
  var payload = {
    systemInstruction: { parts: [{ text: AI_SYSTEM_PROMPT }] },
    contents: [
      { role: 'user', parts: [{ text: AI_FEW_SHOT_USER }] },
      { role: 'model', parts: [{ text: AI_FEW_SHOT_ANSWER }] },
      { role: 'user', parts: parts }
    ],
    generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: AI_SCHEMA }
  };
  var res = geminiFetch_(url, apiKey, payload);
  if (res.code === 400 && /schema/i.test(res.text)) {
    // Fallback if this model/API version rejects the schema format: JSON mode + the prompt's instructions.
    delete payload.generationConfig.responseSchema;
    res = geminiFetch_(url, apiKey, payload);
  }
  if (res.code !== 200) throw new Error('Gemini API エラー ' + res.code + '：' + res.text.slice(0, 300));
  return aiParseResponse(JSON.parse(res.text));
}

function geminiFetch_(url, apiKey, payload) {
  for (var attempt = 0; attempt < 3; attempt++) {
    var r = UrlFetchApp.fetch(url, {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-goog-api-key': apiKey }, payload: JSON.stringify(payload)
    });
    var code = r.getResponseCode();
    if (code !== 429 && code < 500) return { code: code, text: r.getContentText() };
    Utilities.sleep(2000 * (attempt + 1)); // rate limit / server error: wait and retry
  }
  return { code: code, text: r.getContentText() };
}

// ---- Claude (Anthropic API). Structured output via a forced tool call. ----

// Same fields as AI_SCHEMA, in standard JSON Schema.
var AI_JSON_SCHEMA = {
  type: 'object',
  properties: {
    company: { type: ['string', 'null'] },
    order_no: { type: ['string', 'null'] },
    delivery_date_text: { type: ['string', 'null'] },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { product: { type: 'string' }, quantity: { type: ['integer', 'null'] } },
        required: ['product', 'quantity']
      }
    },
    review_reason: { type: 'string', enum: AI_REVIEW_REASONS }
  },
  required: ['company', 'order_no', 'delivery_date_text', 'items', 'review_reason']
};

/** Request body for the Anthropic Messages API (pure, tested). */
function aiClaudeRequest(userText, pdfs, model) {
  var content = (pdfs || []).map(function (d) {
    return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: d } };
  });
  content.push({ type: 'text', text: userText });
  return {
    model: model,
    max_tokens: 1024,
    system: AI_SYSTEM_PROMPT + '\n\n例:\n' + AI_FEW_SHOT_USER + '\n→ ' + AI_FEW_SHOT_ANSWER,
    tools: [{ name: 'record_order', description: '受注メールから読み取った注文情報を記録する', input_schema: AI_JSON_SCHEMA }],
    tool_choice: { type: 'tool', name: 'record_order' },
    messages: [{ role: 'user', content: content }]
  };
}

/** Pulls the tool input out of an Anthropic response. */
function aiParseClaudeResponse(resp) {
  var blocks = (resp && resp.content) || [];
  for (var i = 0; i < blocks.length; i++) {
    if (blocks[i].type === 'tool_use' && blocks[i].input) return blocks[i].input;
  }
  throw new Error('AIの応答に注文データがありません' + (resp && resp.stop_reason ? '（' + resp.stop_reason + '）' : ''));
}

function callClaude_(userText, pdfs, apiKey, model) {
  var payload = JSON.stringify(aiClaudeRequest(userText, pdfs, model));
  for (var attempt = 0; attempt < 3; attempt++) {
    var r = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, payload: payload
    });
    var code = r.getResponseCode();
    if (code === 200) return aiParseClaudeResponse(JSON.parse(r.getContentText()));
    if (code !== 429 && code !== 529 && code < 500) break;
    Utilities.sleep(2000 * (attempt + 1));
  }
  throw new Error('Claude API エラー ' + code + '：' + r.getContentText().slice(0, 300));
}

/** Daily cap on AI calls (cost control). Returns true and counts the call if under the cap. */
function aiTakeBudget_(settings) {
  var props = PropertiesService.getScriptProperties();
  var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var used = props.getProperty('AI_DATE') === today ? +props.getProperty('AI_COUNT') : 0;
  if (used >= settings.aiDailyLimit) return false;
  props.setProperties({ AI_DATE: today, AI_COUNT: String(used + 1) });
  return true;
}

/** Run once from the editor to check the API key and model: logs what the AI reads from a sample. */
function testAi() {
  var settings = getSettings_(getSpreadsheet_());
  var provider = aiProvider_(settings);
  var apiKey = aiApiKey_(provider);
  Logger.log('AIサービス: ' + provider.name + ' / モデル: ' + provider.model);
  var body = '株式会社サンプル商事の山田です。業務用ペーパータオルを15箱、2027年2月5日までにお願いします。注文番号はPO-1900です。';
  var text = aiUserText('注文', '2026-12-14', body, false);
  var raw = provider.name === 'claude' ? callClaude_(text, [], apiKey, provider.model) : callGemini_([{ text: text }], apiKey, provider.model);
  Logger.log('AI raw: ' + JSON.stringify(raw));
  Logger.log('Checked: ' + JSON.stringify(validateAiResult(raw, body, { receivedAt: new Date() })));
}
