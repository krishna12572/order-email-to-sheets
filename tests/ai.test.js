// Tests for AI mode (src/Ai.js) and the product master (src/Products.js). Run: npm test
// The Gemini call itself is not tested here (it needs a network and an API key; run testAi()
// in the Apps Script editor). Everything that decides whether an AI answer is trusted is.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');

// Load the Apps Script files into one shared scope, as Apps Script does.
const ctx = { console };
vm.createContext(ctx);
for (const f of ['Config.js', 'Parser.js', 'Ai.js', 'Products.js', 'TestData.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src', f), 'utf8'), ctx, { filename: f });
}
const { normalizeOrderKey, aiClaudeRequest, aiParseClaudeResponse, parseOrderEmail, aiRoute, validateAiResult, aiGroundingProblems, aiParseResponse,
  buildProductMaster, matchProduct, applyProductMaster, normalizeProductName, SAMPLE_EMAILS, SAMPLE_PRODUCTS } = ctx;
const REF = new Date('2026-12-09T13:57:00+09:00');
const S = (i) => SAMPLE_EMAILS[i];
const rule = (i) => parseOrderEmail(S(i).body, {
  subject: S(i).subject || '[受注テスト] ' + S(i).name,
  attachments: S(i).attachment ? [S(i).attachment] : [], receivedAt: REF
});
const issuesOf = (r) => r.issues.concat(...r.items.map((it) => it.issues));
const plain = (x) => JSON.parse(JSON.stringify(x));

// ---------------------------------------------------------------- routing
test('route: clean rule result never goes to the AI', () => {
  assert.strictEqual(aiRoute(rule(0), { aiOn: true }), '');
});

test('route: AI off -> nothing goes to the AI', () => {
  assert.strictEqual(aiRoute(rule(11), { aiOn: false }), '');
});

test('route: sentence-style orders go to the AI', () => {
  assert.strictEqual(rule(11).needsReview, true, 'rules cannot read prose');
  assert.strictEqual(aiRoute(rule(11), { aiOn: true }), 'text');
  assert.strictEqual(aiRoute(rule(12), { aiOn: true }), 'text');
});

test('route: replies / change requests stay with a human', () => {
  assert.strictEqual(aiRoute(rule(9), { aiOn: true, pdfOn: true }), '');
});

test('route: PDF goes to the AI only when PDF mode is on', () => {
  assert.strictEqual(aiRoute(rule(10), { aiOn: true, pdfOn: false, hasPdf: true }), '');
  assert.strictEqual(aiRoute(rule(10), { aiOn: true, pdfOn: true, hasPdf: true }), 'pdf');
});

// ---------------------------------------------------------------- validation
const good12 = {
  company: '株式会社みらい商会', order_no: 'PO-3001', delivery_date_text: '2027年2月10日までに',
  items: [{ product: 'A4コピー用紙', quantity: 30 }, { product: 'ハンドソープ 詰替用', quantity: 24 }],
  review_reason: 'none'
};

test('validate: a correct AI answer is accepted, date converted by code', () => {
  const r = validateAiResult(good12, S(11).body, { receivedAt: REF });
  assert.strictEqual(r.needsReview, false, issuesOf(r).join(' / '));
  assert.deepStrictEqual(plain(r.fields), { company: '株式会社みらい商会', orderNo: 'PO-3001', deliveryDate: '2027-02-10' });
  assert.deepStrictEqual(plain(r.items.map((i) => [i.product, i.quantity])), [['A4コピー用紙', 30], ['ハンドソープ 詰替用', 24]]);
});

test('validate: English sentence order (quantity written before the product)', () => {
  const raw = {
    company: 'Blue Harbor Foods', order_no: 'PO-4001', delivery_date_text: 'March 5, 2027',
    items: [{ product: 'Stainless Bottle 500ml', quantity: 200 }, { product: 'Glass Jar 1L', quantity: 80 }], review_reason: 'none'
  };
  const r = validateAiResult(raw, S(12).body, { receivedAt: REF });
  assert.strictEqual(r.needsReview, false, issuesOf(r).join(' / '));
  assert.strictEqual(r.fields.deliveryDate, '2027-03-05');
});

