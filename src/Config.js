/**
 * Config.js — settings for one client. Change these per installation.
 * Secrets (none needed in the standard plan) would go in Script Properties, never here.
 */
var CONFIG = {
  // Spreadsheet ID is stored in Script Properties by setup() (key: SHEET_ID).
  // Gmail search for order emails. For the demo: test emails with this subject.
  SEARCH_QUERY: 'subject:"[受注テスト]" newer_than:30d',

  // Who receives the "needs review" summary. Empty = the account running the script.
  NOTIFY_EMAIL: '',

  // Gmail labels (cosmetic: the real duplicate protection is the message ID list).
  LABEL_DONE: '処理済み',
  LABEL_REVIEW: '要確認',

  // Sheet names.
  SHEET_ORDERS: '受注一覧',
  SHEET_LOG: 'ログ',

  // Safety limits (Apps Script stops each run at 6 minutes).
  MAX_MESSAGES_PER_RUN: 10,
  TIME_LIMIT_MS: 4 * 60 * 1000,

  // How often the trigger runs (minutes: 1, 5, 10, 15 or 30).
  TRIGGER_MINUTES: 10
};

// Column order of the orders sheet. Keep in sync with buildRow_() in Main.js.
var ORDER_HEADERS = [
  '受信日時', 'メールID', '送信者', '件名',
  '会社名', '注文番号', '商品名', '数量', '納期',
  'ステータス', '確認事項', '処理日時'
];
