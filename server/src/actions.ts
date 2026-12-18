import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const periodEnum = z.enum(["daily", "weekly", "monthly"]);
const moduleEnum = z.enum(["deals", "hotspot", "github", "ai", "showhn"]);

const sourceSchema = z.object({ name: z.string().default(""), url: z.string() });
const itemInput = z.object({
  module: moduleEnum,
  kind: z.enum(["top", "pick"]).default("top"),
  rank: z.number().int().min(0).max(50).default(0),
  title: z.string().min(1).max(300),
  summary: z.string().max(1000).default(""),
  detail: z.string().max(2000).default(""),
  meta: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
  sources: z.array(sourceSchema).max(5).default([]),
  publishedAt: z.string().nullable().default(null),
});

const benefitInput = z.object({
  name: z.string().trim().min(1).max(200),
  provider: z.string().max(100).nullable().default(null),
  category: z.enum(["token", "membership", "deal", "cloud", "gpu", "other"]).default("other"),
  sourceUrl: z.string().max(1000).nullable().default(null),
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
function periodWindow(period: string): { key: string; start: string; end: string } {
  const today = shanghaiToday();
  if (period === "daily") return { key: today, start: today, end: today };
  if (period === "weekly") return { key: today, start: addDays(today, -6), end: today };
  return { key: today.slice(0, 7), start: addDays(today, -29), end: today };
}

async function upsertBenefits(ctx: Ctx, list: z.infer<typeof benefitInput>[], origin: "search" | "manual" | "link") {
  const db = ctx.db<typeof schema>();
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
    tags: JSON.parse(r.tags) as string[],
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
  keyword: z.string().max(100).default(""),
  priceMin: z.number().min(0).nullable().default(null),
  priceMax: z.number().min(0).nullable().default(null),
  conditions: z.array(z.string().max(20)).max(4).default([]),
  freeShippingOnly: z.boolean().default(false),
  sellerType: z.enum(["any", "personal", "merchant"]).default("any"),
  sort: z.enum(["value", "priceAsc", "newest"]).default("value"),
});
type XianyuFilter = z.infer<typeof xianyuFilterSchema>;
const EMPTY_XIANYU_FILTER: XianyuFilter = { categories: [], keyword: "", priceMin: null, priceMax: null, conditions: [], freeShippingOnly: false, sellerType: "any", sort: "value" };

async function loadXianyuFilter(ctx: Ctx): Promise<XianyuFilter> {
  const rows = await ctx.db<typeof schema>().select().from(schema.settings).where(eq(schema.settings.key, "xianyu_filter"));
  if (!rows[0]) return EMPTY_XIANYU_FILTER;
  try { return xianyuFilterSchema.parse(JSON.parse(rows[0].value)); } catch { return EMPTY_XIANYU_FILTER; }
}
function xianyuFilterActive(f: XianyuFilter) { return f.categories.length > 0 || f.keyword.trim().length > 0; }

/* Persisted Xianyu search state so the UI always shows the latest attempt
   (with timestamps and a reason) instead of silently doing nothing.
   Clicking "保存并立即检索闲鱼" (refreshXianyu) queues a search request
   ("pending"); a background executor hook polls every minute, claims it
   via claimXianyuPending ("running"), searches Xianyu through the
   user's Mac Chrome login session and writes results back via
   saveXianyuListings — the user never has to ask in chat. Verified
   2026-12-18: a ctx.agent.spawnTask agent can only use the cloud
   browser, which has no Xianyu login and cannot see listings, so the
   click must NOT spawn one for this; the executor agent (same route as
   the daily 08:10 Mac Chrome job) is the closest automatic path.
   The last SUCCESSFUL batch + its note/time live in xianyu_last_search
   and are never overwritten by a failed/empty attempt. */
type XianyuSearchState = {
  status: "idle" | "pending" | "running" | "done" | "failed";
  startedAt: string | null;
  finishedAt: string | null;
  note: string;
};
const XY_SEARCH_TIMEOUT_MS = 30 * 60 * 1000;
async function loadXianyuSearchState(ctx: Ctx): Promise<XianyuSearchState> {
  const rows = await ctx.db<typeof schema>().select().from(schema.settings)
    .where(eq(schema.settings.key, "xianyu_search_state"));
  if (rows[0]) {
    try {
      const j = JSON.parse(rows[0].value) as Partial<XianyuSearchState>;
      const state: XianyuSearchState = {
        status: j.status === "pending" || j.status === "running" || j.status === "done" || j.status === "failed" ? j.status : "idle",
        startedAt: j.startedAt ?? null, finishedAt: j.finishedAt ?? null, note: j.note ?? "",
      };
      // A queued/running search that never reported back is a failure,
      // not silence. It must not hide the last successful batch.
      if ((state.status === "running" || state.status === "pending") && state.startedAt
        && Date.now() - new Date(state.startedAt).getTime() > XY_SEARCH_TIMEOUT_MS) {
        const failed: XianyuSearchState = {
          status: "failed", startedAt: state.startedAt, finishedAt: new Date().toISOString(),
          note: state.status === "pending"
            ? "检索请求提交超过 30 分钟仍未被自动执行器处理：可能 Mac/Chrome 不在线或执行器未运行。已有商品批次保留不变；请确认 Mac 与 Chrome 开着、闲鱼保持登录后，再点「保存并立即检索闲鱼」重试。"
            : "检索超过 30 分钟未返回结果：可能 Mac/Chrome 不在线、闲鱼登录已过期或触发风控验证。已有商品批次保留不变；请确认 Mac 与 Chrome 开着、闲鱼保持登录后，再点「保存并立即检索闲鱼」重试。",
        };
        await saveXianyuSearchState(ctx, failed);
        return failed;
      }
      return state;
    } catch { /* fall through to idle */ }
  }
  return { status: "idle", startedAt: null, finishedAt: null, note: "" };
}
async function saveXianyuSearchState(ctx: Ctx, state: XianyuSearchState) {
  const value = JSON.stringify(state);
  await ctx.db<typeof schema>().insert(schema.settings)
    .values({ key: "xianyu_search_state", value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
}
function xianyuFilterText(f: XianyuFilter) {
  return [
    f.categories.length ? `类别：${f.categories.join("、")}` : "",
    f.keyword.trim() ? `关键词/型号：${f.keyword.trim()}` : "",
    f.priceMin !== null || f.priceMax !== null ? `价格区间：${f.priceMin ?? "不限"} ~ ${f.priceMax ?? "不限"} 元` : "",
    f.conditions.length ? `成色：${f.conditions.join("、")}` : "",
    f.freeShippingOnly ? "只要包邮" : "",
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
  url: z.string().min(1).max(1000),
  marketRefPrice: z.number().min(0).nullable().default(null),
  marketRefSource: z.string().max(300).default(""),
  whyGood: z.string().max(300).default(""),
  riskLevel: z.enum(["low", "medium", "high"]).default("medium"),
  riskNotes: z.array(z.string().max(300)).max(8).default([]),
  sellerType: z.string().max(20).default(""),
  freeShipping: z.boolean().nullable().default(null),
});

export const Actions = {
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
        meta: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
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
      const db = ctx.db<typeof schema>();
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
          mustWatch: (JSON.parse(chosen.mustWatch) as string[]).slice(0, 3),
          githubTrend: chosen.githubTrend, newsTrend: chosen.newsTrend,
          benefitSummary: chosen.benefitSummary, generatedAt: chosen.generatedAt.toISOString(),
        } : null,
        items: items.map((i) => ({
          id: i.id, module: i.module, kind: i.kind, rank: i.rank, title: i.title,
          summary: i.summary, detail: i.detail,
          meta: JSON.parse(i.meta) as Record<string, string | number | boolean | null>,
          sources: JSON.parse(i.sources) as { name: string; url: string }[],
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
    async handler(ctx, args) {
      const w = periodWindow(args.period);
      const label = args.period === "daily" ? "每日（当天，24小时内）" : args.period === "weekly" ? "每周（近7天）" : "每月（近30天）";
      const task = [
        `你是「全周期掌控台」的情报检索员。请真实检索 ${w.start} 至 ${w.end}（Asia/Shanghai）${label}范围内的外部情报，全部用中文整理，最后调用 saveEdition 动作保存（period="${args.period}", periodKey="${w.key}", rangeStart="${w.start}", rangeEnd="${w.end}"）。`,
        ``,
        `防编造铁律：所有新闻、GitHub 项目与 Star 数据、价格、优惠、日期必须来自你真实检索到的页面；每条必须附可点击的原文/仓库来源链接（sources，URL 逐字复制）和发布日期 publishedAt（查不到填 null）。某一模块真实数据不足 10 条就如实少报，严禁凑数或编造数字。`,
        ``,
        `需要检索的模块（module 字段）：`,
        `1. github：GitHub Trending 本周期 Top 10（kind=top，rank 1-10），meta 含 language、starsTotal（总Star数字）、starsGain（本周期新增Star数字），summary 一句话核心功能，detail 适合的使用场景。再加 3-5 个 kind=pick 的有意思项目（优先 AI Agent、开发者效率、桌面/终端工具、自动化），detail 写清有趣在哪、解决什么痛点。`,
        `2. hotspot：科技/财经/社会热点 Top 10（剔除纯八卦），meta 含 category（国内/国际/科技与AI/财经/社会民生）和 verifyStatus（已确认/仍在发展/待核实），summary 用1-2句讲清发生了什么+影响，可附多个来源。再加 3-5 个 kind=pick 趋势/讨论话题。`,
        `3. deals：数码硬件/外设/云厂商促销的明显低价与消费补贴/国补/以旧换新窗口 Top 10，meta 可含 price、deadline。再加 3-5 个 kind=pick 隐藏省钱技巧或冷门好物。`,
        `4. ai：AI 模型与工具链变动 Top 10（LLM 调价、模型发布/弃用、MCP 新工具、AI CLI 重要版本），meta.kind2 标注「真实可用变更」或「官方宣传」。再加 3-5 个 kind=pick 值得试的新玩法/社区工具。`,
        `5. showhn：Show HN / 独立开发高分新品 Top 10，detail 讲交互亮点与痛点切入。再加 3-5 个 kind=pick 脑洞小工具。`,
        ``,
        `福利（benefits 数组，随 saveEdition 一并提交）：追踪主流 AI 平台（OpenAI、Google Gemini、Anthropic、DeepSeek 等）与开源算力/云服务的免费额度、限时活动、开发者羊毛，目标 Top 10 高价值 + 3-5 个小众免费工具（priority 高者靠前）。重点盯守区 watchlist=true：ChatGPT、Google One、Google AI/Gemini、Claude、Perplexity、Copilot 的官方免费试用/首期优惠/限时折扣/捆绑赠送，只收官方或正规渠道，不收代充与共享账号。每条填：name、provider、category（token/membership/deal/cloud/gpu/other）、sourceUrl、sourceName、requirement（领取门槛）、amount（额度/时长）、deadlineText 与 deadlineAt（ISO日期，查不到 null）、difficulty（1-5星）、status（available可领/pending待验证/ended已结束）、claimTip（领取提示）、notes（注意事项）、tags（从：无需信用卡/需绑卡/自动续费/地区限制/学生教师专属/限量/长期免费 中选，自动续费须在 notes 写续费价与取消方式）。遇到登录/验证码/人脸验证才能确认的，needsManual=true 标注需人工接管，不要尝试登录。`,
        `资格过滤（重要）：用户没有海外手机号和海外支付方式，也不是学生或教师。要求海外绑卡/海外验证或学生/教师资格的条目 eligible=false，ineligibleReason 写明原因（如「需海外绑卡，你领不了」），只记录不推荐。`,
        ``,
        `另外填写：mustWatch 最多3条（只抓极高价值限时福利——必须 eligible——或最值得关注的技术/热点事件，一句话一条）；githubTrend 一段 GitHub 趋势小结；newsTrend 一段热点动向小结；benefitSummary 一句本期福利汇总（新增/即将到期/优先领取提示）。`,
        `检索完成后调用 saveEdition 提交全部结果，不要在对话里罗列内容。`,
        // NOTE: Xianyu is intentionally NOT part of this cloud refresh —
        // the cloud has no Xianyu login and cannot see listings. Xianyu
        // search runs via the user's Mac Chrome session and writes back
        // through saveXianyuListings; a period refresh must never touch
        // or clear the existing Xianyu batch.
      ].join("\n");
      const res = await ctx.agent.spawnTask(task, { expectsAction: "saveEdition" });
      return res.ok
        ? { ok: true, message: "已开始检索，完成后会自动出现在本页。" }
        : { ok: false, message: "检索任务未能启动，请稍后重试。" };
    },
  }),

  saveEdition: defineAction({
    description: "Saves one period edition (intel items, trends, must-watch) and upserts benefits with dedupe. Called by the refresh research task.",
    request: z.object({
      period: periodEnum, periodKey: z.string().min(1), rangeStart: z.string(), rangeEnd: z.string(),
      mustWatch: z.array(z.string().max(300)).max(3).default([]),
      githubTrend: z.string().max(2000).default(""), newsTrend: z.string().max(2000).default(""),
      benefitSummary: z.string().max(1000).default(""),
      items: z.array(itemInput).max(120).default([]),
      benefits: z.array(benefitInput).max(40).default([]),
    }),
    response: z.object({ ok: z.boolean(), itemCount: z.number(), newBenefits: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Previous same-period edition's GitHub repos, for repeat markers.
      const prevEds = await db.select().from(schema.editions)
        .where(eq(schema.editions.period, args.period)).orderBy(desc(schema.editions.generatedAt));
      const prev = prevEds.find((e) => e.periodKey !== args.periodKey);
      let prevRepos = new Set<string>();
      if (prev) {
        const prevItems = await db.select().from(schema.intelItems).where(eq(schema.intelItems.editionId, prev.id));
        prevRepos = new Set(prevItems.filter((i) => i.module === "github").map((i) => i.title.toLowerCase()));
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
        await db.insert(schema.intelItems).values({
          editionId, module: it.module, kind: it.kind, rank: it.rank, title: it.title,
          summary: it.summary, detail: it.detail, meta: JSON.stringify(it.meta),
          sources: JSON.stringify(it.sources), publishedAt: it.publishedAt,
          isRepeat: it.module === "github" && prevRepos.has(it.title.toLowerCase()) ? 1 : 0,
        });
      }
      const newBenefits = await upsertBenefits(ctx, args.benefits, "search");
      ctx.invalidateQueries();
      return { ok: true, itemCount: args.items.length, newBenefits };
    },
  }),

  setCity: defineAction({
    description: "Sets or clears the user's city for weather display.",
    request: z.object({ city: z.string().trim().max(60) }),
    response: z.object({ ok: z.boolean(), city: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (args.city) {
        await db.insert(schema.settings).values({ key: "city", value: args.city })
          .onConflictDoUpdate({ target: schema.settings.key, set: { value: args.city } });
      } else {
        await db.delete(schema.settings).where(eq(schema.settings.key, "city"));
      }
      ctx.invalidateQueries();
      return { ok: true, city: args.city };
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
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.settings).where(eq(schema.settings.key, "city"));
      const city = rows[0]?.value ?? "";
      const empty = {
        city, asOf: null, error: null, location: null, description: null, temperature: null,
        feelsLike: null, high: null, low: null, precipitationChance: null, wind: null,
        alerts: [] as string[], forecast: [] as { date: string | null; summary: string | null; high: number | null; low: number | null; precipitationChance: number | null }[],
      };
      if (!city) return empty;
      const cache = await db.select().from(schema.weatherCache).where(eq(schema.weatherCache.city, city));
      if (cache[0] && Date.now() - cache[0].fetchedAt.getTime() < 3600e3) {
        return { ...JSON.parse(cache[0].payload), city, asOf: cache[0].fetchedAt.toISOString(), error: null };
      }
      try {
        const w = (await ctx.tool.weather(`${city} weather`)).content;
        const payload = {
          location: w.location, description: w.conditions.description,
          temperature: w.conditions.temperature, feelsLike: w.conditions.feels_like ?? null,
          high: w.conditions.high ?? null, low: w.conditions.low ?? null,
          precipitationChance: w.conditions.precipitation_chance ?? null,
          wind: w.conditions.wind ?? null, alerts: w.alerts ?? [],
          forecast: (w.forecast_days ?? []).slice(0, 7).map((d) => ({
            date: d.date, summary: d.summary, high: d.high, low: d.low,
            precipitationChance: d.precipitation_chance ?? null,
          })),
        };
        await db.insert(schema.weatherCache).values({ city, payload: JSON.stringify(payload), fetchedAt: new Date() })
          .onConflictDoUpdate({ target: schema.weatherCache.city, set: { payload: JSON.stringify(payload), fetchedAt: new Date() } });
        return { ...payload, city, asOf: new Date().toISOString(), error: null };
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
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式应为 YYYY-MM-DD"),
      autoRenew: z.boolean().default(false),
      note: z.string().max(300).default(""),
    }),
    response: z.object({ ok: z.boolean(), id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const values = { name: args.name, kind: args.kind, amount: args.amount, dueDate: args.dueDate, autoRenew: args.autoRenew ? 1 : 0, note: args.note };
      let id = args.id ?? 0;
      if (args.id) await db.update(schema.bills).set(values).where(eq(schema.bills.id, args.id));
      else {
        const [ins] = await db.insert(schema.bills).values(values).returning();
        if (!ins) throw new Error("upsertBill: insert failed");
        id = ins.id;
      }
      ctx.invalidateQueries();
      return { ok: true, id };
    },
  }),

  deleteBill: defineAction({
    description: "Deletes a manual bill/DDL entry.",
    request: z.object({ id: z.number() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db<typeof schema>().delete(schema.bills).where(eq(schema.bills.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  toggleBillDone: defineAction({
    description: "Marks a bill/DDL entry done or not done.",
    request: z.object({ id: z.number(), done: z.boolean() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db<typeof schema>().update(schema.bills).set({ done: args.done ? 1 : 0 }).where(eq(schema.bills.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  markItem: defineAction({
    description: "Sets read/ignored state and/or favorite flag for an intel item, keyed by its source URL.",
    request: z.object({
      itemKey: z.string().min(1).max(1000), title: z.string().max(300).default(""),
      url: z.string().max(1000).default(""),
      state: z.enum(["none", "read", "ignored"]).nullable().default(null),
      fav: z.boolean().nullable().default(null),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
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
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  upsertBenefit: defineAction({
    description: "Creates or edits a benefit entry manually (deduped by source URL).",
    request: z.object({ id: z.number().nullable().default(null), benefit: benefitInput }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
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
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  parseBenefit: defineAction({
    description: "Parses a pasted activity link or description text into a benefit entry and saves it.",
    request: z.object({ text: z.string().trim().min(4, "请粘贴活动链接或介绍文字").max(4000) }),
    response: z.object({ ok: z.boolean(), name: z.string() }),
    async handler(ctx, args) {
      const parsed = await ctx.inference.complete(
        `把下面这段活动链接或介绍文字解析成一条福利条目。只提取文字中真实出现的信息，查不到的字段留空/null，不要编造。用户没有海外手机号和海外支付方式、不是学生或教师：若活动要求海外绑卡/海外验证或学生/教师资格，eligible=false 并在 ineligibleReason 说明。tags 从「无需信用卡/需绑卡/自动续费/地区限制/学生教师专属/限量/长期免费」中选。category 从 token/membership/deal/cloud/gpu/other 中选。\n\n${args.text}`,
        { schema: benefitInput },
      );
      await upsertBenefits(ctx, [parsed], "link");
      ctx.invalidateQueries();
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
      const db = ctx.db<typeof schema>();
      const set: { userMark?: "none" | "claimed" | "ignored" | "read"; fav?: number; updatedAt: Date } = { updatedAt: new Date() };
      if (args.userMark) set.userMark = args.userMark;
      if (args.fav !== null) set.fav = args.fav ? 1 : 0;
      await db.update(schema.benefits).set(set).where(eq(schema.benefits.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  archiveBenefit: defineAction({
    description: "Archives or restores a benefit entry.",
    request: z.object({ id: z.number(), archived: z.boolean() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db<typeof schema>().update(schema.benefits)
        .set({ archived: args.archived ? 1 : 0, updatedAt: new Date() })
        .where(eq(schema.benefits.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteBenefit: defineAction({
    description: "Deletes a benefit entry permanently.",
    request: z.object({ id: z.number() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db<typeof schema>().delete(schema.benefits).where(eq(schema.benefits.id, args.id));
      ctx.invalidateQueries();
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
      searchState: z.object({
        status: z.enum(["idle", "pending", "running", "done", "failed"]),
        startedAt: z.string().nullable(),
        finishedAt: z.string().nullable(),
        note: z.string(),
      }),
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
        report: z.object({
          parsed: z.array(z.object({ label: z.string(), value: z.string() })),
          evidence: z.array(z.string()), checklist: z.array(z.string()),
          discountPct: z.number().nullable(),
        }),
        createdAt: z.string(),
      })),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const filter = await loadXianyuFilter(ctx);
      const noteRows = await db.select().from(schema.settings).where(eq(schema.settings.key, "xianyu_last_search"));
      let lastSearchNote = ""; let lastSearchAt: string | null = null;
      if (noteRows[0]) { try { const j = JSON.parse(noteRows[0].value); lastSearchNote = j.note ?? ""; lastSearchAt = j.at ?? null; } catch { /* ignore */ } }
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
        lastSearchNote = `经 Mac Chrome 登录状态检索，共获取 ${rows.length} 条闲鱼在售商品。`;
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
          riskNotes: JSON.parse(r.riskNotes) as string[],
          sellerType: r.sellerType, freeShipping: r.freeShipping === null ? null : r.freeShipping === 1,
          fetchedAt: r.fetchedAt.toISOString(),
        })),
        analyses: ans.map((a) => ({
          id: a.id, inputText: a.inputText, title: a.title, price: a.price,
          marketRefPrice: a.marketRefPrice, conclusion: a.conclusion, riskLevel: a.riskLevel,
          report: JSON.parse(a.report), createdAt: a.createdAt.toISOString(),
        })),
      };
    },
  }),

  saveXianyuFilter: defineAction({
    description: "Persists the user's Xianyu filter (categories, keyword, price, condition, shipping, seller, sort).",
    request: z.object({ filter: xianyuFilterSchema }),
    response: z.object({ ok: z.boolean(), filterActive: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const value = JSON.stringify(args.filter);
      await db.insert(schema.settings).values({ key: "xianyu_filter", value })
        .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
      ctx.invalidateQueries();
      return { ok: true, filterActive: xianyuFilterActive(args.filter) };
    },
  }),

  refreshXianyu: defineAction({
    description: "Queues an immediate Xianyu search for the saved filter. A background executor polls every minute, claims the request via claimXianyuPending, searches Xianyu through the user's Mac Chrome login session and writes results back via saveXianyuListings; existing listings are preserved until new results arrive or if the search fails.",
    request: z.object({}),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx) {
      const filter = await loadXianyuFilter(ctx);
      if (!xianyuFilterActive(filter)) {
        return { ok: false, message: "请先选择数码产品类别或填写型号关键词，再点「保存并立即检索闲鱼」。" };
      }
      // One search at a time: while the executor is searching, a second
      // click must not queue a concurrent drive of the same Mac Chrome.
      const prev = await loadXianyuSearchState(ctx);
      if (prev.status === "running" && prev.startedAt
        && Date.now() - new Date(prev.startedAt).getTime() <= XY_SEARCH_TIMEOUT_MS) {
        return { ok: true, message: "闲鱼检索已在进行中（经你 Mac 的 Chrome），完成后本页会自动刷新出结果，请勿重复点击。" };
      }
      // Queue the request. Do NOT spawn a cloud agent task here: verified
      // 2026-12-18 it can only use the cloud browser, which has no
      // Xianyu login and cannot see listings. The executor hook polls
      // this state every minute and runs the Mac Chrome search itself.
      // Re-clicking while pending updates the queued filter (latest wins).
      const startedAt = new Date().toISOString();
      const filterText = xianyuFilterText(filter);
      const note = `已提交检索（${filterText}），自动执行器约 1 分钟内开始经你 Mac 的 Chrome 登录状态检索闲鱼，完成后自动写入本页，无需再到聊天里催。检索期间请保持 Mac 与 Chrome 开着；新结果到达前保留当前商品批次。`;
      await saveXianyuSearchState(ctx, { status: "pending", startedAt, finishedAt: null, note });
      ctx.invalidateQueries();
      return { ok: true, message: note };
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
        note: `正在经你 Mac 的 Chrome 登录状态检索闲鱼（${xianyuFilterText(filter)}），完成后自动写入本页；新结果到达前保留当前商品批次。`,
      });
      ctx.invalidateQueries();
      return { claimed: true, filter, filterText: xianyuFilterText(filter) };
    },
  }),

  saveXianyuListings: defineAction({
    description: "Saves Xianyu listings found via the user's Mac Chrome session (replaces previous batch) with a search note. An empty listings array NEVER clears an existing successful batch unless clear=true is passed explicitly (user-initiated clear); it only records the failed/empty attempt.",
    request: z.object({
      listings: z.array(xianyuListingInput).max(30).default([]),
      note: z.string().max(500).default(""),
      clear: z.boolean().default(false),
    }),
    response: z.object({ ok: z.boolean(), count: z.number(), preserved: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.xianyuListings);
      const finishedAt = new Date().toISOString();
      const prev = await loadXianyuSearchState(ctx);

      // Anti-overwrite guard: a failed/empty attempt (e.g. cloud refresh
      // with no Xianyu login, or Mac/Chrome offline) must not wipe the
      // last successful batch or its fetch time. Only an explicit
      // user-initiated clear may empty the list.
      if (args.listings.length === 0 && !args.clear) {
        const reason = args.note.trim()
          || "本次检索未获取到闲鱼在售商品（可能因无闲鱼登录态、Mac/Chrome 未开或登录过期）。";
        const note = existing.length > 0
          ? `${reason} 已保留上一批 ${existing.length} 条商品，获取时间不变。`
          : reason;
        await saveXianyuSearchState(ctx, {
          status: "failed", startedAt: prev.startedAt, finishedAt, note,
        });
        ctx.invalidateQueries();
        return { ok: true, count: existing.length, preserved: existing.length > 0 };
      }

      await db.delete(schema.xianyuListings);
      for (const l of args.listings.slice(0, 10)) {
        await db.insert(schema.xianyuListings).values({
          title: l.title, category: l.category, price: l.price, condition: l.condition,
          location: l.location, publishedAt: l.publishedAt, url: l.url,
          marketRefPrice: l.marketRefPrice, marketRefSource: l.marketRefSource,
          whyGood: l.whyGood, riskLevel: l.riskLevel, riskNotes: JSON.stringify(l.riskNotes),
          sellerType: l.sellerType, freeShipping: l.freeShipping === null ? null : l.freeShipping ? 1 : 0,
          fetchedAt: new Date(),
        });
      }
      const count = Math.min(args.listings.length, 10);
      const note = args.note.trim()
        || (count > 0
          ? `经 Mac Chrome 登录状态检索完成，共获取 ${count} 条闲鱼在售商品。`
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
      ctx.invalidateQueries();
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
      const parsed = await ctx.inference.complete(
        `解析下面这段闲鱼商品链接或分享文案。只提取文字中真实出现的信息，链接本身无法打开时不要猜测商品内容，查不到的字段填空字符串或 null。riskSignals 只列文字中确有证据的风险信号（站外引流、定金/先付款、拒绝验货宝/平台担保、翻新/扩容/换屏等暗病词、账号找回、描述矛盾等），没有就空数组。\n\n${args.text}`,
        { schema: z.object({
          title: z.string().max(300).default(""),
          price: z.number().nullable().default(null),
          condition: z.string().max(50).default(""),
          location: z.string().max(60).default(""),
          sellerInfo: z.string().max(300).default(""),
          description: z.string().max(1000).default(""),
          riskSignals: z.array(z.string().max(300)).max(10).default([]),
        }) },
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
      const db = ctx.db<typeof schema>();
      const [ins] = await db.insert(schema.xianyuAnalyses).values({
        inputText: text, title: parsed.title, price: parsed.price,
        marketRefPrice: args.marketRefPrice, conclusion, riskLevel,
        report: JSON.stringify(report), createdAt: new Date(),
      }).returning();
      ctx.invalidateQueries();
      return { ok: true, id: ins?.id ?? 0, conclusion, riskLevel };
    },
  }),

  deleteXianyuAnalysis: defineAction({
    description: "Deletes a saved Xianyu link analysis report.",
    request: z.object({ id: z.number() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db<typeof schema>().delete(schema.xianyuAnalyses).where(eq(schema.xianyuAnalyses.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
