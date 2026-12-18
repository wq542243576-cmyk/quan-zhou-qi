import { integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const editions = sqliteTable(
  "editions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    period: text("period", { enum: ["daily", "weekly", "monthly"] }).notNull(),
    periodKey: text("period_key").notNull(),
    rangeStart: text("range_start").notNull(),
    rangeEnd: text("range_end").notNull(),
    mustWatch: text("must_watch").notNull().default("[]"),
    githubTrend: text("github_trend").notNull().default(""),
    newsTrend: text("news_trend").notNull().default(""),
    benefitSummary: text("benefit_summary").notNull().default(""),
    generatedAt: integer("generated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (t) => [uniqueIndex("editions_period_key_idx").on(t.period, t.periodKey)],
);

export const intelItems = sqliteTable("intel_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  editionId: integer("edition_id").notNull(),
  module: text("module", { enum: ["deals", "hotspot", "github", "ai", "showhn"] }).notNull(),
  kind: text("kind", { enum: ["top", "pick"] }).notNull().default("top"),
  rank: integer("rank").notNull().default(0),
  title: text("title").notNull(),
  summary: text("summary").notNull().default(""),
  detail: text("detail").notNull().default(""),
  meta: text("meta").notNull().default("{}"),
  sources: text("sources").notNull().default("[]"),
  publishedAt: text("published_at"),
  isRepeat: integer("is_repeat").notNull().default(0),
});

export const benefits = sqliteTable("benefits", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  provider: text("provider"),
  category: text("category", { enum: ["token", "membership", "deal", "cloud", "gpu", "other"] }).notNull().default("other"),
  sourceUrl: text("source_url"),
  sourceName: text("source_name"),
  requirement: text("requirement").notNull().default(""),
  amount: text("amount").notNull().default(""),
  deadlineAt: integer("deadline_at", { mode: "timestamp_ms" }),
  deadlineText: text("deadline_text"),
  difficulty: integer("difficulty").notNull().default(2),
  status: text("status", { enum: ["available", "pending", "ended"] }).notNull().default("pending"),
  priority: integer("priority").notNull().default(0),
  claimTip: text("claim_tip").notNull().default(""),
  notes: text("notes").notNull().default(""),
  tags: text("tags").notNull().default("[]"),
  needsManual: integer("needs_manual").notNull().default(0),
  eligible: integer("eligible").notNull().default(1),
  ineligibleReason: text("ineligible_reason").notNull().default(""),
  watchlist: integer("watchlist").notNull().default(0),
  userMark: text("user_mark", { enum: ["none", "claimed", "ignored", "read"] }).notNull().default("none"),
  fav: integer("fav").notNull().default(0),
  origin: text("origin", { enum: ["search", "manual", "link"] }).notNull().default("search"),
  archived: integer("archived").notNull().default(0),
  dedupeKey: text("dedupe_key").notNull().unique(),
  firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  lastVerifiedAt: integer("last_verified_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const bills = sqliteTable("bills", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["bill", "ddl"] }).notNull().default("bill"),
  amount: text("amount").notNull().default(""),
  dueDate: text("due_date").notNull(),
  autoRenew: integer("auto_renew").notNull().default(0),
  note: text("note").notNull().default(""),
  done: integer("done").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const marks = sqliteTable("marks", {
  itemKey: text("item_key").primaryKey(),
  state: text("state", { enum: ["none", "read", "ignored"] }).notNull().default("none"),
  fav: integer("fav").notNull().default(0),
  title: text("title").notNull().default(""),
  url: text("url").notNull().default(""),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const weatherCache = sqliteTable("weather_cache", {
  city: text("city").primaryKey(),
  payload: text("payload").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const xianyuListings = sqliteTable("xianyu_listings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  category: text("category").notNull().default(""),
  price: real("price"),
  condition: text("condition").notNull().default(""),
  location: text("location").notNull().default(""),
  publishedAt: text("published_at"),
  url: text("url").notNull(),
  marketRefPrice: real("market_ref_price"),
  marketRefSource: text("market_ref_source").notNull().default(""),
  whyGood: text("why_good").notNull().default(""),
  riskLevel: text("risk_level", { enum: ["low", "medium", "high"] }).notNull().default("medium"),
  riskNotes: text("risk_notes").notNull().default("[]"),
  sellerType: text("seller_type").notNull().default(""),
  freeShipping: integer("free_shipping"),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const xianyuAnalyses = sqliteTable("xianyu_analyses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  inputText: text("input_text").notNull(),
  title: text("title").notNull().default(""),
  price: real("price"),
  marketRefPrice: real("market_ref_price"),
  conclusion: text("conclusion").notNull().default("谨慎"),
  riskLevel: text("risk_level", { enum: ["low", "medium", "high"] }).notNull().default("medium"),
  report: text("report").notNull().default("{}"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});
