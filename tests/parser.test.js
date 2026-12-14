// Local tests for the parser. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseOrderEmail, parseDate, parseDateInfo, parseQuantity, cleanBody } = require(path.join(__dirname, '../src/Parser.js'));

// The same emails the demo sends (src/TestData.js)
const ctx = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/TestData.js'), 'utf8'), ctx);
const S = ctx.SAMPLE_EMAILS;
const REF = new Date('2026-12-09T13:57:00+09:00'); // "received at" for year inference

const parseSample = (i) => parseOrderEmail(S[i].body, {
  subject: S[i].subject || '[受注テスト] ' + S[i].name,
  attachments: S[i].attachment ? [S[i].attachment] : [],
  receivedAt: REF
});
const allIssues = (r) => r.issues.concat(...r.items.map((it) => it.issues));

// ---------------------------------------------------------------- demo emails
test('demo 1: normal Japanese order', () => {
  const r = parseSample(0);
  assert.strictEqual(r.needsReview, false, allIssues(r).join());
  assert.deepStrictEqual(r.fields, { company: '株式会社サンプル商事', orderNo: 'PO-1001', deliveryDate: '2027-01-20' });
  assert.deepStrictEqual(r.items.map(({ product, quantity }) => ({ product, quantity })), [{ product: '業務用ペーパータオル', quantity: 20 }]);
});

test('demo 2: normal English order', () => {
  const r = parseSample(1);
  assert.strictEqual(r.needsReview, false, allIssues(r).join());
  assert.strictEqual(r.fields.company, 'Example Trading Ltd.');
  assert.strictEqual(r.items[0].quantity, 150);
  assert.strictEqual(r.fields.deliveryDate, '2027-01-25');
});

test('demo 3: full-width digits and 【】 labels', () => {
  const r = parseSample(2);
  assert.strictEqual(r.needsReview, false, allIssues(r).join());
  assert.strictEqual(r.fields.orderNo, 'PO-1002');
  assert.strictEqual(r.items[0].product, '紙コップ(205ml)');
  assert.strictEqual(r.items[0].quantity, 1200);
  assert.strictEqual(r.fields.deliveryDate, '2027-02-03');
});

test('demo 4: missing quantity is flagged, not guessed', () => {
  const r = parseSample(3);
  assert.strictEqual(r.needsReview, true);
  assert.ok(allIssues(r).some((i) => i.includes('数量')));
  assert.strictEqual(r.items[0].quantity, '');
});

test('demo 6: ambiguous date is flagged', () => {
  const r = parseSample(5);
  assert.strictEqual(r.needsReview, true);
  assert.ok(r.issues.some((i) => i.includes('納期')));
});

test('demo 7: Japanese multi-item list with × , weekday + 必着, signature ignored', () => {
  const r = parseSample(6);
  assert.strictEqual(r.needsReview, false, allIssues(r).join());
  assert.deepStrictEqual(r.items.map((i) => [i.product, i.quantity]), [
    ['業務用ペーパータオル', 10], ['ゴミ袋 45L', 5], ['ハンドソープ 詰替用', 12]
  ]);
  assert.strictEqual(r.fields.deliveryDate, '2027-01-22');
  assert.ok(r.notes.some((n) => n.includes('年を推定')));
});

test('demo 8: English repeated Product/Quantity labels', () => {
  const r = parseSample(7);
  assert.strictEqual(r.needsReview, false, allIssues(r).join());
  assert.deepStrictEqual(r.items.map((i) => [i.product, i.quantity]), [['Stainless Bottle 500ml', 100], ['Glass Jar 1L', 40]]);
});

test('demo 9: Reiwa date', () => {
  const r = parseSample(8);
  assert.strictEqual(r.needsReview, false, allIssues(r).join());
  assert.strictEqual(r.fields.deliveryDate, '2027-01-29');
});

test('demo 10: reply asking for a change is flagged, quoted old order is not re-read', () => {
  const r = parseSample(9);
  assert.strictEqual(r.needsReview, true);
  assert.ok(r.issues.some((i) => i.includes('返信メール')));
  assert.ok(r.issues.some((i) => i.includes('変更')));
  assert.strictEqual(r.fields.orderNo, ''); // the PO-1001 in the quote was removed
});

test('demo 11: attachment is flagged', () => {
  const r = parseSample(10);
  assert.strictEqual(r.needsReview, true);
  assert.ok(r.issues.some((i) => i.includes('添付ファイル') && i.includes('注文書_PO-1006.pdf')));
});

// ---------------------------------------------------------------- line items
const head = '会社名：株式会社A\n注文番号：PO-9\n納期：2027/03/01\n';

test('numbered labels 商品名1/数量1 ...', () => {
  const r = parseOrderEmail(head + '商品名1：りんご\n数量1：3箱\n商品名2：みかん\n数量2：5箱');
  assert.deepStrictEqual(r.items.map((i) => [i.product, i.quantity]), [['りんご', 3], ['みかん', 5]]);
  assert.strictEqual(r.needsReview, false, allIssues(r).join());
});

