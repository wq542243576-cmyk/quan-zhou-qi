import { defineAction, z, ctx as context, type ActionsModule, type Ctx } from "./rpc";
import { get as getSetting, put as putSetting } from "./db";
import { settings, settingsInput, saveSettings, complete, benefit, listing } from "./services/llm";
import { coordsSchema, detectIpLocation, locationSchema, reverseLocation, searchLocations, weather } from "./services/weather";
import { aiPlansSchema, getAiPlans, refreshAiPlans } from "./services/aiPlans";
import { getSocialHot, refreshSocialHot, socialHotSchema } from "./services/social";
import { collect, refreshSchema, status, refresh } from "./services/fetcher";
import {
  openXianyuLoginWindow,
  searchXianyuViaChrome,
  sweepXianyuValuePicks,
  type XianyuValuePick,
} from "./services/xianyu";
import {
  getCachedHotVideos,
  openDouyinLoginWindow,
  refreshHotVideos as refreshHotVideosSvc,
  resolveVideoUrl,
} from "./services/videos";
import {
  clearDoneTodos as clearDoneTodosSvc,
  deleteTodoItem,
  dueDateSchema,
  listTodos,
  patchTodoQuick,
  todoItemSchema,
  todoPriorityEnum,
  todoRepeatEnum,
  toggleTodoItem,
  upsertTodoItem,
} from "./services/todos";
import { asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const periodEnum = z.enum(["daily", "weekly", "monthly"]);
const moduleEnum = z.enum(["deals", "hotspot", "github", "ai", "showhn"]);

function safeJsonParse<T>(raw: string, schema: z.ZodType<T>, fallback: T): T {
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

const httpUrl = z.string().trim().regex(/^https?:\/\//i, "仅支持 HTTP 或 HTTPS 链接").url();
const sourceSchema = z.object({ name: z.string().default(""), url: httpUrl });
const stringList = z.array(z.string());
const metaSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));
const itemInput = z.object({
  module: moduleEnum,
  kind: z.enum(["top", "pick"]).default("top"),
  rank: z.number().int().min(0).max(200).default(0),
  title: z.string().min(1).max(300),
  summary: z.string().max(1200).default(""),
  detail: z.string().max(3000).default(""),
  meta: metaSchema.default({}),
  sources: z.array(sourceSchema).max(5).default([]),
  publishedAt: z.string().nullable().default(null),
});

const benefitInput = z.object({
  name: z.string().trim().min(1).max(200),
  provider: z.string().max(100).nullable().default(null),
  category: z.enum(["token", "membership", "deal", "cloud", "gpu", "other"]).default("other"),
  sourceUrl: httpUrl.max(1000).nullable().default(null),
  sourceName: z.string().max(100).nullable().default(null),
  requirement: z.string().max(500).default(""),
  amount: z.string().max(300).default(""),
  deadlineText: z.string().max(100).nullable().default(null),
  deadlineAt: z.string().nullable().default(null),
  difficulty: z.number().int().min(1).max(5).default(2),
  status: z.enum(["available", "pending", "ended"]).default("pending"),
  priority: z.number().int().min(0).max(10).default(0),
  claimTip: z.string().max(1000).default(""),
  notes: z.string().max(1000).default(""),
  tags: z.array(z.string().max(40)).max(12).default([]),
  needsManual: z.boolean().default(false),
  eligible: z.boolean().default(true),
  ineligibleReason: z.string().max(300).default(""),
  watchlist: z.boolean().default(false),
});

function dedupeKey(b: { sourceUrl: string | null; name: string; provider: string | null }) {
  const url = (b.sourceUrl ?? "").trim().toLowerCase().replace(/\/$/, "");
  return url || `${(b.provider ?? "").toLowerCase()}|${b.name.trim().toLowerCase()}`;
}

function shanghaiToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
}
function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function periodWindow(period: string): { key: string; start: string; end: string } {
  const today = shanghaiToday();
  if (period === "daily") return { key: today, start: today, end: today };
  if (period === "weekly") return { key: today, start: addDays(today, -6), end: today };
  return { key: today.slice(0, 7), start: addDays(today, -29), end: today };
}

async function upsertBenefits(ctx: Ctx, list: z.infer<typeof benefitInput>[], origin: "search" | "manual" | "link") {
  const db = ctx.db();
  let added = 0;
  for (const b of list) {
    const key = dedupeKey(b);
    const existing = await db.select().from(schema.benefits).where(eq(schema.benefits.dedupeKey, key));
    const values = {
      name: b.name, provider: b.provider, category: b.category, sourceUrl: b.sourceUrl,
      sourceName: b.sourceName, requirement: b.requirement, amount: b.amount,
      deadlineText: b.deadlineText,
      deadlineAt: b.deadlineAt ? new Date(b.deadlineAt) : null,
      difficulty: b.difficulty, status: b.status, priority: b.priority,
      claimTip: b.claimTip, notes: b.notes, tags: JSON.stringify(b.tags),
      needsManual: b.needsManual ? 1 : 0, eligible: b.eligible ? 1 : 0,
      ineligibleReason: b.ineligibleReason, watchlist: b.watchlist ? 1 : 0,
      lastVerifiedAt: new Date(), updatedAt: new Date(),
    };
    if (existing[0]) {
      // Preserve user marks/archived; refresh factual fields only.
      await db.update(schema.benefits).set(values).where(eq(schema.benefits.id, existing[0].id));
    } else {
      await db.insert(schema.benefits).values({ ...values, dedupeKey: key, origin });
      added++;
    }
  }
  return added;
}

function benefitOut(r: typeof schema.benefits.$inferSelect) {
  const now = Date.now();
  const expired = r.deadlineAt ? r.deadlineAt.getTime() < now : false;
  const expiringSoon = r.deadlineAt ? !expired && r.deadlineAt.getTime() - now < 3 * 864e5 : false;
  return {
    id: r.id, name: r.name, provider: r.provider, category: r.category,
    sourceUrl: r.sourceUrl, sourceName: r.sourceName, requirement: r.requirement,
    amount: r.amount, deadlineText: r.deadlineText,
    deadlineAt: r.deadlineAt ? r.deadlineAt.toISOString() : null,
    difficulty: r.difficulty,
    status: expired && r.status !== "ended" ? "ended" : expiringSoon && r.status === "available" ? "expiring" : r.status,
    priority: r.priority, claimTip: r.claimTip, notes: r.notes,
    tags: safeJsonParse(r.tags, stringList, []),
    needsManual: r.needsManual === 1, eligible: r.eligible === 1,
    ineligibleReason: r.ineligibleReason, watchlist: r.watchlist === 1,
    userMark: r.userMark, fav: r.fav === 1, origin: r.origin,
    archived: r.archived === 1 || expired,
    firstSeenAt: r.firstSeenAt.toISOString(),
  };
}

const benefitOutSchema = z.object({
  id: z.number(), name: z.string(), provider: z.string().nullable(), category: z.string(),
  sourceUrl: z.string().nullable(), sourceName: z.string().nullable(),
  requirement: z.string(), amount: z.string(), deadlineText: z.string().nullable(),
  deadlineAt: z.string().nullable(), difficulty: z.number(), status: z.string(),
  priority: z.number(), claimTip: z.string(), notes: z.string(), tags: z.array(z.string()),
  needsManual: z.boolean(), eligible: z.boolean(), ineligibleReason: z.string(),
  watchlist: z.boolean(), userMark: z.string(), fav: z.boolean(), origin: z.string(),
  archived: z.boolean(), firstSeenAt: z.string(),
});


