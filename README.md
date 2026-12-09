# order-email-to-sheets

**受注メール（日本語・英語）をGoogleスプレッドシートへ自動転記するツール**
Turns fixed-format Japanese/English order emails into rows in a Google Sheet.

Built with Google Apps Script. Runs inside your own Google Workspace. The standard version uses rule-based extraction, so email content is not sent to any external AI service.

> Demo video: _(add link)_ · All data in this repo is fictional.

## 機能 / Features

| | |
|---|---|
| 抽出項目 / Fields | 会社名・注文番号・商品名・数量・納期 (Company, Order No, Product, Quantity, Delivery Date) |
| 言語 / Languages | 日本語・英語、全角数字にも対応 (Japanese, English, full-width digits) |
| 重複防止 / Duplicates | 処理済みメールIDを記録し、二重登録しない。同じ注文番号は「要確認」 |
| 要確認 / Needs review | 項目不足・読み取れない数量・曖昧な日付は推測せず「要確認」として黄色表示＋担当者へメール通知 |
| 安全性 / Safety | 同時実行ロック、1回あたりの処理件数と時間の上限（6分制限対策）、エラーはログシートに記録し次回再処理 |
| やらないこと / Never | メールの自動返信、金額の確定、推測による補完 |

## 対応メール形式 / Expected email format

```
会社名：株式会社サンプル商事        Company: Example Trading Ltd.
注文番号：PO-1001                  Order No: PO-2001
商品名：業務用ペーパータオル        Product: Stainless Bottle 500ml
数量：20箱                         Quantity: 150 pcs
納期：2027/01/20                   Delivery Date: Jan 25, 2027
```

## セットアップ / Setup

```bash
npm install -g @google/clasp
clasp login
# enable the Apps Script API: https://script.google.com/home/usersettings
clasp create --type standalone --title "order-email-to-sheets" --rootDir src
clasp push
clasp open
```

In the Apps Script editor:
1. Run `setup()` (creates the spreadsheet, labels and a 10-minute trigger). Approve the permissions.
2. Run `sendSampleEmails()` to send 6 fictional test emails to yourself.
3. Wait about 1 minute, then run `processOrderEmails()`.
4. Open the spreadsheet link shown in the log.

Expected result: 3 rows `OK`, 3 rows `要確認` (missing quantity, duplicate order number, ambiguous date), plus one summary email.

To stop automatic processing, run `stopAutomation()`.

## テスト / Tests

```bash
npm test
```

## 構成 / Structure

```
src/
  Config.js     settings per installation
  Parser.js     rule-based extraction (pure functions, tested in Node)
  Main.js       Gmail → Sheets job (lock, batching, duplicate checks, notification)
  Setup.js      one-time setup and trigger management
  TestData.js   fictional sample emails for the demo
tests/
  parser.test.js
```

## 制限事項 / Limitations

- One agreed email format per installation. Attachments, revised or cancelled orders, and multiple orders in one email are out of scope.
- Google Apps Script quotas apply (6 minutes per run; daily limits differ between free Gmail and Google Workspace).
