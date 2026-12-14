# order-email-to-sheets

**受注メール（日本語・英語）をGoogleスプレッドシートへ自動転記するツール**
Turns Japanese/English order emails into rows in a Google Sheet, and flags anything uncertain for a human to check.

Built with Google Apps Script. Runs inside your own Google account: no external server, and the standard version sends no email content to any external AI service (rule-based extraction).

> Demo video: _(add link)_ · All data in this repo is fictional.

## 機能 / Features

| | |
|---|---|
| 抽出項目 / Fields | 会社名・注文番号・商品名・数量・納期 (Company, Order No, Product, Quantity, Delivery Date) |
| 複数明細 / Multiple items | 1通に複数商品がある注文は、1商品＝1行で登録（`・商品 × 10箱`、`商品名1：/数量1：`、繰り返しラベル等） |
| 言語・表記 / Formats | 日本語・英語、全角数字、【】ラベル、和暦（令和9年・R9.1.20）、年なし日付（1/20 → 受信日から年を推定）、曜日・「必着」付き |
| 重複防止 / Duplicates | 処理済みメールIDを記録し二重登録しない。同じ会社＋同じ注文番号は「要確認」 |
| 要確認 / Needs review | 項目不足・読めない数量・曖昧な日付・「最短」等の納期・返信／変更／キャンセル・添付ファイルは推測せず「要確認」（黄色）＋メール通知 |
| 返信の扱い / Replies | 引用部分（`>`、`On … wrote:`、Gmail/Outlookの返信ヘッダー）と署名を除外して読み取り。転送メールは本文を保持 |
| 確認フロー / Review flow | ステータス欄のプルダウン（OK／要確認／確認済み）。確認済みにすると緑色に |
| 設定 / Settings | 「設定」タブで検索条件・通知先・0件通知を変更（エディタを開く必要なし） |
| 監視 / Monitoring | 「状態」タブに最終実行・最終成功・件数を表示。エラー時・自動実行停止時・平日に注文0件の日はメールでお知らせ |
| 安全性 / Safety | 同時実行ロック、件数・時間の上限（6分制限対策）、メールIDと注文データを同じ行に一括書き込み（途中停止でも重複しない）、列は見出し名で判定（列の並べ替えOK）、見出し行の自動修復 |
| やらないこと / Never | 自動返信、金額の確定、推測による補完、添付ファイルの読み取り（標準版） |

## 対応メール形式の例 / Example emails

```
会社名：株式会社サンプル商事          Company: Example Trading Ltd.
注文番号：PO-1004                    Order No: PO-2003
納期：1/22(金)必着                    Delivery Date: Feb 10, 2027

・業務用ペーパータオル × 10箱          Product: Stainless Bottle 500ml
・ゴミ袋 45L × 5袋                     Quantity: 100 pcs
・ハンドソープ 詰替用 × 12本           Product: Glass Jar 1L
                                      Quantity: 40 pcs
```

## セットアップ / Setup

```bash
npm install -g @google/clasp
clasp login
# enable the Apps Script API: https://script.google.com/home/usersettings
clasp create-script --type standalone --title "order-email-to-sheets" --rootDir src
clasp push
clasp open-script
```

In the Apps Script editor:
1. Run `setup()`: creates the spreadsheet (受注一覧 / 設定 / 状態 / ログ tabs), labels, a 10-minute trigger and a daily check. Approve the permissions.
2. Run `sendSampleEmails()` to send 11 fictional test emails to yourself.
3. Wait about 1 minute, then run `processOrderEmails()`.
4. Open the spreadsheet link shown in the log.

Expected result: 15 rows. Multi-item orders become one row per item. 5 emails are `要確認` (missing quantity, duplicate order number, ambiguous date, change request in a reply, PDF attachment), and you get one summary email.

To stop automatic processing, run `stopAutomation()`. Run `setup()` again to restart (existing data and settings are kept).

## テスト / Tests

```bash
npm test   # 41 parser tests
```

## 構成 / Structure

```
src/
  Config.js     defaults per installation (day-to-day settings are in the 設定 tab)
  Parser.js     rule-based extraction (pure functions, tested in Node)
  Main.js       Gmail → Sheets job, status, alerts, daily check
  Setup.js      setup, formatting and trigger management
  TestData.js   fictional sample emails for the demo
tests/
  parser.test.js
```

## 制限事項 / Limitations

- Each installation is tuned to the client's actual email formats. Very free-form emails will be flagged 要確認 rather than read.
- Attachments (PDF/Excel order forms) are detected and flagged, but not read, in the standard version.
- Revised or cancelled orders are flagged for a human to update. The tool never edits or deletes existing rows.
- Google Apps Script quotas apply (6 minutes per run; daily limits differ between free Gmail and Google Workspace).