/* ---------- Xianyu （闲鱼好价） ---------- */
const xianyuFilterSchema = z.object({
  categories: z.array(z.string().max(40)).max(11).default([]),
  keyword: z.string().max(200).default(""),
  excludeKeywords: z.string().max(200).default(""),
  location: z.string().max(40).default(""),
  priceMin: z.number().min(0).nullable().default(null),
  priceMax: z.number().min(0).nullable().default(null),
  conditions: z.array(z.string().max(20)).max(4).default([]),
  freeShippingOnly: z.boolean().default(false),
  goodCreditOnly: z.boolean().default(false),
  escrowOnly: z.boolean().default(false),
  sellerType: z.enum(["any", "personal", "merchant"]).default("any"),
  sort: z.enum(["value", "priceAsc", "newest"]).default("value"),
});
type XianyuFilter = z.infer<typeof xianyuFilterSchema>;
const EMPTY_XIANYU_FILTER: XianyuFilter = {
  categories: [],
  keyword: "",
  excludeKeywords: "",
  location: "",
  priceMin: null,
  priceMax: null,
  conditions: [],
  freeShippingOnly: false,
  goodCreditOnly: false,
  escrowOnly: false,
  sellerType: "any",
  sort: "value",
};

async function loadXianyuFilter(ctx: Ctx): Promise<XianyuFilter> {
  const rows = await ctx.db().select().from(schema.settings).where(eq(schema.settings.key, "xianyu_filter"));
  if (!rows[0]) return EMPTY_XIANYU_FILTER;
  return safeJsonParse(rows[0].value, xianyuFilterSchema, EMPTY_XIANYU_FILTER);
}
function xianyuFilterActive(f: XianyuFilter) { return f.categories.length > 0 || f.keyword.trim().length > 0; }

