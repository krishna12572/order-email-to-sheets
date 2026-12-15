# order-email-to-sheets
![Tests](https://github.com/krishna12572/order-email-to-sheets/actions/workflows/test.yml/badge.svg)

**受注メール（日本語・英語）をGoogleスプレッドシートへ自動転記するツール**
Turns Japanese/English order emails into rows in a Google Sheet, and flags anything uncertain for a human to check.

Built with Google Apps Script. Runs inside your own Google account: no external server. The standard version is rule-based and sends no email content to any AI service. **Optional AI mode** (Gemini or Claude API) reads only the emails the rules can't, and every AI answer is checked against the email by code.

[![Demo video (1:39)](https://img.youtube.com/vi/X54GHKIGAhM/maxresdefault.jpg)](https://youtu.be/X54GHKIGAhM)

▶ **[デモ動画 / Demo video (1:39)](https://youtu.be/X54GHKIGAhM)**: 13 sample emails → sheet, AI and PDF reading, review flags, dashboard. All data in this repo is fictional.

### スクリーンショット / Screenshots (demo run, fictional data)

**受注一覧:** one row per item, with product code, unit price and amount from the product master. Sentence-style orders (PO-3001, PO-4001) were read by AI and verified automatically. The PDF order form (PO-1006) was pre-filled by AI and flagged for comparison. Uncertain orders are yellow (要確認) with the reason.

![Order sheet](docs/sheet.png)

**ダッシュボード:** today's orders, the review list with reasons, automation rate, this week's order value, one-click 確認済み.

![Dashboard](docs/dashboard.png)

## 🆕 LLM対応（ベンチマーク）/ Adding a Japanese LLM, measured

Rules can't read orders written as normal sentences (「紙コップを500個、3月1日までにお願いします」).
So I tested whether a **local Japanese LLM** ([ELYZA Llama-3-ELYZA-JP-8B](https://huggingface.co/elyza/Llama-3-ELYZA-JP-8B-GGUF), via Ollama, so no email leaves the machine) can safely help.

**Design: rules first → the LLM only for emails the rules can't read → code double-checks every LLM answer.**
The LLM copies values as written, tested code converts dates and quantities, and a grounding check flags anything not actually in the email.

Results on 104 labeled fictional emails:

| System | Automated (no human) | Silent errors | Must-review emails caught | LLM calls |
| --- | --- | --- | --- | --- |
| Rules only | 74% | 0 | 100% | 0 |
| LLM only | 89% | 0 | 100% | 104 |
| **Hybrid** | **93%** | **0** | **100%** | **38** |

- Sentence-style orders: rules 0/20 → LLM 15/20.
- The benchmark also found and fixed a silent bug in the rule parser (unknown units like 「50巻」 were dropped).
- A shortened product name from the LLM (「段ボール 100サイズ」→「段ボール」) is now caught by the grounding check.

Full method, dataset and how to reproduce: **[bench/README.md](bench/README.md)**.
The same design now runs inside the tool as **AI mode** (see below), using the Gemini API from Apps Script.

## 機能 / Features

| | |
|---|---|
| 抽出項目 / Fields | 会社名・注文番号・商品名・数量・納期 (Company, Order No, Product, Quantity, Delivery Date) |
| 複数明細 / Multiple items | 1通に複数商品がある注文は、1商品＝1行で登録（`・商品 × 10箱`、`商品名1：/数量1：`、繰り返しラベル等） |
| 言語・表記 / Formats | 日本語・英語、全角数字、【】ラベル、和暦（令和9年・R9.1.20）、年なし日付（1/20 → 受信日から年を推定）、曜日・「必着」付き |
| 重複防止 / Duplicates | 処理済みメールIDを記録し二重登録しない。同じ会社＋同じ注文番号は「要確認」 |
| 要確認 / Needs review | 項目不足・読めない数量・曖昧な日付・「最短」等の納期・返信／変更／キャンセル・添付ファイルは推測せず「要確認」（黄色）＋メール通知 |
| 🆕 AI読み取り / AI mode | 文章で書かれた注文など、ルールで読めないメールだけをAI（Gemini または Claude）で読み取り。AIは原文どおり書き出すだけで、日付変換・数量チェック・「本文に本当に書いてあるか」の照合はコードが実施。照合できたものだけ自動確定、それ以外は要確認＋理由。返信・変更・重複はAIに回さず必ず人が確認。1日の上限件数で費用を管理 |
| 🆕 PDF注文書 / PDF order forms | 添付PDFの注文書をAIで読み取り、明細ごとに行を作成。コードでは照合できないため必ず「要確認」（入力作業が「見比べるだけ」になる） |
| 🆕 商品マスタ / Product master | 「商品マスタ」タブに登録した商品と照合し、商品コード・単価・金額を自動入力。表記ゆれ（全角半角・空白・別名）に対応。あいまいな場合（「ゴミ袋」だけで45Lか70Lか不明など）は候補を表示して要確認 |
| 🆕 ダッシュボード / Dashboard | ブラウザで見る受注画面：今日の件数・要確認・自動処理率・今週の受注金額。要確認の理由を一覧表示し、ワンクリックで「確認済み」 |
| 読取方法 / Audit trail | 行ごとに「ルール」「AI（照合済み）」「AI（要確認）」「AI（PDF）」を記録 |
| 返信の扱い / Replies | 引用部分（`>`、`On … wrote:`、Gmail/Outlookの返信ヘッダー）と署名を除外して読み取り。転送メールは本文を保持 |
| 確認フロー / Review flow | ステータス欄のプルダウン（OK／要確認／確認済み）。確認済みにすると緑色に |
| 設定 / Settings | 「設定」タブで検索条件・通知先・0件通知を変更（エディタを開く必要なし） |
| 監視 / Monitoring | 「状態」タブに最終実行・最終成功・件数を表示。エラー時・自動実行停止時・平日に注文0件の日はメールでお知らせ |
| 安全性 / Safety | 同時実行ロック、件数・時間の上限（6分制限対策）、メールIDと注文データを同じ行に一括書き込み（途中停止でも重複しない）、列は見出し名で判定（列の並べ替えOK）、見出し行の自動修復 |
| やらないこと / Never | 自動返信、請求金額の確定（金額欄は商品マスタの単価×数量による参考値）、推測による補完 |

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
2. Run `loadSampleProducts()` to fill the 商品マスタ tab with the fictional demo products (optional).
3. Run `sendSampleEmails()` to send 13 fictional test emails to yourself (one has a sample PDF order form).
4. Wait about 1 minute, then run `processOrderEmails()`.
5. Open the spreadsheet link shown in the log.

Expected result (rules only): 16 rows, 7 emails `要確認` (missing quantity, duplicate order number, ambiguous date, change request in a reply, PDF attachment, and the two orders written as sentences), and one summary email.

### AI mode (optional)

Works with **Gemini** (Google) or **Claude** (Anthropic); choose in the 設定 tab (`AIサービス`).

1. Get an API key:
   - Gemini: [Google AI Studio](https://aistudio.google.com/). **For real client emails, use a key from a project with Cloud Billing enabled.** On the unpaid tier, Google uses submitted content to improve its products and human reviewers may read it, so use the free tier only for the fictional demo emails.
   - Claude: [Anthropic Console](https://console.anthropic.com/) (prepaid credits).
2. Apps Script editor → ⚙️ プロジェクトの設定 → スクリプト プロパティ → add `GEMINI_API_KEY` or `ANTHROPIC_API_KEY`.
3. In the 設定 tab set `AIサービス` (Gemini / Claude), then run `testAi()` and check the log.
4. Set `AI読み取り` = はい (and `PDF注文書の読み取り` = はい to read PDFs). `AIモデル` (blank = default) and `AI上限（1日）` can be changed there too.

With AI and PDF on, the demo gives 19 rows: the two sentence-style orders are read and verified automatically (`AI（照合済み）`), and the PDF order form becomes two pre-filled rows marked `要確認` for comparison with the PDF.

### Dashboard (optional)

Apps Script editor → デプロイ → 新しいデプロイ → 種類「ウェブアプリ」 → 次のユーザーとして実行: 自分 → アクセスできるユーザー → デプロイ, then open the URL.

- 自分のみ: only the owner (default, for testing).
- **Staff access (Google Workspace):** choose 「<会社のドメイン> 内の全員」. Staff open the URL with their company account; the page reads and writes the sheet as the owner, so staff do not need edit access to the spreadsheet.
- Free Gmail accounts cannot limit access to a domain; share the spreadsheet itself with staff instead.

To stop automatic processing, run `stopAutomation()`. Run `setup()` again to restart (existing data and settings are kept).

## テスト / Tests

```bash
npm test   # 64 tests: parser, AI answer validation/grounding, product master
```

## 構成 / Structure

```
src/
  Config.js     defaults per installation (day-to-day settings are in the 設定 tab)
  Parser.js     rule-based extraction (pure functions, tested in Node)
  Main.js       Gmail → Sheets job, status, alerts, daily check
  Setup.js      setup, settings, product master tab, formatting and triggers
  Ai.js         AI mode: routing, Gemini / Claude calls, validation and grounding of every AI answer
  Products.js   product master matching (code, unit price, amount)
  WebApp.js / Dashboard.html   web dashboard (Apps Script web app)
  TestData.js   fictional sample emails, sample PDF and sample products for the demo
tests/
  parser.test.js
  ai.test.js
bench/          rules vs. LLM vs. hybrid benchmark (local ELYZA LLM)
```

## 制限事項 / Limitations

- Each installation is tuned to the client's actual email formats. Without AI mode, very free-form emails are flagged 要確認 rather than read.
- AI mode sends the emails the rules could not read (and PDFs, if enabled) to the chosen AI API (Google Gemini or Anthropic Claude). It is off by default and needs the client's agreement.
- PDF results are always 要確認; Excel attachments are flagged but not read.
- Revised or cancelled orders are flagged for a human to update. The tool never edits or deletes existing rows.
- Google Apps Script quotas apply (6 minutes per run; daily limits differ between free Gmail and Google Workspace).
