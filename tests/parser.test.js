// Local tests for the parser. Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { parseOrderEmail, parseDate, parseQuantity } = require(path.join(__dirname, '../src/Parser.js'));

// Same text as the demo emails in src/TestData.js
const fs = require('node:fs');
const vm = require('node:vm');
const ctx = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/TestData.js'), 'utf8'), ctx);
const S = ctx.SAMPLE_EMAILS;

test('1. normal Japanese order', () => {
  const r = parseOrderEmail(S[0].body);
  assert.strictEqual(r.needsReview, false, r.issues.join());
  assert.deepStrictEqual(r.fields, {
    company: '株式会社サンプル商事', orderNo: 'PO-1001', product: '業務用ペーパータオル', quantity: 20, deliveryDate: '2027-01-20'
  });
});

test('2. normal English order', () => {
  const r = parseOrderEmail(S[1].body);
  assert.strictEqual(r.needsReview, false, r.issues.join());
  assert.strictEqual(r.fields.company, 'Example Trading Ltd.');
  assert.strictEqual(r.fields.quantity, 150);
  assert.strictEqual(r.fields.deliveryDate, '2027-01-25');
});

test('3. full-width digits and 【】 labels', () => {
  const r = parseOrderEmail(S[2].body);
  assert.strictEqual(r.needsReview, false, r.issues.join());
  assert.strictEqual(r.fields.orderNo, 'PO-1002');
  assert.strictEqual(r.fields.quantity, 1200);
  assert.strictEqual(r.fields.deliveryDate, '2027-02-03');
});

test('4. missing quantity is flagged, not guessed', () => {
  const r = parseOrderEmail(S[3].body);
  assert.strictEqual(r.needsReview, true);
  assert.ok(r.issues.some(i => i.includes('数量')));
  assert.strictEqual(r.fields.quantity, '');
});

test('6. ambiguous date is flagged', () => {
  const r = parseOrderEmail(S[5].body);
  assert.strictEqual(r.needsReview, true);
  assert.ok(r.issues.some(i => i.includes('納期')));
});

test('dates', () => {
  assert.strictEqual(parseDate('2027-1-5'), '2027-01-05');
  assert.strictEqual(parseDate('15 January 2027'), '2027-01-15');
  assert.strictEqual(parseDate('2027/02/30'), null);
  assert.strictEqual(parseDate('01/02/2027'), null);
});

test('quantities', () => {
  assert.strictEqual(parseQuantity('1,200'), 1200);
  assert.strictEqual(parseQuantity('10 pcs'), 10);
  assert.strictEqual(parseQuantity('0'), null);
  assert.strictEqual(parseQuantity('about 10'), null);
});

test('empty email', () => {
  const r = parseOrderEmail('');
  assert.strictEqual(r.needsReview, true);
  assert.strictEqual(r.issues.length, 5);
});
