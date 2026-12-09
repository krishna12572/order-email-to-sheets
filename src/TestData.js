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
  }
];

function sendSampleEmails() {
  var me = Session.getEffectiveUser().getEmail();
  SAMPLE_EMAILS.forEach(function (s) {
    GmailApp.sendEmail(me, '[受注テスト] ' + s.name, s.body);
    Utilities.sleep(1500);
  });
  Logger.log('Sent ' + SAMPLE_EMAILS.length + ' sample emails to ' + me);
}