test('numbered list "1. name x qty"', () => {
  const r = parseOrderEmail(head + '1. Paper Towel x 10\n2. Hand Soap x 4 bottles');
  assert.deepStrictEqual(r.items.map((i) => [i.product, i.quantity]), [['Paper Towel', 10], ['Hand Soap', 4]]);
});

test('bullet list with colon "- name: qty pcs"', () => {
  const r = parseOrderEmail(head + '- Glass Jar 1L: 60 pcs\n- Lid: 60 pcs');
  assert.deepStrictEqual(r.items.map((i) => [i.product, i.quantity]), [['Glass Jar 1L', 60], ['Lid', 60]]);
});

test('bullet list with space and unit "■ゴミ袋 45L 5袋"', () => {
  const r = parseOrderEmail(head + '■ゴミ袋 45L 5袋\n■紙コップ 205ml 100個');
  assert.deepStrictEqual(r.items.map((i) => [i.product, i.quantity]), [['ゴミ袋 45L', 5], ['紙コップ 205ml', 100]]);
});

test('"商品名：下記の通り" uses the list below', () => {
  const r = parseOrderEmail(head + '商品名：下記の通り\n・A品 × 2\n・B品 × 3');
  assert.deepStrictEqual(r.items.map((i) => [i.product, i.quantity]), [['A品', 2], ['B品', 3]]);
});

test('mismatched product/quantity counts are flagged', () => {
  const r = parseOrderEmail(head + '商品名：A\n数量：1\n商品名：B');
  assert.strictEqual(r.needsReview, true);
  assert.ok(r.issues.some((i) => i.includes('件数が一致しません')));
  assert.strictEqual(r.items.length, 2);
});

test('one labelled product plus a list is flagged as possible extra items', () => {
  const r = parseOrderEmail(head + '商品名：A\n数量：1\n・B × 2\n・C × 3');
  assert.strictEqual(r.needsReview, true);
  assert.ok(r.issues.some((i) => i.includes('ほかにも明細')));
});

test('bad quantity on one item flags only that item', () => {
  const r = parseOrderEmail(head + '商品名：A\n数量：2\n商品名：B\n数量：少々');
  assert.deepStrictEqual(r.items[0].issues, []);
  assert.ok(r.items[1].issues[0].startsWith('明細2'));
});

test('phone numbers, postal codes and totals are not items', () => {
  const r = parseOrderEmail(head + '・A品 × 2\n・合計：2\n・TEL：0312345678\n・〒1000001\n・FAX：0312345679');
  assert.deepStrictEqual(r.items.map((i) => i.product), ['A品']);
});

test('no product at all is flagged', () => {
  const r = parseOrderEmail(head + '数量：3');
  assert.ok(r.items[0].issues.some((i) => i.includes('商品名')));
});

// ---------------------------------------------------------------- replies, signatures, flags
test('English "On ... wrote:" quote is removed', () => {
  const c = cleanBody('Please change qty to 5.\n\nOn Mon, Dec 7, 2026 at 10:00 AM Bob <b@x.com> wrote:\n> Order No: PO-1', 'Re: order');
  assert.strictEqual(c.hadQuote, true);
  assert.ok(!c.text.includes('PO-1'));
});

test('Outlook "From: / Sent:" reply header is removed', () => {
  const c = cleanBody('Thanks.\n\nFrom: Bob <b@x.com>\nSent: Monday, December 7, 2026 10:00\nSubject: order\n\nOrder No: PO-1', 'RE: order');
  assert.ok(!c.text.includes('PO-1'));
});

test('-----元のメッセージ----- is removed', () => {
  const c = cleanBody('了解です。\n-----元のメッセージ-----\n注文番号：PO-1', 'Re: 注文');
  assert.ok(!c.text.includes('PO-1'));
});

test('forwarded email keeps the forwarded order', () => {
  const body = 'FYI\n\n---------- Forwarded message ---------\nFrom: Bob <b@x.com>\nDate: Mon, Dec 7, 2026\n\n会社名：株式会社A\n注文番号：PO-7\n商品名：X\n数量：1\n納期：2027/01/05';
  const r = parseOrderEmail(body, { subject: 'Fwd: 注文' });
  assert.strictEqual(r.fields.orderNo, 'PO-7');
  assert.strictEqual(r.needsReview, false, allIssues(r).join());
});

test('signature after "-- " is ignored', () => {
  const r = parseOrderEmail(head + '商品名：A\n数量：1\n-- \nCompany: Other Corp\nPO: 999');
  assert.strictEqual(r.fields.company, '株式会社A');
  assert.strictEqual(r.fields.orderNo, 'PO-9');
});

test('cancel request in body is flagged', () => {
  const r = parseOrderEmail(head + '商品名：A\n数量：1\n\nこちらの注文をキャンセルさせてください。');
  assert.ok(r.issues.some((i) => i.includes('キャンセル')));
});

