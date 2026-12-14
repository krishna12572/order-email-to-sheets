/**
 * Config.js — default settings for one client.
 * Day-to-day settings (search rule, notification address, alerts) live in the
 * spreadsheet's 設定 tab, so staff never need to open this editor.
 * The values below are only the defaults used when the 設定 tab is empty.
 * Secrets (AI keys) go in Script Properties as GEMINI_API_KEY or ANTHROPIC_API_KEY, never here.
 */
var CONFIG = {
  // Default Gmail search for order emails. For the demo: test emails with this subject.
  SEARCH_QUERY: 'subject:"[受注テスト]" newer_than:30d',

  // Who receives "needs review" / error notices. Empty = the account running the script.
  NOTIFY_EMAIL: '',

  // Send a weekday evening notice when no order emails were processed that day.
  NO_ORDER_ALERT: true,

  // Hour (0-23) for the daily health check.
  DAILY_CHECK_HOUR: 18,

  // Gmail labels (cosmetic: the real duplicate protection is the message ID list).
  LABEL_DONE: '処理済み',
  LABEL_REVIEW: '要確認',

  // Sheet names.
  SHEET_ORDERS: '受注一覧',
  SHEET_SETTINGS: '設定',
  SHEET_STATUS: '状態',
  SHEET_LOG: 'ログ',
  SHEET_PRODUCTS: '商品マスタ',

  // Every email this tool sends starts with this, and such emails are never read as orders.
  NOTICE_PREFIX: '【受注ツール】',

  // Safety limits (Apps Script stops each run at 6 minutes).
  MAX_MESSAGES_PER_RUN: 20,
  TIME_LIMIT_MS: 4 * 60 * 1000,

  // How often the trigger runs (minutes: 1, 5, 10, 15 or 30).
  TRIGGER_MINUTES: 10,

  // At most one error notice per this many hours (errors are retried every run).
  ERROR_ALERT_INTERVAL_HOURS: 6,

  // ---- AI mode (optional, off by default; switched on in the 設定 tab) ----
  // Emails the rules cannot read are sent to the Gemini API, and every answer is
  // checked by code against the email before it is trusted.
  AI_ENABLED: false,
  AI_PDF_ENABLED: false,
  AI_PROVIDER: 'Gemini',            // 'Gemini' or 'Claude'
  AI_MODEL: 'gemini-3.8-flash',      // default when AIサービス = Gemini
  AI_MODEL_CLAUDE: 'claude-haiku-5-5', // default when AIサービス = Claude
  AI_DAILY_LIMIT: 200,       // max AI calls per day (cost control)
  AI_MAX_PDF_BYTES: 10 * 1024 * 1024,

  // ---- Product master ----
  // When the 商品マスタ tab has rows, every product is matched to it (code, unit price, amount).
  REVIEW_UNKNOWN_PRODUCTS: true
};

// Columns of the orders sheet. Data is written by header name, so staff may
// reorder columns or add their own; missing headers are added back automatically.
var ORDER_HEADERS = [
  '受信日時', 'メールID', '送信者', '件名',
  '会社名', '注文番号', '明細', '商品名', '商品コード', '数量', '単価', '金額', '納期',
  'ステータス', '確認事項', '読取方法', '処理日時'
];

var PRODUCT_HEADERS = ['商品コード', '商品名', '別名（カンマ区切り）', '単価', '単位'];

var STATUS_VALUES = ['OK', '要確認', '確認済み'];