// Only successful imports replace the displayed batch.
const xianyuStateSchema = z.object({
  status: z.enum(["idle", "pending", "running", "done", "failed"]).default("idle"),
  startedAt: z.string().nullable().default(null),
  finishedAt: z.string().nullable().default(null),
  note: z.string().default(""),
});
type XianyuSearchState = z.infer<typeof xianyuStateSchema>;
const xianyuReportSchema = z.object({
  parsed: z.array(z.object({ label: z.string(), value: z.string() })),
  evidence: stringList, checklist: stringList,
  discountPct: z.number().nullable(),
});
const XY_SEARCH_TIMEOUT_MS = 30 * 60 * 1000;
async function loadXianyuSearchState(ctx: Ctx): Promise<XianyuSearchState> {
  const rows = await ctx.db().select().from(schema.settings)
    .where(eq(schema.settings.key, "xianyu_search_state"));
  const idle: XianyuSearchState = { status: "idle", startedAt: null, finishedAt: null, note: "" };
  if (!rows[0]) return idle;
  const state = safeJsonParse(rows[0].value, xianyuStateSchema, idle);
  if ((state.status === "running" || state.status === "pending") && state.startedAt
    && Date.now() - new Date(state.startedAt).getTime() > XY_SEARCH_TIMEOUT_MS) {
    const failed: XianyuSearchState = {
      status: "failed", startedAt: state.startedAt, finishedAt: new Date().toISOString(),
      note: state.status === "pending"
        ? "外部脚本未领取任务，已保留原批次。"
        : "检索超时，已保留原批次。",
    };
    await saveXianyuSearchState(ctx, failed);
    return failed;
  }
  return state;
}
async function saveXianyuSearchState(ctx: Ctx, state: XianyuSearchState) {
  const value = JSON.stringify(state);
  await ctx.db().insert(schema.settings)
    .values({ key: "xianyu_search_state", value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
}
function xianyuFilterText(f: XianyuFilter) {
  return [
    f.categories.length ? `类别：${f.categories.join("、")}` : "",
    f.keyword.trim() ? `关键词/型号：${f.keyword.trim()}` : "",
    f.excludeKeywords.trim() ? `排除词：${f.excludeKeywords.trim()}` : "",
    f.location.trim() ? `地区：${f.location.trim()}` : "",
    f.priceMin !== null || f.priceMax !== null ? `价格区间：${f.priceMin ?? "不限"} ~ ${f.priceMax ?? "不限"} 元` : "",
    f.conditions.length ? `成色：${f.conditions.join("、")}` : "",
    f.freeShippingOnly ? "只要包邮" : "",
    f.goodCreditOnly ? "只看信用极好/优秀" : "",
    f.escrowOnly ? "只看验货宝/保障" : "",
    f.sellerType !== "any" ? `卖家类型：${f.sellerType === "personal" ? "个人" : "商家"}` : "",
    `排序偏好：${f.sort === "value" ? "性价比" : f.sort === "priceAsc" ? "价格低到高" : "最新发布"}`,
  ].filter(Boolean).join("；");
}
const xianyuListingInput = z.object({
  title: z.string().min(1).max(300),
  category: z.string().max(40).default(""),
  price: z.number().min(0).nullable().default(null),
  condition: z.string().max(20).default(""),
  location: z.string().max(60).default(""),
  publishedAt: z.string().nullable().default(null),
  url: httpUrl.max(1000),
  marketRefPrice: z.number().min(0).nullable().default(null),
  marketRefSource: z.string().max(300).default(""),
  whyGood: z.string().max(300).default(""),
  riskLevel: z.enum(["low", "medium", "high"]).default("medium"),
  riskNotes: z.array(z.string().max(300)).max(8).default([]),
  sellerType: z.string().max(20).default(""),
  freeShipping: z.boolean().nullable().default(null),
});

const publicSettings=z.object({city:z.string(),hasApiKey:z.boolean(),apiKeyHint:z.string(),baseUrl:z.string(),model:z.string(),enableScheduler:z.boolean()});
type XianyuOwner = "search" | "sweep" | "login";
let xianyuSearchActive: XianyuOwner | null = null;
function releaseXianyu(owner: XianyuOwner) {
  if (xianyuSearchActive === owner) xianyuSearchActive = null;
}

const hotVideoItemSchema = z.object({
  id: z.string(),
  platform: z.enum(["bilibili", "douyin"]),
  videoId: z.string(),
  title: z.string(),
  author: z.string(),
  cover: z.string(),
  url: z.string(),
  embedUrl: z.string().nullable(),
  playable: z.boolean(),
  playCount: z.number().nullable(),
  likeCount: z.number().nullable(),
  hotValue: z.number().nullable(),
  videoCount: z.number().nullable(),
  durationSec: z.number().nullable(),
  category: z.string(),
  desc: z.string(),
  publishedAt: z.string().nullable(),
});
const hotVideosSchema = z.object({
  updatedAt: z.string().nullable(),
  douyinPlayableCount: z.number(),
  douyinNote: z.string(),
  bilibili: z.array(hotVideoItemSchema),
  douyin: z.array(hotVideoItemSchema),
});

export const Actions = {
  getSettings:defineAction({description:"读取设置",request:z.object({}),response:publicSettings,async handler(){return settings()}}),
  saveSettings: defineAction({
    description: "保存设置",
    request: settingsInput,
    response: publicSettings,
    async handler(_, args) {
      const city = args.city?.trim();
      const changed = city !== undefined && city !== getSetting("city");
      saveSettings({ ...args, city });
      if (changed) putSetting("city_coords", "null");
      return settings();
    },
  }),
  getRefreshStatus:defineAction({description:"采集状态",request:z.object({period:periodEnum}),response:refreshSchema,async handler(_,args){return status(args.period)}}),
  getDashboard: defineAction({
    description: "Returns the dashboard for one period: overview, edition items, benefits, bills, marks and city setting.",
    request: z.object({ period: periodEnum.default("daily"), editionKey: z.string().nullable().default(null) }),
    response: z.object({
      today: z.string(), city: z.string(),
      editions: z.array(z.object({ periodKey: z.string(), rangeStart: z.string(), rangeEnd: z.string(), generatedAt: z.string() })),
      edition: z.object({
        periodKey: z.string(), rangeStart: z.string(), rangeEnd: z.string(),
        mustWatch: z.array(z.string()), githubTrend: z.string(), newsTrend: z.string(),
        benefitSummary: z.string(), generatedAt: z.string(),
      }).nullable(),
      items: z.array(z.object({
        id: z.number(), module: z.string(), kind: z.string(), rank: z.number(),
        title: z.string(), summary: z.string(), detail: z.string(),
        meta: metaSchema,
        sources: z.array(sourceSchema), publishedAt: z.string().nullable(), isRepeat: z.boolean(),
      })),
      benefits: z.array(benefitOutSchema),
      bills: z.array(z.object({
        id: z.number(), name: z.string(), kind: z.string(), amount: z.string(),
        dueDate: z.string(), autoRenew: z.boolean(), note: z.string(), done: z.boolean(),
      })),
      marks: z.array(z.object({ itemKey: z.string(), state: z.string(), fav: z.boolean(), title: z.string(), url: z.string() })),
    }),
    async handler(ctx, args) {
      const db = ctx.db();
      const cityRows = await db.select().from(schema.settings).where(eq(schema.settings.key, "city"));
      const eds = await db.select().from(schema.editions)
        .where(eq(schema.editions.period, args.period)).orderBy(desc(schema.editions.generatedAt)).limit(30);
      const chosen = (args.editionKey ? eds.find((e) => e.periodKey === args.editionKey) : undefined) ?? eds[0] ?? null;
      const items = chosen
        ? await db.select().from(schema.intelItems).where(eq(schema.intelItems.editionId, chosen.id)).orderBy(asc(schema.intelItems.rank))
        : [];
      const bens = await db.select().from(schema.benefits).orderBy(desc(schema.benefits.priority), desc(schema.benefits.firstSeenAt));
      const billRows = await db.select().from(schema.bills).orderBy(asc(schema.bills.dueDate));
      const markRows = await db.select().from(schema.marks);
      return {
        today: shanghaiToday(),
        city: cityRows[0]?.value ?? "",
        editions: eds.map((e) => ({ periodKey: e.periodKey, rangeStart: e.rangeStart, rangeEnd: e.rangeEnd, generatedAt: e.generatedAt.toISOString() })),
        edition: chosen ? {
          periodKey: chosen.periodKey, rangeStart: chosen.rangeStart, rangeEnd: chosen.rangeEnd,
          mustWatch: safeJsonParse(chosen.mustWatch, stringList, []).slice(0, 3),
          githubTrend: chosen.githubTrend, newsTrend: chosen.newsTrend,
          benefitSummary: chosen.benefitSummary, generatedAt: chosen.generatedAt.toISOString(),
        } : null,
        items: items.map((i) => ({
          id: i.id, module: i.module, kind: i.kind, rank: i.rank, title: i.title,
          // Older editions sometimes included README badges as a second paragraph.
          summary: i.module === "github"
            ? i.summary.replace(/进一步来看，(?:\[\]\(|\[!\[).*$/u, "")
            : i.summary,
          detail: i.detail,
          meta: safeJsonParse(i.meta, metaSchema, {}),
          sources: safeJsonParse(i.sources, z.array(sourceSchema), []),
          publishedAt: i.publishedAt, isRepeat: i.isRepeat === 1,
        })),
        benefits: bens.map(benefitOut),
        bills: billRows.map((b) => ({
          id: b.id, name: b.name, kind: b.kind, amount: b.amount, dueDate: b.dueDate,
          autoRenew: b.autoRenew === 1, note: b.note, done: b.done === 1,
        })),
        marks: markRows.map((m) => ({ itemKey: m.itemKey, state: m.state, fav: m.fav === 1, title: m.title, url: m.url })),
      };
    },
  }),

  refreshPeriod: defineAction({
    description: "Starts a background research task that gathers real intel for the given period and saves it via saveEdition.",
    request: z.object({ period: periodEnum }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(_, args) {
      return startRefresh(args.period);
    },
  }),

  saveEdition: defineAction({
    description: "Saves one period edition (intel items, trends, must-watch) and upserts benefits with dedupe. Called by the refresh research task.",
    request: z.object({
      period: periodEnum, periodKey: z.string().min(1), rangeStart: z.string(), rangeEnd: z.string(),
      mustWatch: z.array(z.string().max(300)).max(3).default([]),
      githubTrend: z.string().max(2000).default(""), newsTrend: z.string().max(2000).default(""),
      benefitSummary: z.string().max(1000).default(""),
      items: z.array(itemInput).max(200).default([]),
      benefits: z.array(benefitInput).max(40).default([]),
    }),
    response: z.object({ ok: z.boolean(), itemCount: z.number(), newBenefits: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db();
      // Previous same-period edition items, for repeat markers across all modules.
      const prevEds = await db.select().from(schema.editions)
        .where(eq(schema.editions.period, args.period)).orderBy(desc(schema.editions.generatedAt));
      const prev = prevEds.find((e) => e.periodKey !== args.periodKey);
      const prevKeys = new Set<string>();
      if (prev) {
        const prevItems = await db.select().from(schema.intelItems).where(eq(schema.intelItems.editionId, prev.id));
        for (const pi of prevItems) {
          prevKeys.add(`${pi.module}|${pi.title.trim().toLowerCase()}`);
          const srcs = safeJsonParse(pi.sources, z.array(sourceSchema), []);
          if (srcs[0]?.url) prevKeys.add(`${pi.module}|${srcs[0].url.trim().toLowerCase()}`);
        }
      }
      const existing = prevEds.find((e) => e.periodKey === args.periodKey);
      let editionId: number;
      const edValues = {
        period: args.period, periodKey: args.periodKey, rangeStart: args.rangeStart, rangeEnd: args.rangeEnd,
        mustWatch: JSON.stringify(args.mustWatch.slice(0, 3)), githubTrend: args.githubTrend,
        newsTrend: args.newsTrend, benefitSummary: args.benefitSummary, generatedAt: new Date(),
      };
      if (existing) {
        editionId = existing.id;
        await db.update(schema.editions).set(edValues).where(eq(schema.editions.id, editionId));
        await db.delete(schema.intelItems).where(eq(schema.intelItems.editionId, editionId));
      } else {
        const [ins] = await db.insert(schema.editions).values(edValues).returning();
        if (!ins) throw new Error("saveEdition: insert failed");
        editionId = ins.id;
      }
      for (const it of args.items) {
        const titleKey = `${it.module}|${it.title.trim().toLowerCase()}`;
        const urlKey = it.sources[0]?.url ? `${it.module}|${it.sources[0].url.trim().toLowerCase()}` : "";
        const repeated = prevKeys.has(titleKey) || (!!urlKey && prevKeys.has(urlKey));
        await db.insert(schema.intelItems).values({
          editionId, module: it.module, kind: it.kind, rank: it.rank, title: it.title,
          summary: it.summary, detail: it.detail, meta: JSON.stringify(it.meta),
          sources: JSON.stringify(it.sources), publishedAt: it.publishedAt,
          isRepeat: repeated ? 1 : 0,
        });
      }
      const newBenefits = await upsertBenefits(ctx, args.benefits, "search");

      return { ok: true, itemCount: args.items.length, newBenefits };
    },
  }),

  searchLocations: defineAction({
    description: "查询中国省市区县及坐标",
    request: z.object({ query: z.string().trim().min(1).max(60), autocomplete: z.boolean().optional() }),
    response: z.array(locationSchema),
    async handler(_, { query, autocomplete }) { return searchLocations(query, autocomplete); },
  }),

  reverseLocation: defineAction({
    description: "根据经纬度识别天气地区",
    request: coordsSchema,
    response: locationSchema,
    async handler(_, { latitude, longitude }) { return reverseLocation(latitude, longitude); },
  }),

  detectIpLocation: defineAction({
    description: "通过网络出口 IP 查询天气地区与坐标",
    request: z.object({}),
    response: locationSchema,
    async handler() { return detectIpLocation(); },
  }),

  setCity: defineAction({
    description: "设置或清空天气地区与经纬度",
    request: z.object({
      city: z.string().trim().max(60),
      latitude: coordsSchema.shape.latitude.nullish(),
      longitude: coordsSchema.shape.longitude.nullish(),
    }).refine(a => (a.latitude == null) === (a.longitude == null), "经纬度需同时填写"),
    response: z.object({ ok: z.boolean(), city: z.string() }),
    async handler(_, { city, latitude, longitude }) {
      putSetting("city", city);
      putSetting("city_coords", JSON.stringify(city && latitude != null && longitude != null
        ? { latitude, longitude } : null));
      return { ok: true, city };
    },
  }),

  getWeather: defineAction({
    description: "Returns real weather for the configured city (cached 1h); empty when no city is set.",
    request: z.object({}),
    response: z.object({
      city: z.string(), asOf: z.string().nullable(), error: z.string().nullable(),
      location: z.string().nullable(), description: z.string().nullable(),
      temperature: z.number().nullable(), feelsLike: z.number().nullable(),
      high: z.number().nullable(), low: z.number().nullable(),
      precipitationChance: z.number().nullable(), wind: z.string().nullable(),
      alerts: z.array(z.string()),
      forecast: z.array(z.object({
        date: z.string().nullable(), summary: z.string().nullable(),
        high: z.number().nullable(), low: z.number().nullable(),
        precipitationChance: z.number().nullable(),
      })),
    }),
    async handler(ctx) {
      const db = ctx.db();
      const city = getSetting("city") ?? "";
      const coords = safeJsonParse(getSetting("city_coords") ?? "null", coordsSchema.nullable(), null);
      const cacheKey = coords ? JSON.stringify([city, coords.latitude, coords.longitude]) : city;
      const empty = {
        city, asOf: null, error: null, location: null, description: null, temperature: null,
        feelsLike: null, high: null, low: null, precipitationChance: null, wind: null,
        alerts: [] as string[], forecast: [] as { date: string | null; summary: string | null; high: number | null; low: number | null; precipitationChance: number | null }[],
      };
      if (!city) return empty;
      const cache = await db.select().from(schema.weatherCache).where(eq(schema.weatherCache.city, cacheKey));
      if (cache[0] && Date.now() - cache[0].fetchedAt.getTime() < 3600e3) {
        return { ...JSON.parse(cache[0].payload), city, asOf: cache[0].fetchedAt.toISOString(), error: null };
      }
      try {
        const payload = await weather(city, coords);
        const fetchedAt = new Date();
        await db.insert(schema.weatherCache).values({ city: cacheKey, payload: JSON.stringify(payload), fetchedAt })
          .onConflictDoUpdate({ target: schema.weatherCache.city, set: { payload: JSON.stringify(payload), fetchedAt } });
        return { ...payload, city, asOf: fetchedAt.toISOString(), error: null };
      } catch {
        if (cache[0]) return { ...JSON.parse(cache[0].payload), city, asOf: cache[0].fetchedAt.toISOString(), error: "天气刷新失败，显示上次数据" };
        return { ...empty, error: "天气获取失败，请稍后重试" };
      }
    },
  }),

  upsertBill: defineAction({
    description: "Creates or updates a manual bill/renewal/DDL entry.",
    request: z.object({
      id: z.number().nullable().default(null),
      name: z.string().trim().min(1, "名称不能为空").max(100),
      kind: z.enum(["bill", "ddl"]).default("bill"),
      amount: z.string().max(50).default(""),
      dueDate: dueDateSchema,
      autoRenew: z.boolean().default(false),
      note: z.string().max(300).default(""),
    }),
    response: z.object({ ok: z.boolean(), id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db();
      const values = { name: args.name, kind: args.kind, amount: args.amount, dueDate: args.dueDate, autoRenew: args.autoRenew ? 1 : 0, note: args.note };
      let id = args.id ?? 0;
      if (args.id) await db.update(schema.bills).set(values).where(eq(schema.bills.id, args.id));
      else {
        const [ins] = await db.insert(schema.bills).values(values).returning();
        if (!ins) throw new Error("upsertBill: insert failed");
        id = ins.id;
      }

      return { ok: true, id };
    },
  }),

  deleteBill: defineAction({
    description: "Deletes a manual bill/DDL entry.",
    request: z.object({ id: z.number() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db().delete(schema.bills).where(eq(schema.bills.id, args.id));

      return { ok: true };
    },
  }),

  toggleBillDone: defineAction({
    description: "Marks a bill/DDL entry done or not done.",
    request: z.object({ id: z.number(), done: z.boolean() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db().update(schema.bills).set({ done: args.done ? 1 : 0 }).where(eq(schema.bills.id, args.id));

      return { ok: true };
    },
  }),

  markItem: defineAction({
    description: "Sets read/ignored state and/or favorite flag for an intel item, keyed by its source URL.",
    request: z.object({
      itemKey: z.string().min(1).max(1000), title: z.string().max(300).default(""),
      url: httpUrl.max(1000).or(z.literal("")).default(""),
      state: z.enum(["none", "read", "ignored"]).nullable().default(null),
      fav: z.boolean().nullable().default(null),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db();
      const existing = await db.select().from(schema.marks).where(eq(schema.marks.itemKey, args.itemKey));
      const cur = existing[0];
      const values = {
        itemKey: args.itemKey,
        state: args.state ?? cur?.state ?? "none",
        fav: (args.fav ?? (cur ? cur.fav === 1 : false)) ? 1 : 0,
        title: args.title || cur?.title || "", url: args.url || cur?.url || "",
        updatedAt: new Date(),
      };
      await db.insert(schema.marks).values(values)
        .onConflictDoUpdate({ target: schema.marks.itemKey, set: values });

      return { ok: true };
    },
  }),

  upsertBenefit: defineAction({
    description: "Creates or edits a benefit entry manually (deduped by source URL).",
    request: z.object({ id: z.number().nullable().default(null), benefit: benefitInput }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db();
      if (args.id) {
        const b = args.benefit;
        await db.update(schema.benefits).set({
          name: b.name, provider: b.provider, category: b.category, sourceUrl: b.sourceUrl,
          sourceName: b.sourceName, requirement: b.requirement, amount: b.amount,
          deadlineText: b.deadlineText, deadlineAt: b.deadlineAt ? new Date(b.deadlineAt) : null,
          difficulty: b.difficulty, status: b.status, priority: b.priority, claimTip: b.claimTip,
          notes: b.notes, tags: JSON.stringify(b.tags), needsManual: b.needsManual ? 1 : 0,
          eligible: b.eligible ? 1 : 0, ineligibleReason: b.ineligibleReason,
          watchlist: b.watchlist ? 1 : 0, dedupeKey: dedupeKey(b), updatedAt: new Date(),
        }).where(eq(schema.benefits.id, args.id));
      } else {
        await upsertBenefits(ctx, [args.benefit], "manual");
      }

      return { ok: true };
    },
  }),

  parseBenefit: defineAction({
    description: "Parses a pasted activity link or description text into a benefit entry and saves it.",
    request: z.object({ text: z.string().trim().min(4, "请粘贴活动链接或介绍文字").max(4000) }),
    response: z.object({ ok: z.boolean(), name: z.string() }),
    async handler(ctx, args) {
      const parsed = await complete(
        `把下面这段活动链接或介绍文字解析成一条福利条目。只提取文字中真实出现的信息，查不到的字段留空/null，不要编造。用户没有海外手机号和海外支付方式、不是学生或教师：若活动要求海外绑卡/海外验证或学生/教师资格，eligible=false 并在 ineligibleReason 说明。tags 从「无需信用卡/需绑卡/自动续费/地区限制/学生教师专属/限量/长期免费」中选。category 从 token/membership/deal/cloud/gpu/other 中选。\n\n${args.text}`,
        benefitInput, benefit(args.text));
      await upsertBenefits(ctx, [parsed], "link");

      return { ok: true, name: parsed.name };
    },
  }),

  markBenefit: defineAction({
    description: "Sets claimed/ignored/read mark or favorite on a benefit.",
    request: z.object({
      id: z.number(),
      userMark: z.enum(["none", "claimed", "ignored", "read"]).nullable().default(null),
      fav: z.boolean().nullable().default(null),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db();
      const set: { userMark?: "none" | "claimed" | "ignored" | "read"; fav?: number; updatedAt: Date } = { updatedAt: new Date() };
      if (args.userMark) set.userMark = args.userMark;
      if (args.fav !== null) set.fav = args.fav ? 1 : 0;
      await db.update(schema.benefits).set(set).where(eq(schema.benefits.id, args.id));

      return { ok: true };
    },
  }),

  archiveBenefit: defineAction({
    description: "Archives or restores a benefit entry.",
    request: z.object({ id: z.number(), archived: z.boolean() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db().update(schema.benefits)
        .set({ archived: args.archived ? 1 : 0, updatedAt: new Date() })
        .where(eq(schema.benefits.id, args.id));

      return { ok: true };
    },
  }),

  deleteBenefit: defineAction({
    description: "Deletes a benefit entry permanently.",
    request: z.object({ id: z.number() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db().delete(schema.benefits).where(eq(schema.benefits.id, args.id));

      return { ok: true };
    },
  }),

  getXianyu: defineAction({
    description: "Returns saved Xianyu filter, current listings (last successful batch), link analyses, last successful search note/time and latest attempt state.",
    request: z.object({}),
    response: z.object({
      filter: xianyuFilterSchema,
      filterActive: z.boolean(),
      lastSearchNote: z.string(),
      lastSearchAt: z.string().nullable(),
      searchState: xianyuStateSchema,
      listings: z.array(z.object({
        id: z.number(), title: z.string(), category: z.string(), price: z.number().nullable(),
        condition: z.string(), location: z.string(), publishedAt: z.string().nullable(), url: z.string(),
        marketRefPrice: z.number().nullable(), marketRefSource: z.string(), discountPct: z.number().nullable(),
        whyGood: z.string(), riskLevel: z.string(), riskNotes: z.array(z.string()),
        sellerType: z.string(), freeShipping: z.boolean().nullable(), fetchedAt: z.string(),
      })),
      analyses: z.array(z.object({
        id: z.number(), inputText: z.string(), title: z.string(), price: z.number().nullable(),
        marketRefPrice: z.number().nullable(), conclusion: z.string(), riskLevel: z.string(),
        report: xianyuReportSchema,
        createdAt: z.string(),
      })),
    }),
    async handler(ctx) {
      const db = ctx.db();
      const filter = await loadXianyuFilter(ctx);
      const noteRows = await db.select().from(schema.settings).where(eq(schema.settings.key, "xianyu_last_search"));
      const last = safeJsonParse(noteRows[0]?.value ?? "{}", z.object({
        note: z.string().default(""), at: z.string().nullable().default(null),
      }), { note: "", at: null });
      let { note: lastSearchNote, at: lastSearchAt } = last;
      const rows = await db.select().from(schema.xianyuListings).orderBy(asc(schema.xianyuListings.id)).limit(50);
      const ans = await db.select().from(schema.xianyuAnalyses).orderBy(desc(schema.xianyuAnalyses.id)).limit(20);
      // lastSearch* is the last SUCCESSFUL search (note + time). If a batch
      // exists but that record is missing, derive it from the batch itself
      // so the UI can always show when the displayed listings were fetched.
      if (rows.length > 0 && !lastSearchAt) {
        const latest = rows.reduce((max, r) => Math.max(max, r.fetchedAt.getTime()), 0);
        lastSearchAt = latest ? new Date(latest).toISOString() : null;
      }
      if (rows.length > 0 && !lastSearchNote) {
        lastSearchNote = `导入，共获取 ${rows.length} 条闲鱼在售商品。`;
      }
      let searchState = await loadXianyuSearchState(ctx);
      // Searches completed before search-state tracking existed still show as done.
      if (searchState.status === "idle" && lastSearchAt) {
        searchState = { status: "done", startedAt: null, finishedAt: lastSearchAt, note: lastSearchNote };
      }
      return {
        filter, filterActive: xianyuFilterActive(filter), lastSearchNote, lastSearchAt, searchState,
        listings: rows.map((r) => ({
          id: r.id, title: r.title, category: r.category, price: r.price, condition: r.condition,
          location: r.location, publishedAt: r.publishedAt, url: r.url,
          marketRefPrice: r.marketRefPrice, marketRefSource: r.marketRefSource,
          discountPct: r.price !== null && r.marketRefPrice ? Math.round((1 - r.price / r.marketRefPrice) * 100) : null,
          whyGood: r.whyGood, riskLevel: r.riskLevel,
          riskNotes: safeJsonParse(r.riskNotes, stringList, []),
          sellerType: r.sellerType, freeShipping: r.freeShipping === null ? null : r.freeShipping === 1,
          fetchedAt: r.fetchedAt.toISOString(),
        })),
        analyses: ans.map((a) => ({
          id: a.id, inputText: a.inputText, title: a.title, price: a.price,
          marketRefPrice: a.marketRefPrice, conclusion: a.conclusion, riskLevel: a.riskLevel,
          report: safeJsonParse(a.report, xianyuReportSchema, {
            parsed: [], evidence: [], checklist: [], discountPct: null,
          }),
          createdAt: a.createdAt.toISOString(),
        })),
      };
    },
  }),

  saveXianyuFilter: defineAction({
    description: "Persists the user's Xianyu filter (categories, keyword, price, condition, shipping, seller, sort).",
    request: z.object({ filter: xianyuFilterSchema }),
    response: z.object({ ok: z.boolean(), filterActive: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db();
      const value = JSON.stringify(args.filter);
      await db.insert(schema.settings).values({ key: "xianyu_filter", value })
        .onConflictDoUpdate({ target: schema.settings.key, set: { value } });

      return { ok: true, filterActive: xianyuFilterActive(args.filter) };
    },
  }),

  refreshXianyu: defineAction({
    description: "Starts an immediate local Chrome Xianyu search using the saved filter and saves real listings back.",
    request: z.object({}),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx) {
      const filter = await loadXianyuFilter(ctx);
      if (xianyuSearchActive) {
        return { ok: true, message: "闲鱼后台检索正在运行中，请稍候完成后再试。" };
      }
      if (!xianyuFilterActive(filter)) {
        return { ok: false, message: "请先选择数码产品类别或填写型号关键词，再点「保存并立即检索闲鱼」。" };
      }

      const startedAt = new Date().toISOString();
      const filterText = xianyuFilterText(filter);
      const note = `正在后台静默检索闲鱼（${filterText}），约 5–10 秒后直接显示在下方…`;
      xianyuSearchActive = "search";
      try {
        await saveXianyuSearchState(ctx, { status: "running", startedAt, finishedAt: null, note });
      } catch (error) {
        releaseXianyu("search");
        throw error;
      }

      void searchXianyuViaChrome(filter, shanghaiToday())
        .then(async (res) => {
          const action = Actions.saveXianyuListings;
          if (res.ok) {
            await action.handler(context, action.request.parse({ listings: res.listings, note: res.note.slice(0, 500), clear: false }));
          } else {
            await action.handler(context, action.request.parse({ listings: [], note: res.note.slice(0, 500), clear: false }));
          }
        })
        .catch(async (e) => {
          const msg = e instanceof Error && e.message ? e.message : String(e || "本机 Chrome 检索异常");
          const action = Actions.saveXianyuListings;
          await action.handler(context, action.request.parse({ listings: [], note: `检索失败：${msg}`.slice(0, 500), clear: false }));
        })
        .finally(() => releaseXianyu("search"));

      return { ok: true, message: note };
    },
  }),

  openXianyuLogin: defineAction({
    description: "Opens a dedicated Chrome window once so the user can scan QR to log into Xianyu.",
    request: z.object({}),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler() {
      if (xianyuSearchActive) return { ok: false, message: "闲鱼后台正忙，请在当前任务结束后再打开登录窗口。" };
      xianyuSearchActive = "login";
      try {
        return await openXianyuLoginWindow();
      } finally {
        releaseXianyu("login");
      }
    },
  }),

  claimXianyuPending: defineAction({
    description: "Executor-only: atomically claims a queued Xianyu search request (pending -> running) and returns the saved filter to search with. Returns claimed=false when there is nothing queued.",
    request: z.object({}),
    response: z.object({
      claimed: z.boolean(), filter: xianyuFilterSchema, filterText: z.string(),
    }),
    async handler(ctx) {
      const filter = await loadXianyuFilter(ctx);
      const state = await loadXianyuSearchState(ctx);
      if (state.status !== "pending") {
        return { claimed: false, filter, filterText: xianyuFilterText(filter) };
      }
      await saveXianyuSearchState(ctx, {
        status: "running", startedAt: new Date().toISOString(), finishedAt: null,
        note: `外部脚本正在检索闲鱼（${xianyuFilterText(filter)}），完成后自动写入本页；新结果到达前保留当前商品批次。`,
      });

      return { claimed: true, filter, filterText: xianyuFilterText(filter) };
    },
  }),

  saveXianyuListings: defineAction({
    description: "Import listings, preserving the previous batch on empty results unless explicitly cleared.",
    request: z.object({
      listings: z.array(xianyuListingInput).max(30).default([]),
      note: z.string().max(500).default(""),
      clear: z.boolean().default(false),
    }),
    response: z.object({ ok: z.boolean(), count: z.number(), preserved: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db();
      const existing = await db.select().from(schema.xianyuListings);
      const finishedAt = new Date().toISOString();
      const prev = await loadXianyuSearchState(ctx);


      // Only explicit clear requests may empty the list.
      if (args.listings.length === 0 && !args.clear) {
        const reason = args.note.trim()
          || "本次检索未获取到闲鱼在售商品。";
        const note = existing.length > 0
          ? `${reason} 已保留上一批 ${existing.length} 条商品，获取时间不变。`
          : reason;
        await saveXianyuSearchState(ctx, {
          status: "failed", startedAt: prev.startedAt, finishedAt, note,
        });

        return { ok: true, count: existing.length, preserved: existing.length > 0 };
      }

      await db.delete(schema.xianyuListings);
      for (const l of args.listings.slice(0, 30)) {
        await db.insert(schema.xianyuListings).values({
          title: l.title, category: l.category, price: l.price, condition: l.condition,
          location: l.location, publishedAt: l.publishedAt, url: l.url,
          marketRefPrice: l.marketRefPrice, marketRefSource: l.marketRefSource,
          whyGood: l.whyGood, riskLevel: l.riskLevel, riskNotes: JSON.stringify(l.riskNotes),
          sellerType: l.sellerType, freeShipping: l.freeShipping === null ? null : l.freeShipping ? 1 : 0,
          fetchedAt: new Date(),
        });
      }
      const count = Math.min(args.listings.length, 30);
      const note = args.note.trim()
        || (count > 0
          ? `导入完成，共获取 ${count} 条闲鱼在售商品。`
          : "已清空闲鱼商品列表。");
      // xianyu_last_search records the last SUCCESSFUL search only.
      if (count > 0) {
        const value = JSON.stringify({ note, at: finishedAt });
        await db.insert(schema.settings).values({ key: "xianyu_last_search", value })
          .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
      } else {
        await db.delete(schema.settings).where(eq(schema.settings.key, "xianyu_last_search"));
      }
      await saveXianyuSearchState(ctx, {
        status: "done", startedAt: prev.startedAt, finishedAt, note,
      });

      return { ok: true, count, preserved: false };
    },
  }),

  analyzeXianyuLink: defineAction({
    description: "Analyzes a pasted Xianyu link/share text for risks and saves a structured report.",
    request: z.object({
      text: z.string().trim().min(4, "请粘贴闲鱼商品链接或分享文案").max(4000),
      marketRefPrice: z.number().min(0).nullable().default(null),
    }),
    response: z.object({ ok: z.boolean(), id: z.number(), conclusion: z.string(), riskLevel: z.string() }),
    async handler(ctx, args) {
      const parsed = await complete(
        `解析下面这段闲鱼商品链接或分享文案。只提取文字中真实出现的信息，链接本身无法打开时不要猜测商品内容，查不到的字段填空字符串或 null。riskSignals 只列文字中确有证据的风险信号（站外引流、定金/先付款、拒绝验货宝/平台担保、翻新/扩容/换屏等暗病词、账号找回、描述矛盾等），没有就空数组。\n\n${args.text}`,
        z.object({
          title: z.string().max(300).default(""),
          price: z.number().nullable().default(null),
          condition: z.string().max(50).default(""),
          location: z.string().max(60).default(""),
          sellerInfo: z.string().max(300).default(""),
          description: z.string().max(1000).default(""),
          riskSignals: z.array(z.string().max(300)).max(10).default([]),
        }), listing(args.text),
      );
      const text = args.text;
      const evidence: string[] = [...parsed.riskSignals];
      let score = 0;
      const rules: [RegExp, string, number][] = [
        [/微信|vx|v信|QQ|qq|手机号|加我|私聊加|站外/, "出现站外联系引流（微信/QQ/手机号等），脱离平台沟通风险高", 3],
        [/定金|押金|先付款|先打款|预付|付一半/, "要求定金/押金/先付款，常见诈骗套路", 3],
        [/不走验货宝|拒绝验货|不走平台|线下交易|当面打款/, "拒绝平台担保或验货宝，售后无保障", 3],
        [/翻新|组装机|扩容|换屏|换过|维修过|拆修|组装/, "含翻新/组装/扩容/换屏等暗病提示词", 2],
        [/账号|帐号|找回|实名.*出售|游戏号/, "账号类商品存在找回风险", 2],
        [/急出|亏本|清仓|内部价|渠道价|走私|水货无保/, "低价话术（急出/亏本/渠道价等），需核实来源", 1],
      ];
      for (const [re, msg, pts] of rules) if (re.test(text)) { evidence.push(msg); score += pts; }

      // Seller reputation risk evaluation
      const sellerCombined = `${parsed.sellerInfo} ${text}`;
      let sellerRiskText = "";
      if (/信用较差|信用一般|未授权芝麻信用|未实名|新注册|新号|0成交|零成交|差评多|纠纷|被举报/.test(sellerCombined)) {
        sellerRiskText = "高风险（文案出现低信用/新号/零成交或差评信号）";
        evidence.push("【卖家信誉：高风险】出现低芝麻信用、未实名、新号零成交或差评/纠纷信号，建议谨慎避坑");
        score += 3;
      } else if (/鱼小铺|商家号|职业卖家|批量出|多台现货|同行拿货/.test(sellerCombined)) {
        sellerRiskText = "中风险（疑似商家/鱼小铺，注意翻新机与退换规则）";
        evidence.push("【卖家信誉：中风险】识别为鱼小铺/职业商家话术，需警惕批量翻新与售后扯皮");
        score += 1;
      } else if (/信用极好|信用优秀|好评率\s*(?:99|100)%/.test(sellerCombined)) {
        sellerRiskText = "低风险（文案标注信用极好/优秀，仍需核对主页近期评价）";
      } else if (/信用良好/.test(sellerCombined)) {
        sellerRiskText = "中风险（信用良好，非极好/优秀，建议核对历史成交与差评）";
        evidence.push("【卖家信誉：中风险】卖家信用为「良好」，下单前请核对注册时长与近期评价");
        score += 1;
      } else {
        sellerRiskText = "待核查（当前文案未含卖家芝麻信用/评价信息）";
        evidence.push("【卖家信誉：待核查】粘贴内容未包含卖家芝麻信用与历史评价，请在闲鱼主页核查是否为「信用极好」、是否实人认证及近期有无差评");
      }

      const discountPct = parsed.price !== null && args.marketRefPrice
        ? Math.round((1 - parsed.price / args.marketRefPrice) * 100) : null;
      if (discountPct !== null && discountPct >= 30) { evidence.push(`价格低于你提供的市场参考价 ${discountPct}%（明显低于市场价，高风险）`); score += 3; }
      else if (discountPct !== null && discountPct >= 15) { evidence.push(`价格低于市场参考价 ${discountPct}%，需核实成色与来源`); score += 1; }
      if (!parsed.title && parsed.price === null) evidence.push("仅凭链接未能获取商品信息（闲鱼页面需登录/受限），以下结论基于有限信息，请补充分享文案或截图文字后重新分析");
      const riskLevel = score >= 3 ? "high" : score >= 1 ? "medium" : "low";
      const conclusion = riskLevel === "high" ? "不建议" : riskLevel === "medium" ? "谨慎" : "可考虑";
      const report = {
        parsed: [
          { label: "商品标题", value: parsed.title || "未获取" },
          { label: "价格", value: parsed.price !== null ? `¥${parsed.price}` : "未获取" },
          { label: "成色", value: parsed.condition || "未获取" },
          { label: "所在地", value: parsed.location || "未获取" },
          { label: "卖家信息", value: parsed.sellerInfo || "未获取" },
          { label: "卖家信誉风险", value: sellerRiskText },
          { label: "描述要点", value: parsed.description || "未获取" },
          { label: "市场参考价", value: args.marketRefPrice ? `¥${args.marketRefPrice}（你提供）` : "未提供，无法判断是否明显低于市场价" },
        ],
        evidence: evidence.length ? evidence : ["粘贴内容中未发现明显风险信号（不等于无风险，卖家与实物信息仍需核对）"],
        checklist: [
          "要求卖家拍实物视频（含开机/功能演示），核对与描述图片一致",
          "要序列号/IMEI 查官方保修与激活状态",
          "优先走验货宝；至少走平台担保交易，绝不站外付款、不付定金",
          "核对卖家注册时间、评价与同款多链接情况",
          "确认成色、维修史、配件与退换规则，聊天记录留痕",
        ],
        discountPct,
      };
      const db = ctx.db();
      const [ins] = await db.insert(schema.xianyuAnalyses).values({
        inputText: text, title: parsed.title, price: parsed.price,
        marketRefPrice: args.marketRefPrice, conclusion, riskLevel,
        report: JSON.stringify(report), createdAt: new Date(),
      }).returning();

      return { ok: true, id: ins?.id ?? 0, conclusion, riskLevel };
    },
  }),

  deleteXianyuAnalysis: defineAction({
    description: "Deletes a saved Xianyu link analysis report.",
    request: z.object({ id: z.number() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db().delete(schema.xianyuAnalyses).where(eq(schema.xianyuAnalyses.id, args.id));

      return { ok: true };
    },
  }),

  getXianyuValuePicks: defineAction({
    description: "Returns scheduled cross-platform Xianyu high-value recommendations (separate from custom filter search).",
    request: z.object({}),
    response: z.object({
      updatedAt: z.string().nullable(),
      note: z.string(),
      categories: z.array(z.string()),
      state: z.object({
        status: z.enum(["idle", "running", "done", "failed"]),
        startedAt: z.string().nullable(),
        finishedAt: z.string().nullable(),
        note: z.string(),
      }),
      schedule: z.object({
        enabled: z.boolean(),
        slots: z.array(z.string()),
      }),
      items: z.array(
        z.object({
          title: z.string(),
          category: z.string(),
          price: z.number().nullable(),
          condition: z.string(),
          location: z.string(),
          publishedAt: z.string().nullable(),
          url: z.string(),
          marketRefPrice: z.number().nullable(),
          marketRefSource: z.string(),
          discountPct: z.number().nullable(),
          valueScore: z.number(),
          whyGood: z.string(),
          riskLevel: z.string(),
          riskNotes: z.array(z.string()),
          sellerType: z.string(),
          sellerCredit: z.string(),
          freeShipping: z.boolean().nullable(),
        }),
      ),
    }),
    async handler() {
      const saved = loadXianyuValuePicks();
      const state = loadXianyuValueState();
      const schedule = getXianyuValueSchedule();
      return {
        updatedAt: saved.updatedAt,
        note: saved.note,
        categories: saved.categories,
        state,
        schedule,
        items: saved.items,
      };
    },
  }),

  refreshXianyuValuePicks: defineAction({
    description: "Triggers an immediate silent cross-platform sweep for high-value Xianyu bargains.",
    request: z.object({}),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler() {
      return startXianyuValueSweep();
    },
  }),

  setXianyuValueSchedule: defineAction({
    description: "Enables or disables automatic scheduled Xianyu high-value sweeps.",
    request: z.object({ enabled: z.boolean() }),
    response: z.object({ ok: z.boolean(), enabled: z.boolean(), slots: z.array(z.string()) }),
    async handler(_, args) {
      putSetting("xianyu_value_schedule", JSON.stringify({ enabled: args.enabled }));
      const s = getXianyuValueSchedule();
      return { ok: true, enabled: s.enabled, slots: s.slots };
    },
  }),

  getAiPlans: defineAction({
    description: "读取 AI 订阅价格与官方优惠，缓存为空时核验",
    request: z.object({}),
    response: aiPlansSchema,
    async handler() { return getAiPlans(); },
  }),

  refreshAiPlans: defineAction({
    description: "重新核验各平台公开定价、美元汇率及近 14 天优惠动态",
    request: z.object({}),
    response: aiPlansSchema,
    async handler() { return refreshAiPlans(); },
  }),

  getSocialHot: defineAction({
    description: "读取社媒热榜，缓存为空时采集",
    request: z.object({}),
    response: socialHotSchema,
    async handler() { return getSocialHot(); },
  }),

  refreshSocialHot: defineAction({
    description: "刷新微博、X 与 Instagram 热榜",
    request: z.object({}),
    response: socialHotSchema,
    async handler() { return refreshSocialHot(); },
  }),

  getHotVideos: defineAction({
    description: "Returns cached Bilibili & Douyin hot videos (auto-fetches on first load if empty).",
    request: z.object({}),
    response: hotVideosSchema,
    async handler() {
      const cached = getCachedHotVideos();
      if (cached.bilibili.length > 0 || cached.douyin.length > 0) return cached;
      return refreshHotVideosSvc(false);
    },
  }),

  refreshHotVideos: defineAction({
    description: "Refreshes live Bilibili popular videos and Douyin hot videos.",
    request: z.object({ syncDouyinChrome: z.boolean().default(false) }),
    response: hotVideosSchema,
    async handler(_, args) {
      return refreshHotVideosSvc(args.syncDouyinChrome);
    },
  }),

  openDouyinLogin: defineAction({
    description: "Opens visible Chrome on Douyin so the user can manually scan QR login once.",
    request: z.object({}),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler() {
      return openDouyinLoginWindow();
    },
  }),

  resolveVideoPlayer: defineAction({
    description: "Resolves a Bilibili or Douyin link/ID into a verified in-page embeddable player.",
    request: z.object({ input: z.string().trim().min(2).max(500) }),
    response: hotVideoItemSchema,
    async handler(_, args) {
      return resolveVideoUrl(args.input);
    },
  }),

  getTodos: defineAction({
    description: "Returns all persisted user todos along with today's Asia/Shanghai date.",
    request: z.object({}),
    response: z.object({
      today: z.string(),
      items: z.array(todoItemSchema),
    }),
    async handler() {
      return { today: shanghaiToday(), items: listTodos() };
    },
  }),

  upsertTodo: defineAction({
    description: "Creates or updates a todo item.",
    request: z.object({
      id: z.string().nullable().optional(),
      title: z.string().trim().min(1).max(200),
      note: z.string().max(1000).optional(),
      category: z.string().max(30).optional(),
      priority: todoPriorityEnum.optional(),
      dueDate: dueDateSchema.nullable().optional(),
      repeat: todoRepeatEnum.optional(),
      pinned: z.boolean().optional(),
      subtasks: z.array(z.object({ id: z.string().optional(), text: z.string().max(200), done: z.boolean().optional() })).max(30).optional(),
    }),
    response: todoItemSchema,
    async handler(_, args) {
      return upsertTodoItem(args);
    },
  }),

  toggleTodo: defineAction({
    description: "Toggles todo completion; recurring tasks advance dueDate and increment streak.",
    request: z.object({ id: z.string().min(1), done: z.boolean() }),
    response: z.object({ item: todoItemSchema, cycled: z.boolean() }),
    async handler(_, args) {
      return toggleTodoItem(args.id, args.done);
    },
  }),

  patchTodo: defineAction({
    description: "Quickly toggles pin, adds/toggles/deletes subtasks, or records a finished Pomodoro.",
    request: z.object({
      id: z.string().min(1),
      pinned: z.boolean().optional(),
      addSubtask: z.string().max(200).optional(),
      toggleSubtaskId: z.string().optional(),
      deleteSubtaskId: z.string().optional(),
      incrementPomodoro: z.boolean().optional(),
    }),
    response: todoItemSchema,
    async handler(_, args) {
      const { id, ...patch } = args;
      return patchTodoQuick(id, patch);
    },
  }),

  deleteTodo: defineAction({
    description: "Deletes a todo item.",
    request: z.object({ id: z.string().min(1) }),
    response: z.object({ ok: z.boolean() }),
    async handler(_, args) {
      return deleteTodoItem(args.id);
    },
  }),

  clearDoneTodos: defineAction({
    description: "Clears all completed one-off todo items.",
    request: z.object({}),
    response: z.object({ removed: z.number() }),
    async handler() {
      return clearDoneTodosSvc();
    },
  }),
} satisfies ActionsModule;

const VALUE_SLOTS = ["08:15", "12:30", "18:30", "21:30"];

export function getXianyuValueSchedule(): { enabled: boolean; slots: string[] } {
  const raw = getSetting("xianyu_value_schedule");
  if (!raw) return { enabled: true, slots: VALUE_SLOTS };
  try {
    const j = JSON.parse(raw) as { enabled?: boolean };
    return { enabled: j.enabled !== false, slots: VALUE_SLOTS };
  } catch {
    return { enabled: true, slots: VALUE_SLOTS };
  }
}

function loadXianyuValuePicks(): {
  updatedAt: string | null;
  note: string;
  categories: string[];
  items: XianyuValuePick[];
} {
  const raw = getSetting("xianyu_value_picks");
  if (!raw) return { updatedAt: null, note: "", categories: [], items: [] };
  try {
    const j = JSON.parse(raw) as {
      updatedAt?: string | null;
      note?: string;
      categories?: string[];
      items?: XianyuValuePick[];
    };
    return {
      updatedAt: j.updatedAt ?? null,
      note: j.note ?? "",
      categories: Array.isArray(j.categories) ? j.categories : [],
      items: Array.isArray(j.items) ? j.items : [],
    };
  } catch {
    return { updatedAt: null, note: "", categories: [], items: [] };
  }
}

function loadXianyuValueState(): {
  status: "idle" | "running" | "done" | "failed";
  startedAt: string | null;
  finishedAt: string | null;
  note: string;
} {
  const raw = getSetting("xianyu_value_state");
  if (!raw) return { status: "idle", startedAt: null, finishedAt: null, note: "" };
  try {
    const j = JSON.parse(raw) as {
      status?: "idle" | "running" | "done" | "failed";
      startedAt?: string | null;
      finishedAt?: string | null;
      note?: string;
    };
    const st = j.status === "running" || j.status === "done" || j.status === "failed" ? j.status : "idle";
    if (st === "running" && xianyuSearchActive !== "sweep") {
      return { status: "failed", startedAt: j.startedAt ?? null, finishedAt: j.finishedAt ?? null, note: "服务重启，上次巡检已中断" };
    }
    return { status: st, startedAt: j.startedAt ?? null, finishedAt: j.finishedAt ?? null, note: j.note ?? "" };
  } catch {
    return { status: "idle", startedAt: null, finishedAt: null, note: "" };
  }
}

function saveXianyuValueState(state: {
  status: "idle" | "running" | "done" | "failed";
  startedAt: string | null;
  finishedAt: string | null;
  note: string;
}) {
  putSetting("xianyu_value_state", JSON.stringify(state));
}

export function startXianyuValueSweep(): { ok: boolean; message: string } {
  if (xianyuSearchActive) {
    return { ok: true, message: "闲鱼后台检索正在运行中，请稍候完成后再试。" };
  }
  const startedAt = new Date().toISOString();
  const note = "正在后台静默巡检全平台 10 大数码品类（手机/笔记本/平板/耳机/相机/掌机/显卡硬件/显示器/外设/穿戴），约 20–35 秒完成…";
  saveXianyuValueState({ status: "running", startedAt, finishedAt: null, note });

  xianyuSearchActive = "sweep";
  void sweepXianyuValuePicks(shanghaiToday())
    .then((res) => {
      const finishedAt = new Date().toISOString();
      if (res.ok) {
        putSetting(
          "xianyu_value_picks",
          JSON.stringify({ updatedAt: finishedAt, note: res.note, categories: res.categories, items: res.items }),
        );
        saveXianyuValueState({ status: "done", startedAt, finishedAt, note: res.note });
      } else {
        saveXianyuValueState({ status: "failed", startedAt, finishedAt, note: res.note });
      }
    })
    .catch((e) => {
      const msg = e instanceof Error && e.message ? e.message : String(e || "巡检失败");
      saveXianyuValueState({
        status: "failed",
        startedAt,
        finishedAt: new Date().toISOString(),
        note: `性价比好物巡检失败：${msg}`,
      });
    })
    .finally(() => releaseXianyu("sweep"));

  return { ok: true, message: note };
}

export function startRefresh(period:z.infer<typeof periodEnum>):{ok:boolean,message:string}{
  const w=periodWindow(period);
  return refresh(period,async progress=>{
    const result=await collect(w.start,w.end,progress,period);
    progress("正在保存本期情报");
    const action=Actions.saveEdition;
    return action.handler(context,action.request.parse({...result,period,periodKey:w.key,rangeStart:w.start,rangeEnd:w.end}));
  });
}