test('grounding: invented product name -> 要確認', () => {
  const r = validateAiResult({ ...good12, items: [{ product: 'B5ノート', quantity: 30 }, good12.items[1]] }, S(11).body, { receivedAt: REF });
  assert.strictEqual(r.needsReview, true);
  assert.match(r.issues.join(), /本文に見つかりません/);
});

test('grounding: wrong quantity -> 要確認', () => {
  const r = validateAiResult({ ...good12, items: [{ product: 'A4コピー用紙', quantity: 3 }, good12.items[1]] }, S(11).body, { receivedAt: REF });
  assert.match(r.issues.join(), /数量 3 が本文の記載と一致しません/);
});

test('grounding: cut-off name (段ボール 100サイズ -> 段ボール) -> 要確認', () => {
  const body = '段ボール 100サイズを50枚お願いします。';
  const p = aiGroundingProblems(body, [{ product: '段ボール', quantity: 50 }]);
  assert.match(p.join(), /途中で切れている/);
  assert.deepStrictEqual(plain(aiGroundingProblems(body, [{ product: '段ボール 100サイズ', quantity: 50 }])), []);
});

test('grounding: an item the AI skipped -> 要確認', () => {
  const r = validateAiResult({ ...good12, items: [good12.items[0]] }, S(11).body, { receivedAt: REF });
  assert.match(r.issues.join(), /数量が2件ありますが、読み取れた明細は1件/);
});

test('validate: relative date / missing quantity / change request are flagged', () => {
  const rel = validateAiResult({ ...good12, delivery_date_text: '来週の金曜日', review_reason: 'unclear_date' }, S(11).body, { receivedAt: REF });
  assert.match(rel.issues.join(), /納期の日付形式を確認/);
  const noQty = validateAiResult({ ...good12, items: [{ product: 'A4コピー用紙', quantity: null }] }, S(11).body, { receivedAt: REF });
  assert.strictEqual(noQty.needsReview, true);
  const change = validateAiResult({ ...good12, review_reason: 'change_or_cancel' }, S(11).body, { receivedAt: REF });
  assert.match(change.issues.join(), /変更・キャンセル/);
});

test('validate: garbage answers never pass', () => {
  for (const raw of [{}, null, { items: 'x' }, { items: [{ product: 'needs_review', quantity: 1 }] }]) {
    const r = validateAiResult(raw, S(11).body, { receivedAt: REF });
    assert.strictEqual(r.needsReview, true);
  }
});

test('validate: PDF results are always 要確認 (code cannot check a PDF)', () => {
  const raw = {
    company: '有限会社テスト物産', order_no: 'PO-1006', delivery_date_text: '2027年2月15日',
    items: [{ product: '紙コップ（205ml）', quantity: 1000 }, { product: 'ゴミ袋 70L', quantity: 20 }], review_reason: 'none'
  };
  const r = validateAiResult(raw, S(10).body, { receivedAt: REF, fromPdf: true });
  assert.strictEqual(r.needsReview, true);
  assert.match(r.issues.join(), /PDFの注文書からAIで読み取りました/);
  assert.strictEqual(r.fields.deliveryDate, '2027-02-15');
  assert.strictEqual(r.items.length, 2);
});

test('response parsing tolerates code fences', () => {
  const resp = { candidates: [{ content: { parts: [{ text: '```json\n{"company":"A"}\n```' }] } }] };
  assert.deepStrictEqual(plain(aiParseResponse(resp)), { company: 'A' });
  assert.throws(() => aiParseResponse({ candidates: [{ content: { parts: [] }, finishReason: 'SAFETY' }] }), /空/);
});

test('claude: request forces the record_order tool and attaches PDFs before the text', () => {
  const req = plain(aiClaudeRequest('本文', ['QUJD'], 'claude-haiku-5-5'));
  assert.strictEqual(req.model, 'claude-haiku-5-5');
  assert.deepStrictEqual(req.tool_choice, { type: 'tool', name: 'record_order' });
  assert.strictEqual(req.tools[0].input_schema.properties.review_reason.enum.length, 5);
  assert.deepStrictEqual(req.messages[0].content.map((c) => c.type), ['document', 'text']);
  assert.match(req.system, /PO-1111/); // the few-shot example travels in the system prompt
});

