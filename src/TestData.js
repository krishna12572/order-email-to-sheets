/**
 * TestData.js — sends sample order emails to yourself for the demo.
 * All companies, people and numbers are made up.
 * Run sendSampleEmails(), wait ~1 minute, then run processOrderEmails().
 */

var SAMPLE_EMAILS = [
  {
    name: '1. 通常（日本語）',
    body: 'いつもお世話になっております。\n下記の通り注文いたします。\n\n会社名：株式会社サンプル商事\n注文番号：PO-1001\n商品名：業務用ペーパータオル\n数量：20箱\n納期：2027/01/20\n\nよろしくお願いいたします。'
  },
  {
    name: '2. Normal (English)',
    body: 'Hello,\n\nPlease process the following order.\n\nCompany: Example Trading Ltd.\nOrder No: PO-2001\nProduct: Stainless Bottle 500ml\nQuantity: 150 pcs\nDelivery Date: Jan 25, 2027\n\nBest regards,\nAlex'
  },
  {
    name: '3. 全角数字・【】形式',
    body: '【会社名】：有限会社テスト物産\n【注文番号】：ＰＯ－１００２\n【商品名】：紙コップ（２０５ｍｌ）\n【数量】：１，２００個\n【納期】：２０２７年２月３日'
  },
  {
    name: '4. 数量なし → 要確認',
    body: '会社名：株式会社サンプル商事\n注文番号：PO-1003\n商品名：ゴミ袋 45L\n納期：2027/01/28'
  },
  {
    name: '5. 注文番号の重複 → 要確認',
    body: '会社名：株式会社サンプル商事\n注文番号：PO-1001\n商品名：業務用ペーパータオル\n数量：20箱\n納期：2027/01/20\n\n※先日の注文の再送です。'
  },
  {
    name: '6. 曖昧な日付 → 要確認',
    body: 'Company: Example Trading Ltd.\nOrder No: PO-2002\nProduct: Glass Jar 1L\nQuantity: 60\nDelivery Date: 02/03/2027'
  },
  {
    name: '7. 複数明細（日本語）',
    body: 'お世話になっております。\n以下の通り発注いたします。\n\n会社名：株式会社サンプル商事\n注文番号：PO-1004\n納期：1/22(金)必着\n\n・業務用ペーパータオル × 10箱\n・ゴミ袋 45L × 5袋\n・ハンドソープ 詰替用 × 12本\n\n--\n株式会社サンプル商事 購買部 山田\nTEL：03-1234-5678\n〒100-0001 東京都千代田区1-1-1'
  },
  {
    name: '8. Multiple items (English)',
    body: 'Hi,\n\nCompany: Example Trading Ltd.\nOrder No: PO-2003\nDelivery Date: Feb 10, 2027\n\nProduct: Stainless Bottle 500ml\nQuantity: 100 pcs\nProduct: Glass Jar 1L\nQuantity: 40 pcs\n\nThanks,\nAlex'
  },
  {
    name: '9. 和暦の納期',
    body: '会社名：有限会社テスト物産\n注文番号：PO-1005\n商品名：紙コップ（205ml）\n数量：500個\n納期：令和9年1月29日'
  },
  {
    name: '10. 数量変更（返信） → 要確認',
    subject: 'Re: [受注テスト] 1. 通常（日本語）',
    body: 'お世話になっております。\n先ほどのPO-1001ですが、数量を20箱から30箱に変更をお願いいたします。\n\n2026年12月9日(水) 13:57 株式会社サンプル商事 <order@example.co.jp>:\n> 会社名：株式会社サンプル商事\n> 注文番号：PO-1001\n> 商品名：業務用ペーパータオル\n> 数量：20箱\n> 納期：2027/01/20'
  },
  {
    name: '11. 注文書PDF添付 → 要確認',
    body: 'お世話になっております。\n注文書を添付いたしますので、ご確認をお願いいたします。\n\n会社名：有限会社テスト物産',
    attachment: '注文書_PO-1006.pdf',
    pdf: {
      company: '有限会社テスト物産', orderNo: 'PO-1006', date: '2027年2月15日',
      items: [['紙コップ（205ml）', '1,000', '個'], ['ゴミ袋 70L', '20', '袋']]
    }
  },
  {
    name: '12. 文章で書かれた注文（AIモードで読み取り）',
    body: 'お世話になっております。株式会社みらい商会の佐藤です。\nA4コピー用紙を30箱と、ハンドソープ 詰替用を24本お願いしたいです。\n納期は2027年2月10日までにお願いします。注文番号はPO-3001です。\n\nよろしくお願いいたします。'
  },
  {
    name: '13. Order written as sentences (AI mode)',
    body: 'Hi there,\n\nThis is Sam from Blue Harbor Foods. Could you send us 200 Stainless Bottle 500ml and 80 Glass Jar 1L? We need them by March 5, 2027. Our PO number is PO-4001.\n\nThanks,\nSam'
  }
];

// Fictional products for the 商品マスタ demo (run loadSampleProducts()).
var SAMPLE_PRODUCTS = [
  ['P-001', '業務用ペーパータオル', 'ペーパータオル, ペーパータオル 業務用', 1800, '箱'],
  ['P-002', 'ゴミ袋 45L', 'ゴミ袋45リットル', 450, '袋'],
  ['P-003', 'ゴミ袋 70L', 'ゴミ袋70リットル', 520, '袋'],
  ['P-004', 'ハンドソープ 詰替用', 'ハンドソープ 詰め替え', 980, '本'],
  ['P-005', '紙コップ（205ml）', '紙コップ 205ml', 12, '個'],
  ['P-006', 'A4コピー用紙', 'コピー用紙 A4', 3200, '箱'],
  ['E-101', 'Stainless Bottle 500ml', '', 1200, 'pcs'],
  ['E-102', 'Glass Jar 1L', '', 650, 'pcs']
];

function sendSampleEmails() {
  var me = Session.getEffectiveUser().getEmail();
  SAMPLE_EMAILS.forEach(function (s) {
    var subject = s.subject || ('[受注テスト] ' + s.name);
    var options = {};
    if (s.attachment) options.attachments = [samplePdf_(s.pdf, s.attachment)];
    GmailApp.sendEmail(me, subject, s.body, options);
    Utilities.sleep(1500);
  });
  Logger.log('Sent ' + SAMPLE_EMAILS.length + ' sample emails to ' + me);
}

/** Builds a fictional order-form PDF (HTML -> PDF) so PDF reading can be demonstrated. */
function samplePdf_(pdf, fileName) {
  var rows = pdf.items.map(function (it, i) {
    return '<tr><td>' + (i + 1) + '</td><td>' + it[0] + '</td><td style="text-align:right">' + it[1] + '</td><td>' + it[2] + '</td></tr>';
  }).join('');
  var html = '<html><body style="font-family:sans-serif;padding:24px">' +
    '<h2 style="text-align:center;letter-spacing:8px">注 文 書</h2>' +
    '<p>発注元：' + pdf.company + '<br>注文番号：' + pdf.orderNo + '<br>納期：' + pdf.date + '</p>' +
    '<table border="1" cellpadding="6" style="border-collapse:collapse;width:100%">' +
    '<tr style="background:#eee"><th>No</th><th>品名</th><th>数量</th><th>単位</th></tr>' + rows + '</table>' +
    '<p style="color:#888;font-size:11px">※デモ用の架空の注文書です</p></body></html>';
  return Utilities.newBlob(html, 'text/html', 'order.html').getAs('application/pdf').setName(fileName);
}
