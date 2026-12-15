# order-email-to-sheets
![Tests](https://github.com/krishna12572/order-email-to-sheets/actions/workflows/test.yml/badge.svg)

**日本語** | [English](#english)

**受注メール（日本語・英語）をGoogleスプレッドシートへ自動転記するツール**

Gmailに届いた注文メールを読み取り、1商品＝1行でスプレッドシートに登録します。少しでも不確かな注文は推測せず「要確認」として人に知らせます。

Google Apps Scriptで作られており、お客様ご自身のGoogleアカウント内で動作します（外部サーバー不要）。標準版はルールベースで、メール本文をAIサービスに送信しません。**オプションのAIモード**（Gemini または Claude API）を有効にすると、ルールで読めないメールだけをAIが読み取り、その答えはすべてコードが本文と照合します。

[![デモ動画（1:39）](https://img.youtube.com/vi/X54GHKIGAhM/maxresdefault.jpg)](https://youtu.be/X54GHKIGAhM)

▶ **[デモ動画（1:39）](https://youtu.be/X54GHKIGAhM)**：サンプルメール13通 → スプレッドシート、AI・PDFの読み取り、要確認の表示、ダッシュボードまで。このリポジトリのデータはすべて架空のものです。

### スクリーンショット（デモ実行・架空データ）

**受注一覧：** 1商品＝1行。商品マスタから商品コード・単価・金額を自動入力します。文章で書かれた注文（PO-3001、PO-4001）はAIが読み取り、自動で照合済みに。PDF注文書（PO-1006）はAIが下書きし、PDFとの見比べ用に要確認となります。不確かな注文は黄色（要確認）で、理由も表示されます。

![受注一覧](docs/sheet.png)

**ダッシュボード：** 今日の注文件数、要確認の一覧と理由、自動処理率、今週の受注金額。ワンクリックで「確認済み」にできます。

![ダッシュボード](docs/dashboard.png)

## 🆕 LLM対応（ベンチマーク）

ルールでは「紙コップを500個、3月1日までにお願いします」のような文章で書かれた注文は読めません。
そこで、**ローカルの日本語LLM**（[ELYZA Llama-3-ELYZA-JP-8B](https://huggingface.co/elyza/Llama-3-ELYZA-JP-8B-GGUF)、Ollama経由。メールはPCの外に出ません）を安全に使えるかを検証しました。

**設計：まずルール → ルールで読めないメールだけLLM → LLMの答えはすべてコードで再確認。**
LLMは値を原文どおり書き出すだけ。日付・数量の変換はテスト済みのコードが行い、「本文に本当に書いてあるか」の照合（グラウンディングチェック）で、書かれていない値はすべて要確認にします。

ラベル付きの架空メール104通での結果：

| 方式 | 自動処理（人の確認なし） | 誤登録（気づかれない誤り） | 要確認メールの検出 | LLM呼び出し |
| --- | --- | --- | --- | --- |
| ルールのみ | 74% | 0 | 100% | 0 |
| LLMのみ | 89% | 0 | 100% | 104 |
| **ハイブリッド** | **93%** | **0** | **100%** | **38** |

- 文章で書かれた注文：ルール 0/20 → LLM 15/20。
- ベンチマークの過程で、ルール側の気づかれないバグも発見・修正（「50巻」など未知の単位が落ちていた）。
- LLMが商品名を短くしてしまうケース（「段ボール 100サイズ」→「段ボール」）も、照合チェックで検出できるようにしました。

手法・データセット・再現方法：**[bench/README.md](bench/README.md)**（英語）。
同じ設計を、ツール内の**AIモード**（下記）として実装しています（Gemini / Claude API を Apps Script から利用）。

## 機能

| | |
|---|---|
| 抽出項目 | 会社名・注文番号・商品名・数量・納期 |
| 複数明細 | 1通に複数商品がある注文は、1商品＝1行で登録（`・商品 × 10箱`、`商品名1：/数量1：`、繰り返しラベル等） |
| 言語・表記 | 日本語・英語、全角数字、【】ラベル、和暦（令和9年・R9.1.20）、年なし日付（1/20 → 受信日から年を推定）、曜日・「必着」付き |
| 重複防止 | 処理済みメールIDを記録し二重登録しない。同じ会社＋同じ注文番号は「要確認」 |
| 要確認 | 項目不足・読めない数量・曖昧な日付・「最短」等の納期・返信／変更／キャンセル・添付ファイルは推測せず「要確認」（黄色）＋メール通知 |
| 🆕 AI読み取り | 文章で書かれた注文など、ルールで読めないメールだけをAI（Gemini または Claude）で読み取り。AIは原文どおり書き出すだけで、日付変換・数量チェック・「本文に本当に書いてあるか」の照合はコードが実施。照合できたものだけ自動確定、それ以外は要確認＋理由。返信・変更・重複はAIに回さず必ず人が確認。1日の上限件数で費用を管理 |
| 🆕 PDF注文書 | 添付PDFの注文書をAIで読み取り、明細ごとに行を作成。コードでは照合できないため必ず「要確認」（入力作業が「見比べるだけ」になる） |
| 🆕 商品マスタ | 「商品マスタ」タブに登録した商品と照合し、商品コード・単価・金額を自動入力。表記ゆれ（全角半角・空白・別名）に対応。あいまいな場合（「ゴミ袋」だけで45Lか70Lか不明など）は候補を表示して要確認 |
| 🆕 ダッシュボード | ブラウザで見る受注画面：今日の件数・要確認・自動処理率・今週の受注金額。要確認の理由を一覧表示し、ワンクリックで「確認済み」 |
| 読取方法の記録 | 行ごとに「ルール」「AI（照合済み）」「AI（要確認）」「AI（PDF）」を記録 |
| 返信の扱い | 引用部分（`>`、`On … wrote:`、Gmail/Outlookの返信ヘッダー）と署名を除外して読み取り。転送メールは本文を保持 |
| 確認フロー | ステータス欄のプルダウン（OK／要確認／確認済み）。確認済みにすると緑色に |
| 設定 | 「設定」タブで検索条件・通知先・0件通知・AI設定を変更（エディタを開く必要なし） |
| 監視 | 「状態」タブに最終実行・最終成功・件数を表示。エラー時・自動実行停止時・平日に注文0件の日はメールでお知らせ |
| 安全性 | 同時実行ロック、件数・時間の上限（6分制限対策）、メールIDと注文データを同じ行に一括書き込み（途中停止でも重複しない）、列は見出し名で判定（列の並べ替えOK）、見出し行の自動修復 |
| やらないこと | 自動返信、請求金額の確定（金額欄は商品マスタの単価×数量による参考値）、推測による補完 |

## 対応メール形式の例

```
会社名：株式会社サンプル商事          Company: Example Trading Ltd.
注文番号：PO-1004                    Order No: PO-2003
納期：1/22(金)必着                    Delivery Date: Feb 10, 2027

・業務用ペーパータオル × 10箱          Product: Stainless Bottle 500ml
・ゴミ袋 45L × 5袋                     Quantity: 100 pcs
・ハンドソープ 詰替用 × 12本           Product: Glass Jar 1L
                                      Quantity: 40 pcs
```

## セットアップ

```bash
npm install -g @google/clasp
clasp login
# Apps Script API を有効にする: https://script.google.com/home/usersettings
clasp create-script --type standalone --title "order-email-to-sheets" --rootDir src
clasp push
clasp open-script
```

Apps Script エディタで：
1. `setup()` を実行：スプレッドシート（受注一覧／設定／状態／ログ タブ）、Gmailラベル、10分ごとのトリガー、毎日のチェックを作成します。権限を承認してください。
2. `loadSampleProducts()` を実行すると、「商品マスタ」タブに架空のデモ商品が入ります（任意）。
3. `sendSampleEmails()` を実行すると、架空のテストメール13通が自分宛てに届きます（1通はサンプルのPDF注文書付き）。
4. 1分ほど待ってから `processOrderEmails()` を実行します。
5. ログに表示されるスプレッドシートのリンクを開きます。

期待される結果（ルールのみ）：16行、要確認メール7通（数量なし、注文番号の重複、曖昧な日付、返信での変更依頼、PDF添付、文章で書かれた注文2通）と、まとめのお知らせメール1通。

### AIモード（任意）

**Gemini**（Google）または **Claude**（Anthropic）に対応。「設定」タブの `AIサービス` で選びます。

1. APIキーを取得：
   - Gemini：[Google AI Studio](https://aistudio.google.com/)。**実際のお客様のメールには、Cloud Billing（課金）を有効にしたプロジェクトのキーを使ってください。** 無料枠では、送信した内容がGoogleのサービス改善に使われ、人が読む場合があります。無料枠は架空のデモメールのみに使ってください。
   - Claude：[Anthropic Console](https://console.anthropic.com/)（前払いクレジット）。
2. Apps Script エディタ → ⚙️ プロジェクトの設定 → スクリプト プロパティ → `GEMINI_API_KEY` または `ANTHROPIC_API_KEY` を追加。
3. 「設定」タブで `AIサービス`（Gemini / Claude）を選び、`testAi()` を実行してログを確認。
4. `AI読み取り` = はい にします（PDFも読む場合は `PDF注文書の読み取り` = はい）。`AIモデル`（空欄＝既定）と `AI上限（1日）` もここで変更できます。

AIとPDFをオンにすると、デモは19行になります。文章で書かれた注文2通は自動で読み取り・照合（`AI（照合済み）`）され、PDF注文書はPDFと見比べるための下書き2行（`要確認`）になります。

### ダッシュボード（任意）

Apps Script エディタ → デプロイ → 新しいデプロイ → 種類「ウェブアプリ」 → 次のユーザーとして実行：自分 → アクセスできるユーザー を選択 → デプロイ。表示されたURLを開きます。

- 自分のみ：オーナーだけ（既定、テスト用）。
- **社員にも見せる場合（Google Workspace）：**「<会社のドメイン> 内の全員」を選択。社員は会社のアカウントでURLを開きます。ページはオーナーの権限でシートを読み書きするため、社員にスプレッドシートの編集権限は不要です。
- 無料のGmailアカウントではドメイン単位でアクセスを制限できません。その場合はスプレッドシート自体を社員と共有してください。

自動処理を止めるには `stopAutomation()` を実行。再開するには `setup()` をもう一度実行します（既存のデータと設定はそのまま残ります）。

## テスト

```bash
npm test   # 65件：パーサー、AIの答えの検証・照合、商品マスタ、重複キー
```

## 構成

```
src/
  Config.js     導入先ごとの初期設定（日々の設定は「設定」タブ）
  Parser.js     ルールベースの抽出（純粋関数、Nodeでテスト）
  Main.js       Gmail → スプレッドシートの処理、状態表示、通知、毎日のチェック
  Setup.js      セットアップ、設定、商品マスタタブ、書式、トリガー
  Ai.js         AIモード：振り分け、Gemini / Claude の呼び出し、AIの答えの検証・照合
  Products.js   商品マスタとの照合（商品コード・単価・金額）
  WebApp.js / Dashboard.html   Webダッシュボード（Apps Script ウェブアプリ）
  TestData.js   デモ用の架空メール・サンプルPDF・サンプル商品
tests/
  parser.test.js
  ai.test.js
bench/          ルール vs LLM vs ハイブリッドのベンチマーク（ローカルのELYZA LLM）
```

## 制限事項

- 導入先ごとに、実際のメール形式に合わせて調整します。AIモードなしの場合、自由な文章のメールは読み取らずに「要確認」になります。
- AIモードでは、ルールで読めなかったメール（有効にした場合はPDFも）を選択したAI API（Google Gemini または Anthropic Claude）に送信します。初期設定ではオフで、導入先の同意が必要です。
- PDFの読み取り結果は常に「要確認」です。Excel添付は検出のみで、読み取りはしません。
- 注文の変更・キャンセルは要確認として知らせ、人が更新します。ツールが既存の行を編集・削除することはありません。
- Google Apps Script の制限があります（1回の実行は6分まで。1日の上限は無料Gmailと Google Workspace で異なります）。

---

<a id="english"></a>

# English

[日本語](#order-email-to-sheets) | **English**

**Turns Japanese and English order emails into rows in a Google Sheet, and flags anything uncertain for a human to check.**

Built with Google Apps Script. Runs inside your own Google account: no external server. The standard version is rule-based and sends no email content to any AI service. **Optional AI mode** (Gemini or Claude API) reads only the emails the rules can't, and every AI answer is checked against the email by code.

▶ **[Demo video (1:39)](https://youtu.be/X54GHKIGAhM)**: 13 sample emails → sheet, AI and PDF reading, review flags, dashboard. All data in this repo is fictional.

> The tool is built for Japanese businesses, so its screens and sheet tabs are in Japanese. Where a Japanese label is needed below, it is shown in `code` with its meaning.

### Screenshots (shown in the Japanese section above)

**Order sheet:** one row per item, with product code, unit price and amount from the product master. Sentence-style orders (PO-3001, PO-4001) were read by AI and verified automatically. The PDF order form (PO-1006) was pre-filled by AI and flagged for comparison. Uncertain orders are yellow ("needs review") with the reason.

**Dashboard:** today's orders, the review list with reasons, automation rate, this week's order value, and one-click "confirmed".

## Adding a Japanese LLM, measured

Rules can't read orders written as normal sentences ("500 paper cups by March 1st, please").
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
- The benchmark also found and fixed a silent bug in the rule parser (unknown units such as "50 rolls" were dropped).
- A shortened product name from the LLM ("cardboard box size 100" → "cardboard box") is now caught by the grounding check.

Full method, dataset and how to reproduce: **[bench/README.md](bench/README.md)**.
The same design now runs inside the tool as **AI mode** (see below), using the Gemini or Claude API from Apps Script.

## Features

| | |
|---|---|
| Fields | Company, order number, product, quantity, delivery date |
| Multiple items | An email with several products becomes one row per product (bullet lists, numbered labels, repeated labels, etc.) |
| Formats | Japanese and English, full-width digits, 【】 labels, Japanese era dates (Reiwa 9, R9.1.20), dates without a year (1/20 → year inferred from the received date), weekdays and "must arrive by" |
| Duplicates | Processed email IDs are recorded, so nothing is entered twice. The same company + same order number is flagged for review |
| Needs review | Missing fields, unreadable quantities, ambiguous dates, "as soon as possible" deadlines, replies / changes / cancellations and attachments are never guessed: they are marked yellow with the reason, and an alert email is sent |
| AI mode | Only emails the rules can't read (such as orders written as sentences) go to AI (Gemini or Claude). The AI only copies values as written; code converts dates, checks quantities and verifies that every value really appears in the email. Only verified results are accepted automatically; everything else is flagged with a reason. Replies, changes and duplicates never go to AI. A daily limit keeps costs under control |
| PDF order forms | Attached PDF order forms are read by AI into one row per item. Code can't verify a PDF, so these rows are always flagged for review (data entry becomes "just compare") |
| Product master | Products are matched against the product master tab to fill in product code, unit price and amount. Handles spelling variations (full/half-width, spaces, aliases). Ambiguous matches (e.g. "garbage bags" without the size) show candidates and are flagged |
| Dashboard | A browser page with today's orders, items to review, automation rate and this week's order value. Shows the reason for each review item; one click marks it confirmed |
| Audit trail | Each row records how it was read: rules, AI (verified), AI (needs review) or AI (PDF) |
| Replies | Quoted text (`>`, `On … wrote:`, Gmail/Outlook reply headers) and signatures are removed before reading. Forwarded emails keep their content |
| Review flow | Status dropdown (OK / needs review / confirmed). Confirmed rows turn green |
| Settings | Search query, alert recipient, zero-order alerts and AI options are changed in the settings tab (no need to open the code editor) |
| Monitoring | A status tab shows the last run, last success and counts. Email alerts on errors, when automation stops, and on weekdays with zero orders |
| Safety | Run lock, item and time limits (for the 6-minute Apps Script limit), email ID and order data written to the same row in one write (no duplicates even if a run stops midway), columns found by header name (reordering is OK), automatic header repair |
| Never | Auto-replies, final invoice amounts (the amount column is a reference value: unit price × quantity), filling in guesses |

## Example emails

```
Company: Example Trading Ltd.
Order No: PO-2003
Delivery Date: Feb 10, 2027

Product: Stainless Bottle 500ml
Quantity: 100 pcs
Product: Glass Jar 1L
Quantity: 40 pcs
```

Japanese-format examples are in the Japanese section above.

## Setup

```bash
npm install -g @google/clasp
clasp login
# enable the Apps Script API: https://script.google.com/home/usersettings
clasp create-script --type standalone --title "order-email-to-sheets" --rootDir src
clasp push
clasp open-script
```

In the Apps Script editor:
1. Run `setup()`: creates the spreadsheet (order list, settings, status and log tabs), Gmail labels, a 10-minute trigger and a daily check. Approve the permissions.
2. Run `loadSampleProducts()` to fill the product master tab with fictional demo products (optional).
3. Run `sendSampleEmails()` to send 13 fictional test emails to yourself (one has a sample PDF order form).
4. Wait about 1 minute, then run `processOrderEmails()`.
5. Open the spreadsheet link shown in the log.

Expected result (rules only): 16 rows, 7 emails flagged for review (missing quantity, duplicate order number, ambiguous date, change request in a reply, PDF attachment, and the two orders written as sentences), and one summary email.

### AI mode (optional)

Works with **Gemini** (Google) or **Claude** (Anthropic), chosen in the settings tab.

1. Get an API key:
   - Gemini: [Google AI Studio](https://aistudio.google.com/). **For real client emails, use a key from a project with Cloud Billing enabled.** On the unpaid tier, Google uses submitted content to improve its products and human reviewers may read it, so use the free tier only for the fictional demo emails.
   - Claude: [Anthropic Console](https://console.anthropic.com/) (prepaid credits).
2. Apps Script editor → ⚙️ Project settings → Script properties → add `GEMINI_API_KEY` or `ANTHROPIC_API_KEY`.
3. In the settings tab, choose the AI service (`AIサービス`: Gemini / Claude), then run `testAi()` and check the log.
4. Turn on AI reading (`AI読み取り` = `はい`, "yes"), and PDF reading (`PDF注文書の読み取り` = `はい`) if you want PDFs read. The model (blank = default) and the daily AI limit can be changed there too.

With AI and PDF on, the demo gives 19 rows: the two sentence-style orders are read and verified automatically, and the PDF order form becomes two pre-filled rows flagged for comparison with the PDF.

### Dashboard (optional)

Apps Script editor → Deploy → New deployment → type "Web app" → Execute as: me → choose who has access → Deploy, then open the URL.

- Only myself: only the owner (default, for testing).
- **Staff access (Google Workspace):** choose "Anyone within <your company domain>". Staff open the URL with their company account; the page reads and writes the sheet as the owner, so staff do not need edit access to the spreadsheet.
- Free Gmail accounts cannot limit access to a domain; share the spreadsheet itself with staff instead.

To stop automatic processing, run `stopAutomation()`. Run `setup()` again to restart (existing data and settings are kept).

## Tests

```bash
npm test   # 65 tests: parser, AI answer validation/grounding, product master, duplicate key
```

## Structure

```
src/
  Config.js     defaults per installation (day-to-day settings are in the settings tab)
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

## Limitations

- Each installation is tuned to the client's actual email formats. Without AI mode, very free-form emails are flagged for review rather than read.
- AI mode sends the emails the rules could not read (and PDFs, if enabled) to the chosen AI API (Google Gemini or Anthropic Claude). It is off by default and needs the client's agreement.
- PDF results are always flagged for review; Excel attachments are flagged but not read.
- Revised or cancelled orders are flagged for a human to update. The tool never edits or deletes existing rows.
- Google Apps Script quotas apply (6 minutes per run; daily limits differ between free Gmail and Google Workspace).

## License

MIT