test('claude: tool input is extracted; a reply without it is an error', () => {
  const input = { company: 'A', order_no: 'B', delivery_date_text: null, items: [], review_reason: 'other' };
  const resp = { content: [{ type: 'text', text: '...' }, { type: 'tool_use', name: 'record_order', input }] };
  assert.deepStrictEqual(plain(aiParseClaudeResponse(resp)), input);
  assert.throws(() => aiParseClaudeResponse({ content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' }), /end_turn/);
});

// ---------------------------------------------------------------- product master
const master = buildProductMaster(SAMPLE_PRODUCTS);

test('master: exact, width/space-insensitive and alias matches', () => {
  assert.strictEqual(matchProduct('業務用ペーパータオル', master).entry.code, 'P-001');
  assert.strictEqual(matchProduct('紙コップ（２０５ｍｌ）', master).entry.code, 'P-005');
  assert.strictEqual(matchProduct('ゴミ袋45L', master).entry.code, 'P-002');
  assert.strictEqual(matchProduct('ペーパータオル 業務用', master).entry.code, 'P-001');
  assert.strictEqual(matchProduct('glass jar 1l', master).entry.code, 'E-102');
});

test('master: longer name containing exactly one product is matched', () => {
  const m = matchProduct('ゴミ袋 45L 10枚入り', master);
  assert.strictEqual(m.status, 'contains');
  assert.strictEqual(m.entry.code, 'P-002');
});

test('master: ambiguous or unknown products are never matched automatically', () => {
  const amb = matchProduct('ゴミ袋', master);
  assert.strictEqual(amb.status, 'review');
  assert.deepStrictEqual(plain(amb.candidates.map((c) => c.code).sort()), ['P-002', 'P-003']);
  assert.strictEqual(matchProduct('ゴミ袋 90L', master).entry, null, 'different size must not match');
  assert.strictEqual(matchProduct('マスク', master).status, 'none');
});

test('master: fills code, unit price, amount; unknown -> 要確認', () => {
  const r = applyProductMaster(rule(6), master, true); // 3 items, all in master
  assert.deepStrictEqual(plain(r.items.map((i) => [i.code, i.price, i.amount])),
    [['P-001', 1800, 18000], ['P-002', 450, 2250], ['P-004', 980, 11760]]);
  const unknown = applyProductMaster({ issues: [], notes: [], items: [{ product: 'マスク', quantity: 5, issues: [] }] }, master, true);
  assert.strictEqual(unknown.needsReview, true);
  const off = applyProductMaster({ issues: [], notes: [], items: [{ product: 'マスク', quantity: 5, issues: [] }] }, master, false);
  assert.strictEqual(off.needsReview, false);
});

test('master: empty master changes nothing', () => {
  const r = applyProductMaster(rule(0), [], true);
  assert.strictEqual(r.needsReview, false);
  assert.strictEqual(r.items[0].code, undefined);
  assert.strictEqual(normalizeProductName(' Ａ４ コピー用紙 '), 'a4コピー用紙');
});

test('all demo emails: products the rules read are all in the sample master', () => {
  for (let i = 0; i < 9; i++) {
    for (const it of rule(i).items) {
      if (!it.product) continue;
      assert.notStrictEqual(matchProduct(it.product, master).entry, null, `${S(i).name}: ${it.product}`);
    }
  }
});

// ---------------------------------------------------------------- duplicate key
test('duplicate key: company/order number written differently still match', () => {
  const k = normalizeOrderKey('株式会社サンプル商事', 'PO-1001');
  assert.strictEqual(normalizeOrderKey('（株）サンプル商事', 'ＰＯ－１００１'), k);
  assert.strictEqual(normalizeOrderKey('サンプル商事 ', 'po1001'), k);
  assert.strictEqual(normalizeOrderKey('Example Trading Ltd.', 'PO-2001'), normalizeOrderKey('example trading', 'PO 2001'));
  assert.notStrictEqual(normalizeOrderKey('サンプル商事', 'PO-1002'), k);
  assert.strictEqual(normalizeOrderKey('サンプル商事', ''), '');
});
