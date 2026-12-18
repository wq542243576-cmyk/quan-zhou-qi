CREATE TABLE xianyu_listings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  price REAL,
  condition TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  published_at TEXT,
  url TEXT NOT NULL,
  market_ref_price REAL,
  market_ref_source TEXT NOT NULL DEFAULT '',
  why_good TEXT NOT NULL DEFAULT '',
  risk_level TEXT NOT NULL DEFAULT 'medium',
  risk_notes TEXT NOT NULL DEFAULT '[]',
  seller_type TEXT NOT NULL DEFAULT '',
  free_shipping INTEGER,
  fetched_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE xianyu_analyses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  input_text TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  price REAL,
  market_ref_price REAL,
  conclusion TEXT NOT NULL DEFAULT '谨慎',
  risk_level TEXT NOT NULL DEFAULT 'medium',
  report TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