test('"キャンセルの際はご連絡ください" alone is not flagged', () => {
  const r = parseOrderEmail(head + '商品名：A\n数量：1\n\nキャンセルの際はご連絡ください。');
  assert.strictEqual(r.needsReview, false, allIssues(r).join());
});

test('subject with 訂正 is flagged', () => {
  const r = parseOrderEmail(head + '商品名：A\n数量：1', { subject: '【訂正】ご注文' });
  assert.ok(r.issues.some((i) => i.includes('変更')));
});

test('inline images (logos) are not reported as attachments', () => {
  const r = parseOrderEmail(head + '商品名：A\n数量：1', { attachments: ['logo.png'] });
  assert.strictEqual(r.needsReview, false, allIssues(r).join());
});

test('Excel attachment is flagged', () => {
  const r = parseOrderEmail(head + '商品名：A\n数量：1', { attachments: ['発注書.xlsx'] });
  assert.ok(r.issues.some((i) => i.includes('発注書.xlsx')));
});

// ---------------------------------------------------------------- dates
test('dates: standard formats', () => {
  assert.strictEqual(parseDate('2027-1-5'), '2027-01-05');
  assert.strictEqual(parseDate('2027年1月15日'), '2027-01-15');
  assert.strictEqual(parseDate('15 January 2027'), '2027-01-15');
  assert.strictEqual(parseDate('Jan 15, 2027'), '2027-01-15');
});

test('dates: invalid and ambiguous are rejected', () => {
  assert.strictEqual(parseDate('2027/02/30'), null);
  assert.strictEqual(parseDate('01/02/2027'), null);
  assert.strictEqual(parseDate('来週'), null);
});

test('dates: Reiwa', () => {
  assert.strictEqual(parseDate('令和9年1月20日'), '2027-01-20');
  assert.strictEqual(parseDate('R9.1.20'), '2027-01-20');
  assert.strictEqual(parseDate('R9/01/20'), '2027-01-20');
  assert.strictEqual(parseDate('令和元年5月1日'), '2019-05-01');
});

test('dates: weekday and suffixes are ignored', () => {
  assert.strictEqual(parseDate('2027/01/20(水)'), '2027-01-20');
  assert.strictEqual(parseDate('2027/01/20 必着'), '2027-01-20');
  assert.strictEqual(parseDate('2027年1月20日(水)まで'), '2027-01-20');
});

test('dates: no year is inferred from the email date (with a note)', () => {
  const dec = new Date('2026-12-09T12:00:00+09:00');
  assert.strictEqual(parseDate('1/20', dec), '2027-01-20');   // January after a December email -> next year
  assert.strictEqual(parseDate('12/24', dec), '2026-12-24');  // later this year
  assert.strictEqual(parseDate('Jan 5', dec), '2027-01-05');
  assert.ok(parseDateInfo('1/20', dec).note.includes('推定'));
  assert.strictEqual(parseDate('1/20'), null);                // no reference date -> flagged
});

test('dates: ASAP words are flagged with their own message', () => {
  const r = parseOrderEmail('会社名：A\n注文番号：1\n商品名：B\n数量：1\n納期：最短でお願いします');
  assert.ok(r.issues.some((i) => i.includes('日付で指定されていません')));
});

// ---------------------------------------------------------------- quantities & misc
test('quantities', () => {
  assert.strictEqual(parseQuantity('1,200'), 1200);
  assert.strictEqual(parseQuantity('10 pcs'), 10);
  assert.strictEqual(parseQuantity('3ケース'), 3);
  assert.strictEqual(parseQuantity('0'), null);
  assert.strictEqual(parseQuantity('about 10'), null);
});

test('PO label: "Order No" wins over "PO", "PO Number" works', () => {
  assert.strictEqual(parseOrderEmail('PO Number: 7788').fields.orderNo, '7788');
  assert.strictEqual(parseOrderEmail('Order No: A-1\nPO: B-2').fields.orderNo, 'A-1');
});

test('empty email: every field flagged', () => {
  const r = parseOrderEmail('');
  assert.strictEqual(r.needsReview, true);
  assert.strictEqual(allIssues(r).length, 5);
});

// Found by the benchmark (bench/): an unknown unit silently dropped an item.
test('unknown units after × are read (巻, ロール), never dropped', () => {
  const r = parseOrderEmail(head + '・養生テープ × 50巻\n・キッチンペーパー × 6ロール\n・ゴミ袋 45L × 5袋');
  assert.deepStrictEqual(r.items.map((i) => [i.product, i.quantity]), [['養生テープ', 50], ['キッチンペーパー', 6], ['ゴミ袋 45L', 5]]);
  assert.strictEqual(r.needsReview, false, allIssues(r).join());
});

test('an item line that cannot be read flags the email', () => {
  const r = parseOrderEmail(head + '・A品 × 2\n・B品 × 3 (うち1つは予備)');
  assert.strictEqual(r.needsReview, true);
  assert.ok(r.issues.some((i) => i.includes('読み取れない明細行')));
});
