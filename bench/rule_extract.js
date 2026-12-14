// rule_extract.js - runs the project's rule-based parser (src/Parser.js) on every email.
// Reads JSON lines on stdin ({id, subject, body, received_at}) and writes one JSON line per email.
const readline = require('readline');
const path = require('path');
const { parseOrderEmail } = require(path.join(__dirname, '..', 'src', 'Parser.js'));

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const e = JSON.parse(line);
  const r = parseOrderEmail(e.body, { subject: e.subject, receivedAt: new Date(e.received_at), attachments: [] });
  const issues = r.issues.concat(...r.items.map((it) => it.issues));
  process.stdout.write(JSON.stringify({
    id: e.id,
    company: r.fields.company || null,
    order_no: r.fields.orderNo || null,
    delivery_date: /^\d{4}-\d{2}-\d{2}$/.test(r.fields.deliveryDate || '') ? r.fields.deliveryDate : null,
    items: r.items.filter((it) => it.product).map((it) => ({ product: it.product, quantity: it.quantity === '' ? null : it.quantity })),
    needs_review: r.needsReview,
    reasons: issues,
  }) + '\n');
});
