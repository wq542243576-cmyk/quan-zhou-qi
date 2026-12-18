DROP TABLE IF EXISTS entry_details;
--> statement-breakpoint
DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE editions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period TEXT NOT NULL,
  period_key TEXT NOT NULL,
  range_start TEXT NOT NULL,
  range_end TEXT NOT NULL,
  must_watch TEXT NOT NULL DEFAULT '[]',
  github_trend TEXT NOT NULL DEFAULT '',
  news_trend TEXT NOT NULL DEFAULT '',
  benefit_summary TEXT NOT NULL DEFAULT '',
  generated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX editions_period_key_idx ON editions (period, period_key);
--> statement-breakpoint
CREATE TABLE intel_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  edition_id INTEGER NOT NULL,
  module TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'top',
  rank INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}',
  sources TEXT NOT NULL DEFAULT '[]',
  published_at TEXT,
  is_repeat INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE benefits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  provider TEXT,
  category TEXT NOT NULL DEFAULT 'other',
  source_url TEXT,
  source_name TEXT,
  requirement TEXT NOT NULL DEFAULT '',
  amount TEXT NOT NULL DEFAULT '',
  deadline_at INTEGER,
  deadline_text TEXT,
  difficulty INTEGER NOT NULL DEFAULT 2,
  status TEXT NOT NULL DEFAULT 'pending',
  priority INTEGER NOT NULL DEFAULT 0,
  claim_tip TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  needs_manual INTEGER NOT NULL DEFAULT 0,
  eligible INTEGER NOT NULL DEFAULT 1,
  ineligible_reason TEXT NOT NULL DEFAULT '',
  watchlist INTEGER NOT NULL DEFAULT 0,
  user_mark TEXT NOT NULL DEFAULT 'none',
  fav INTEGER NOT NULL DEFAULT 0,
  origin TEXT NOT NULL DEFAULT 'search',
  archived INTEGER NOT NULL DEFAULT 0,
  dedupe_key TEXT NOT NULL UNIQUE,
  first_seen_at INTEGER NOT NULL,
  last_verified_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'bill',
  amount TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL,
  auto_renew INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE marks (
  item_key TEXT PRIMARY KEY,
  state TEXT NOT NULL DEFAULT 'none',
  fav INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE weather_cache (
  city TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
