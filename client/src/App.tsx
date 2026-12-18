import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type Dash = ApiResponse<typeof api, "getDashboard">;
type Item = Dash["items"][number];
type Benefit = Dash["benefits"][number];
type Bill = Dash["bills"][number];
type Period = "daily" | "weekly" | "monthly";

const PERIODS: { key: Period; label: string; hint: string }[] = [
  { key: "daily", label: "每日", hint: "当天 · 24 小时" },
  { key: "weekly", label: "每周", hint: "近 7 天" },
  { key: "monthly", label: "每月", hint: "近 30 天" },
];

const MODULES = [
  { key: "bills", label: "保底线", sub: "账单与日程" },
  { key: "benefits", label: "赛博鸡蛋", sub: "API 福利" },
  { key: "deals", label: "刚需好价", sub: "政策补贴" },
  { key: "xianyu", label: "闲鱼好价", sub: "二手数码 · 风险分析" },
  { key: "hotspot", label: "热点风向", sub: "流量趋势" },
  { key: "github", label: "GitHub", sub: "热门项目" },
  { key: "ai", label: "AI 动态", sub: "模型与工具链" },
  { key: "showhn", label: "产品灵感", sub: "Show HN" },
  { key: "favs", label: "收藏", sub: "稍后看" },
] as const;
type ModuleKey = (typeof MODULES)[number]["key"];

const CAT_LABEL: Record<string, string> = {
  token: "Token", membership: "会员", deal: "订阅优惠", cloud: "云服务器", gpu: "GPU", other: "其他",
};
const STATUS_LABEL: Record<string, string> = {
  available: "可领", expiring: "即将过期", ended: "已结束", pending: "待验证",
};

function fmtDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}
function fmtTime(iso: string): string {
  return new Date(iso).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
function stars(n: unknown): string {
  return typeof n === "number" ? n.toLocaleString("en-US") : "";
}

export function App() {
  const queryClient = useQueryClient();
  const [period, setPeriod] = useState<Period>("daily");
  const [editionKey, setEditionKey] = useState<string | null>(null);
  const [module, setModule] = useState<ModuleKey>("github");
  const [notice, setNotice] = useState("");

  const dash = useQuery({
    queryKey: ["dash", period, editionKey],
    queryFn: () => api.getDashboard({ period, editionKey }),
  });
  const weather = useQuery({ queryKey: ["weather"], queryFn: () => api.getWeather({}) });
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["dash"] });
    void queryClient.invalidateQueries({ queryKey: ["weather"] });
  };
  const refresh = useMutation({
    mutationFn: () => api.refreshPeriod({ period }),
    onSuccess: (r) => setNotice(r.message),
    onError: () => setNotice("刷新启动失败，请稍后重试。"),
  });

  const data = dash.data;
  const marks = useMemo(() => new Map((data?.marks ?? []).map((m) => [m.itemKey, m])), [data]);

  // Bills due within the period window (daily 7d / weekly 14d / monthly: this month + early next).
  const dueBills = useMemo(() => {
    if (!data) return [];
    const today = data.today;
    const horizonDays = period === "daily" ? 7 : period === "weekly" ? 14 : 45;
    const horizon = new Date(`${today}T00:00:00Z`);
    horizon.setUTCDate(horizon.getUTCDate() + horizonDays);
    const horizonStr = horizon.toISOString().slice(0, 10);
    return data.bills.filter((b) => !b.done && b.dueDate <= horizonStr);
  }, [data, period]);

  const mustWatch = useMemo(() => {
    const list: string[] = [];
    for (const b of dueBills.slice(0, 2)) {
      list.push(`${b.kind === "bill" ? "账单/续费" : "DDL"}：${b.name}${b.amount ? ` ${b.amount}` : ""}（${b.dueDate}${b.autoRenew ? "，自动续费" : ""}）`);
    }
    for (const s of data?.edition?.mustWatch ?? []) {
      if (list.length < 3) list.push(s);
    }
    return list.slice(0, 3);
  }, [dueBills, data]);

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto max-w-5xl px-4 pb-16">
        {/* Period switch */}
        <div className="pt-4" role="tablist" aria-label="时间维度">
          <div className="grid grid-cols-3 overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
            {PERIODS.map((p) => (
              <button
                key={p.key} role="tab" aria-selected={period === p.key}
                className={`px-2 py-2.5 text-center ${period === p.key ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
                onClick={() => { setPeriod(p.key); setEditionKey(null); }}
              >
                <span className="block text-base font-semibold">{p.label}</span>
                <span className="block text-xs opacity-80">{p.hint}</span>
              </button>
            ))}
          </div>
        </div>

        {dash.isPending && <p className="py-16 text-center text-[var(--dim)]">加载中…</p>}
        {dash.error && <p className="py-16 text-center text-[var(--red)]">加载失败，请下拉重试或稍后再打开。</p>}

        {data && (
          <>
            <Overview
              data={data} period={period} mustWatch={mustWatch}
              weather={weather.data} weatherPending={weather.isPending}
              onSaved={invalidate}
            />

            {/* Edition picker + refresh */}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {data.editions.length > 0 && (
                <label className="flex items-center gap-2 text-sm text-[var(--dim)]">
                  期次
                  <select
                    aria-label="选择期次（翻看往期）"
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-[var(--text)]"
                    value={data.edition?.periodKey ?? ""}
                    onChange={(e) => setEditionKey(e.target.value)}
                  >
                    {data.editions.map((e) => (
                      <option key={e.periodKey} value={e.periodKey}>
                        {e.rangeStart === e.rangeEnd ? e.rangeStart : `${e.rangeStart} ~ ${e.rangeEnd}`}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {data.edition && (
                <span className="text-xs text-[var(--dim)]">本期生成于 {fmtTime(data.edition.generatedAt)}</span>
              )}
              <button
                className="ml-auto rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
                disabled={refresh.isPending}
                onClick={() => refresh.mutate()}
              >
                {refresh.isPending ? "启动中…" : `立即刷新${PERIODS.find((p) => p.key === period)?.label}视图`}
              </button>
            </div>
            {notice && <p role="status" className="mt-2 text-sm text-[var(--dim)]">{notice}</p>}

            {/* Module nav */}
            <nav aria-label="栏目" className="mt-5 flex flex-wrap gap-2">
              {MODULES.map((m) => (
                <button
                  key={m.key} aria-pressed={module === m.key}
                  className={`rounded-full border px-3.5 py-1.5 text-sm ${module === m.key
                    ? "border-[var(--accent)] bg-[var(--accent)] font-semibold text-[var(--on-accent)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"}`}
                  onClick={() => setModule(m.key)}
                >
                  {m.label}
                </button>
              ))}
            </nav>

            <section className="mt-5">
              {module === "bills" && <BillsModule bills={data.bills} dueBills={dueBills} period={period} onChanged={invalidate} />}
              {module === "benefits" && <BenefitsModule benefits={data.benefits} summary={data.edition?.benefitSummary ?? ""} onChanged={invalidate} />}
              {(module === "deals" || module === "hotspot" || module === "github" || module === "ai" || module === "showhn") && (
                <IntelModule
                  moduleKey={module}
                  items={data.items.filter((i) => i.module === module)}
                  trend={module === "github" ? data.edition?.githubTrend ?? "" : module === "hotspot" ? data.edition?.newsTrend ?? "" : ""}
                  hasEdition={!!data.edition}
                  marks={marks}
                  onChanged={invalidate}
                />
              )}
              {module === "xianyu" && <XianyuModule marks={marks} onChanged={invalidate} />}
              {module === "favs" && <FavsModule data={data} onChanged={invalidate} />}
            </section>
          </>
        )}
      </main>
    </div>
  );
}

function Overview({ data, period, mustWatch, weather, weatherPending, onSaved }: {
  data: Dash; period: Period; mustWatch: string[];
  weather: ApiResponse<typeof api, "getWeather"> | undefined; weatherPending: boolean;
  onSaved: () => void;
}) {
  const [editingCity, setEditingCity] = useState(false);
  const [cityInput, setCityInput] = useState("");
  const setCity = useMutation({
    mutationFn: (city: string) => api.setCity({ city }),
    onSuccess: () => { setEditingCity(false); onSaved(); },
  });
  const todayLabel = new Date(`${data.today}T00:00:00`).toLocaleDateString("zh-CN", {
    year: "numeric", month: "long", day: "numeric", weekday: "long",
  });
  const periodLabel = period === "daily" ? "今日" : period === "weekly" ? "本周（近 7 天）" : "本月（近 30 天）";

  return (
    <header className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="font-serif-cn text-2xl font-bold">{todayLabel}</h1>
        <span className="text-sm text-[var(--dim)]">{periodLabel}总览</span>
      </div>

      <div className="mt-3 border-t border-[var(--border)] pt-3">
        {!data.city && !editingCity && (
          <p className="text-sm text-[var(--dim)]">
            未设置城市，暂不显示天气。
            <button className="ml-2 font-medium text-[var(--accent)] underline" onClick={() => setEditingCity(true)}>设置城市</button>
          </p>
        )}
        {editingCity && (
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e: FormEvent) => { e.preventDefault(); setCity.mutate(cityInput.trim()); }}
          >
            <label htmlFor="city-input" className="text-sm">所在城市</label>
            <input
              id="city-input" value={cityInput} onChange={(e) => setCityInput(e.target.value)}
              placeholder="如：上海" {...FIELDS.setCity.city}
              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5"
            />
            <button type="submit" className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm text-[var(--on-accent)]" disabled={setCity.isPending}>保存</button>
            <button type="button" className="text-sm text-[var(--dim)]" onClick={() => setEditingCity(false)}>取消</button>
            {data.city && (
              <button type="button" className="text-sm text-[var(--red)]" onClick={() => setCity.mutate("")}>清除城市</button>
            )}
          </form>
        )}
        {data.city && !editingCity && (
          <div className="text-sm">
            {weatherPending && <span className="text-[var(--dim)]">天气加载中…</span>}
            {weather?.error && <span className="text-[var(--amber)]">{weather.error}</span>}
            {weather && weather.temperature !== null && period === "daily" && (
              <p>
                <span className="font-semibold">{weather.location ?? data.city}</span>
                {" "}{weather.description} {Math.round(weather.temperature)}°C
                {weather.feelsLike !== null && `（体感 ${Math.round(weather.feelsLike)}°C）`}
                {weather.high !== null && weather.low !== null && ` · 今日 ${Math.round(weather.low)}~${Math.round(weather.high)}°C`}
                {weather.precipitationChance !== null && ` · 降水概率 ${Math.round(weather.precipitationChance)}%`}
                {weather.wind && ` · 风 ${weather.wind}`}
              </p>
            )}
            {weather && period !== "daily" && weather.forecast.length > 0 && (
              <p className="text-[var(--dim)]">
                {weather.location ?? data.city} 近期趋势：
                {weather.forecast.slice(0, period === "weekly" ? 7 : 5).map((d) =>
                  `${fmtDate(d.date)} ${d.low !== null && d.high !== null ? `${Math.round(d.low)}~${Math.round(d.high)}°C` : ""}${d.precipitationChance !== null && d.precipitationChance >= 50 ? " 有雨" : ""}`,
                ).join("；")}
              </p>
            )}
            {weather && weather.alerts.length > 0 && (
              <p className="mt-1 font-medium text-[var(--red)]">⚠ 天气预警：{weather.alerts.join("；")}</p>
            )}
            <button className="mt-1 text-xs text-[var(--dim)] underline" onClick={() => { setCityInput(data.city); setEditingCity(true); }}>
              修改城市（{data.city}）
            </button>
          </div>
        )}
      </div>

      <div className="mt-3 border-t border-[var(--border)] pt-3">
        <h2 className="text-sm font-semibold text-[var(--amber)]">本周期必须关注</h2>
        {mustWatch.length === 0 ? (
          <p className="mt-1 text-sm text-[var(--dim)]">
            {data.edition ? "本周期暂无必须关注事项。" : "尚未生成本期情报，点「立即刷新」开始首次检索。"}
          </p>
        ) : (
          <ol className="mt-1.5 space-y-1">
            {mustWatch.map((s, i) => (
              <li key={i} className="flex gap-2 text-[15px] leading-snug">
                <span className="font-serif-cn font-bold text-[var(--amber)]">{i + 1}.</span>
                <span>{s}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </header>
  );
}

/* ---------- Intel modules (Top 10 + picks) ---------- */

function IntelModule({ moduleKey, items, trend, hasEdition, marks, onChanged }: {
  moduleKey: string; items: Item[]; trend: string; hasEdition: boolean;
  marks: Map<string, Dash["marks"][number]>; onChanged: () => void;
}) {
  const [showRest, setShowRest] = useState(false);
  const [category, setCategory] = useState("全部");
  const meta = MODULES.find((m) => m.key === moduleKey);
  const categories = useMemo(() => {
    const s = new Set<string>();
    for (const i of items) if (typeof i.meta.category === "string") s.add(i.meta.category);
    return ["全部", ...s];
  }, [items]);
  const filtered = category === "全部" ? items : items.filter((i) => i.meta.category === category);
  const top = filtered.filter((i) => i.kind === "top").sort((a, b) => a.rank - b.rank);
  const picks = filtered.filter((i) => i.kind === "pick").sort((a, b) => a.rank - b.rank);

  if (!hasEdition) {
    return <EmptyState text="本周期还没有情报。点上方「立即刷新」进行首次真实检索，或等待定时更新（每日 08:00 / 每周一 08:30 / 每月 1 号 09:00）。" />;
  }
  return (
    <div>
      <ModuleTitle title={meta?.label ?? ""} sub={meta?.sub ?? ""} count={top.length} />
      {trend && (
        <p className="mb-4 rounded-[var(--radius)] bg-[var(--surface-alt)] p-3.5 text-sm leading-relaxed">
          <span className="font-semibold text-[var(--accent)]">{moduleKey === "github" ? "GitHub 趋势小结：" : "热点动向小结："}</span>{trend}
        </p>
      )}
      {categories.length > 2 && (
        <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="按分类筛选">
          {categories.map((c) => (
            <button key={c} aria-pressed={category === c}
              className={`rounded-full border px-3 py-1 text-xs ${category === c ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"}`}
              onClick={() => setCategory(c)}>{c}</button>
          ))}
        </div>
      )}
      {top.length === 0 && <EmptyState text="本期该栏目没有检索到符合条件的内容（不凑数）。" />}
      <div className="space-y-3">
        {top.slice(0, 3).map((i) => <ItemCard key={i.id} item={i} highlight marks={marks} onChanged={onChanged} />)}
      </div>
      {top.length > 3 && (
        <>
          <button
            className="mt-3 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] py-2.5 text-sm text-[var(--dim)]"
            aria-expanded={showRest} onClick={() => setShowRest(!showRest)}
          >
            {showRest ? "收起第 4–10 名" : `展开第 4–${top.length} 名（紧凑列表）`}
          </button>
          {showRest && (
            <div className="mt-2 divide-y divide-[var(--border)] rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
              {top.slice(3).map((i) => <ItemCard key={i.id} item={i} compact marks={marks} onChanged={onChanged} />)}
            </div>
          )}
        </>
      )}
      {picks.length > 0 && (
        <div className="mt-6">
          <h3 className="font-serif-cn text-lg font-bold">AI 严选 · 有趣发现</h3>
          <div className="mt-2 space-y-3">
            {picks.map((i) => <ItemCard key={i.id} item={i} pick marks={marks} onChanged={onChanged} />)}
          </div>
        </div>
      )}
    </div>
  );
}

function ItemCard({ item, highlight, compact, pick, marks, onChanged }: {
  item: Item; highlight?: boolean; compact?: boolean; pick?: boolean;
  marks: Map<string, Dash["marks"][number]>; onChanged: () => void;
}) {
  const key = item.sources[0]?.url || `${item.module}|${item.title}`;
  const mark = marks.get(key);
  const ignored = mark?.state === "ignored";
  const [showIgnored, setShowIgnored] = useState(false);
  const markMut = useMutation({
    mutationFn: (args: { state?: "none" | "read" | "ignored"; fav?: boolean }) =>
      api.markItem({ itemKey: key, title: item.title, url: item.sources[0]?.url ?? "", state: args.state ?? null, fav: args.fav ?? null }),
    onSuccess: onChanged,
  });
  if (ignored && !showIgnored) {
    return (
      <div className={`${compact ? "px-3.5 py-2" : "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2"} flex items-center gap-2 text-sm text-[var(--dim)]`}>
        <span className="truncate line-through">{item.title}</span>
        <button className="ml-auto shrink-0 underline" onClick={() => setShowIgnored(true)}>已忽略 · 查看</button>
        <button className="shrink-0 underline" onClick={() => markMut.mutate({ state: "none" })}>恢复</button>
      </div>
    );
  }
  const m = item.meta;
  return (
    <article className={`${compact ? "px-3.5 py-3" : "rounded-[var(--radius)] border bg-[var(--surface)] p-4"} ${highlight ? "border-[var(--amber)]" : "border-[var(--border)]"} ${mark?.state === "read" ? "opacity-60" : ""}`}>
      <div className="flex items-start gap-2.5">
        {!pick && <span className={`font-serif-cn text-xl font-bold leading-none ${highlight ? "text-[var(--amber)]" : "text-[var(--dim)]"}`}>{item.rank}</span>}
        <div className="min-w-0 flex-1">
          <h4 className={`${compact ? "text-[15px]" : "text-base"} font-semibold leading-snug`}>
            {item.sources[0] ? (
              <a href={item.sources[0].url} target="_blank" rel="noreferrer" className="hover:underline">{item.title}</a>
            ) : item.title}
            {item.isRepeat && <span className="ml-2 rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-xs font-normal text-[var(--accent)]">连续上榜</span>}
          </h4>
          <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-[var(--dim)]">
            {typeof m.language === "string" && m.language && <span>{m.language}</span>}
            {typeof m.starsGain === "number" && <span className="font-medium text-[var(--amber)]">+{stars(m.starsGain)} Star</span>}
            {typeof m.starsTotal === "number" && <span>总 {stars(m.starsTotal)} Star</span>}
            {typeof m.category === "string" && m.category && <span>{m.category}</span>}
            {typeof m.verifyStatus === "string" && m.verifyStatus && (
              <span className={m.verifyStatus === "已确认" ? "text-[var(--accent)]" : "text-[var(--amber)]"}>{m.verifyStatus}</span>
            )}
            {typeof m.kind2 === "string" && m.kind2 && <span>{m.kind2}</span>}
            {typeof m.price === "string" && m.price && <span className="font-medium text-[var(--amber)]">{m.price}</span>}
            {item.publishedAt && <span>{fmtDate(item.publishedAt)}</span>}
          </p>
          {item.summary && <p className="mt-1.5 text-sm leading-relaxed">{item.summary}</p>}
          {item.detail && <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{pick ? `推荐理由：${item.detail}` : item.detail}</p>}
          {item.sources.length > 0 && (
            <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs">
              {item.sources.map((s, idx) => (
                <a key={idx} href={s.url} target="_blank" rel="noreferrer" className="text-[var(--accent)] underline">
                  {s.name || "原文"}{item.sources.length > 1 ? ` ${idx + 1}` : ""}
                </a>
              ))}
            </p>
          )}
          <div className="mt-2 flex gap-2 text-xs">
            <button aria-pressed={mark?.state === "read"} className="rounded-full border border-[var(--border)] px-2.5 py-1"
              onClick={() => markMut.mutate({ state: mark?.state === "read" ? "none" : "read" })}>
              {mark?.state === "read" ? "已读 ✓" : "已读"}
            </button>
            <button className="rounded-full border border-[var(--border)] px-2.5 py-1"
              onClick={() => markMut.mutate({ state: "ignored" })}>忽略</button>
            <button aria-pressed={!!mark?.fav} className={`rounded-full border px-2.5 py-1 ${mark?.fav ? "border-[var(--amber)] text-[var(--amber)]" : "border-[var(--border)]"}`}
              onClick={() => markMut.mutate({ fav: !mark?.fav })}>
              {mark?.fav ? "已收藏 ★" : "收藏稍后看"}
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}

/* ---------- Benefits ---------- */

function BenefitsModule({ benefits, summary, onChanged }: { benefits: Benefit[]; summary: string; onChanged: () => void }) {
  const [search, setSearch] = useState("");
  const [cat, setCat] = useState("全部");
  const [status, setStatus] = useState("全部");
  const [noCardOnly, setNoCardOnly] = useState(false);
  const [showIneligible, setShowIneligible] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [parseText, setParseText] = useState("");
  const [parseMsg, setParseMsg] = useState("");
  const parse = useMutation({
    mutationFn: () => api.parseBenefit({ text: parseText }),
    onSuccess: (r) => { setParseMsg(`已解析入表：${r.name}`); setParseText(""); onChanged(); },
    onError: (e) => setParseMsg(e instanceof Error ? e.message : "解析失败，请检查文字后重试。"),
  });

  const active = benefits.filter((b) => !b.archived);
  const archived = benefits.filter((b) => b.archived);
  const expiring = active.filter((b) => b.status === "expiring").length;
  const recent = active.filter((b) => Date.now() - new Date(b.firstSeenAt).getTime() < 7 * 864e5).length;
  const watch = active.filter((b) => b.watchlist);

  const match = (b: Benefit) =>
    (cat === "全部" || b.category === cat) &&
    (status === "全部" || b.status === status) &&
    (!noCardOnly || b.tags.includes("无需信用卡")) &&
    (!search || `${b.name} ${b.provider ?? ""} ${b.amount}`.toLowerCase().includes(search.toLowerCase()));
  const eligible = active.filter((b) => b.eligible && match(b));
  const ineligible = active.filter((b) => !b.eligible && match(b));

  return (
    <div>
      <ModuleTitle title="赛博鸡蛋 & API 福利" sub="免费额度与限时活动" count={eligible.length} />
      <p className="mb-4 rounded-[var(--radius)] bg-[var(--surface-alt)] p-3.5 text-sm leading-relaxed">
        本期汇总：近 7 天新增 {recent} 条 · 即将到期 {expiring} 条
        {summary ? ` · ${summary}` : ""}
        {expiring > 0 && <span className="font-medium text-[var(--amber)]"> 优先领取即将到期的。</span>}
      </p>

      {watch.length > 0 && (
        <div className="mb-5">
          <h3 className="font-serif-cn text-lg font-bold">重点盯守</h3>
          <p className="text-xs text-[var(--dim)]">ChatGPT / Google One / Google AI·Gemini / Claude / Perplexity / Copilot 官方免费试用与优惠</p>
          <div className="mt-2 space-y-3">
            {watch.map((b) => <BenefitCard key={b.id} b={b} onChanged={onChanged} />)}
          </div>
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input aria-label="搜索福利" placeholder="搜索名称/提供方" value={search} onChange={(e) => setSearch(e.target.value)}
          className="min-w-40 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm" />
        <select aria-label="按分类筛选" value={cat} onChange={(e) => setCat(e.target.value)}
          className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-sm">
          <option value="全部">全部分类</option>
          {Object.entries(CAT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select aria-label="按状态筛选" value={status} onChange={(e) => setStatus(e.target.value)}
          className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-sm">
          <option value="全部">全部状态</option>
          {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={noCardOnly} onChange={(e) => setNoCardOnly(e.target.checked)} className="h-4 w-4" />
          只看无需信用卡
        </label>
        <button className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm text-[var(--on-accent)]" onClick={() => setShowAdd(!showAdd)}>
          {showAdd ? "收起" : "手动添加"}
        </button>
      </div>

      {showAdd && <BenefitForm onDone={() => { setShowAdd(false); onChanged(); }} />}

      <div className="mb-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3.5">
        <label htmlFor="parse-input" className="text-sm font-medium">粘贴活动链接或介绍文字，自动解析入表</label>
        <textarea {...FIELDS.parseBenefit.text} id="parse-input" value={parseText} onChange={(e) => setParseText(e.target.value)} rows={3}
          className="mt-2 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
          placeholder="把活动链接或介绍粘贴到这里…" />
        <div className="mt-2 flex items-center gap-3">
          <button className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-sm text-[var(--on-accent)] disabled:opacity-50"
            disabled={parse.isPending || parseText.trim().length < 4} onClick={() => parse.mutate()}>
            {parse.isPending ? "解析中…" : "解析入表"}
          </button>
          {parseMsg && <span role="status" className="text-sm text-[var(--dim)]">{parseMsg}</span>}
        </div>
      </div>

      {eligible.length === 0 && <EmptyState text="暂无符合条件的福利。点上方「立即刷新」检索，或手动添加/粘贴解析。" />}
      <div className="space-y-3">
        {eligible.map((b) => <BenefitCard key={b.id} b={b} onChanged={onChanged} />)}
      </div>

      {ineligible.length > 0 && (
        <div className="mt-5">
          <button className="w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] py-2.5 text-sm text-[var(--dim)]"
            aria-expanded={showIneligible} onClick={() => setShowIneligible(!showIneligible)}>
            {showIneligible ? "收起" : `展开 ${ineligible.length} 条你领不了的（需海外绑卡/验证或学生教师资格，仅记录）`}
          </button>
          {showIneligible && (
            <div className="mt-2 space-y-3 opacity-75">
              {ineligible.map((b) => <BenefitCard key={b.id} b={b} onChanged={onChanged} />)}
            </div>
          )}
        </div>
      )}

      {archived.length > 0 && (
        <div className="mt-5">
          <button className="w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] py-2.5 text-sm text-[var(--dim)]"
            aria-expanded={showArchived} onClick={() => setShowArchived(!showArchived)}>
            {showArchived ? "收起归档" : `已归档/已过期 ${archived.length} 条（可恢复）`}
          </button>
          {showArchived && (
            <div className="mt-2 space-y-3 opacity-75">
              {archived.map((b) => <BenefitCard key={b.id} b={b} onChanged={onChanged} />)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function BenefitCard({ b, onChanged }: { b: Benefit; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const mark = useMutation({
    mutationFn: (args: { userMark?: "none" | "claimed" | "ignored" | "read"; fav?: boolean }) =>
      api.markBenefit({ id: b.id, userMark: args.userMark ?? null, fav: args.fav ?? null }),
    onSuccess: onChanged,
  });
  const archive = useMutation({
    mutationFn: (archived: boolean) => api.archiveBenefit({ id: b.id, archived }),
    onSuccess: onChanged,
  });
  const del = useMutation({ mutationFn: () => api.deleteBenefit({ id: b.id }), onSuccess: onChanged });
  if (editing) return <BenefitForm initial={b} onDone={() => { setEditing(false); onChanged(); }} />;
  return (
    <article className={`rounded-[var(--radius)] border bg-[var(--surface)] p-4 ${b.status === "expiring" ? "border-[var(--amber)]" : "border-[var(--border)]"} ${b.userMark === "ignored" || b.userMark === "read" ? "opacity-60" : ""}`}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h4 className="text-base font-semibold">
          {b.sourceUrl ? <a href={b.sourceUrl} target="_blank" rel="noreferrer" className="hover:underline">{b.name}</a> : b.name}
        </h4>
        <span className={`rounded px-1.5 py-0.5 text-xs ${b.status === "available" ? "bg-[var(--accent)] text-[var(--on-accent)]" : b.status === "expiring" ? "bg-[var(--amber)] text-white" : "bg-[var(--surface-alt)] text-[var(--dim)]"}`}>
          {STATUS_LABEL[b.status] ?? b.status}
        </span>
        {!b.eligible && <span className="rounded bg-[var(--red)] px-1.5 py-0.5 text-xs text-white">你领不了</span>}
        {b.needsManual && <span className="rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-xs text-[var(--amber)]">需人工接管（登录/验证）</span>}
        {b.userMark === "claimed" && <span className="text-xs font-medium text-[var(--accent)]">已领 ✓</span>}
      </div>
      <p className="mt-1 text-sm">
        {[b.provider, CAT_LABEL[b.category] ?? b.category, b.amount].filter(Boolean).join(" · ")}
        <span className="ml-2 text-[var(--amber)]" aria-label={`难度 ${b.difficulty} 星`}>{"★".repeat(b.difficulty)}{"☆".repeat(5 - b.difficulty)}</span>
      </p>
      <dl className="mt-1.5 space-y-0.5 text-sm text-[var(--dim)]">
        {b.requirement && <div>门槛：{b.requirement}</div>}
        {(b.deadlineText || b.deadlineAt) && <div>截止：{b.deadlineText ?? fmtDate(b.deadlineAt)}</div>}
        {!b.eligible && b.ineligibleReason && <div className="text-[var(--red)]">{b.ineligibleReason}</div>}
        {b.claimTip && <div>领取提示：{b.claimTip}</div>}
        {b.notes && <div>注意：{b.notes}</div>}
      </dl>
      {b.tags.length > 0 && (
        <p className="mt-2 flex flex-wrap gap-1.5">
          {b.tags.map((t) => (
            <span key={t} className={`rounded-full px-2 py-0.5 text-xs ${t === "无需信用卡" || t === "长期免费" ? "bg-[var(--surface-alt)] text-[var(--accent)]" : t === "自动续费" || t === "需绑卡" ? "bg-[var(--surface-alt)] text-[var(--red)]" : "bg-[var(--surface-alt)] text-[var(--dim)]"}`}>{t}</span>
          ))}
        </p>
      )}
      <div className="mt-2.5 flex flex-wrap gap-2 text-xs">
        {b.sourceUrl && (
          <a href={b.sourceUrl} target="_blank" rel="noreferrer" className="rounded-full border border-[var(--border)] px-2.5 py-1 text-[var(--accent)]">
            来源{b.sourceName ? `：${b.sourceName}` : ""}
          </a>
        )}
        <button aria-pressed={b.userMark === "claimed"} className="rounded-full border border-[var(--border)] px-2.5 py-1"
          onClick={() => mark.mutate({ userMark: b.userMark === "claimed" ? "none" : "claimed" })}>已领</button>
        <button aria-pressed={b.userMark === "read"} className="rounded-full border border-[var(--border)] px-2.5 py-1"
          onClick={() => mark.mutate({ userMark: b.userMark === "read" ? "none" : "read" })}>已读</button>
        <button aria-pressed={b.userMark === "ignored"} className="rounded-full border border-[var(--border)] px-2.5 py-1"
          onClick={() => mark.mutate({ userMark: b.userMark === "ignored" ? "none" : "ignored" })}>忽略</button>
        <button aria-pressed={b.fav} className={`rounded-full border px-2.5 py-1 ${b.fav ? "border-[var(--amber)] text-[var(--amber)]" : "border-[var(--border)]"}`}
          onClick={() => mark.mutate({ fav: !b.fav })}>{b.fav ? "已收藏 ★" : "收藏稍后看"}</button>
        <button className="rounded-full border border-[var(--border)] px-2.5 py-1" onClick={() => setEditing(true)}>编辑</button>
        <button className="rounded-full border border-[var(--border)] px-2.5 py-1" onClick={() => archive.mutate(!b.archived)}>
          {b.archived ? "恢复" : "归档"}
        </button>
        <button className="rounded-full border border-[var(--border)] px-2.5 py-1 text-[var(--red)]" onClick={() => del.mutate()}>删除</button>
      </div>
    </article>
  );
}

function BenefitForm({ initial, onDone }: { initial?: Benefit; onDone: () => void }) {
  const [name, setName] = useState(initial?.name ?? "");
  const [provider, setProvider] = useState(initial?.provider ?? "");
  const [category, setCategory] = useState(initial?.category ?? "other");
  const [sourceUrl, setSourceUrl] = useState(initial?.sourceUrl ?? "");
  const [amount, setAmount] = useState(initial?.amount ?? "");
  const [requirement, setRequirement] = useState(initial?.requirement ?? "");
  const [deadlineText, setDeadlineText] = useState(initial?.deadlineText ?? "");
  const [status, setStatus] = useState(initial?.status === "expiring" ? "available" : initial?.status ?? "pending");
  const [tags, setTags] = useState((initial?.tags ?? []).join("、"));
  const [eligible, setEligible] = useState(initial?.eligible ?? true);
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: () => api.upsertBenefit({
      id: initial?.id ?? null,
      benefit: {
        name: name.trim(), provider: provider || null, category: category as "token" | "membership" | "deal" | "cloud" | "gpu" | "other",
        sourceUrl: sourceUrl || null, sourceName: initial?.sourceName ?? null,
        requirement, amount, deadlineText: deadlineText || null, deadlineAt: initial?.deadlineAt ?? null,
        difficulty: initial?.difficulty ?? 2, status: status as "available" | "pending" | "ended",
        priority: initial?.priority ?? 0, claimTip: initial?.claimTip ?? "", notes: initial?.notes ?? "",
        tags: tags.split(/[、,，]/).map((t) => t.trim()).filter(Boolean),
        needsManual: initial?.needsManual ?? false, eligible,
        ineligibleReason: eligible ? "" : initial?.ineligibleReason || "你领不了",
        watchlist: initial?.watchlist ?? false,
      },
    }),
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : "保存失败"),
  });
  const inputCls = "w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm";
  return (
    <form className="mb-4 grid gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:grid-cols-2"
      onSubmit={(e: FormEvent) => { e.preventDefault(); if (!name.trim()) { setError("福利名称不能为空"); return; } save.mutate(); }}>
      <label className="text-sm">福利名称*<input aria-label="福利名称" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} {...FIELDS.upsertBenefit.benefit.name} /></label>
      <label className="text-sm">提供方<input {...FIELDS.upsertBenefit.benefit.provider} aria-label="提供方" className={inputCls} value={provider} onChange={(e) => setProvider(e.target.value)} /></label>
      <label className="text-sm">分类
        <select aria-label="分类" className={inputCls} value={category} onChange={(e) => setCategory(e.target.value)}>
          {Object.entries(CAT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <label className="text-sm">状态
        <select aria-label="状态" className={inputCls} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="available">可领</option><option value="pending">待验证</option><option value="ended">已结束</option>
        </select>
      </label>
      <label className="text-sm sm:col-span-2">来源链接<input {...FIELDS.upsertBenefit.benefit.sourceUrl} aria-label="来源链接" className={inputCls} value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://…" /></label>
      <label className="text-sm">额度/时长<input {...FIELDS.upsertBenefit.benefit.amount} aria-label="额度或时长" className={inputCls} value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
      <label className="text-sm">领取门槛<input {...FIELDS.upsertBenefit.benefit.requirement} aria-label="领取门槛" className={inputCls} value={requirement} onChange={(e) => setRequirement(e.target.value)} /></label>
      <label className="text-sm">到期截止<input {...FIELDS.upsertBenefit.benefit.deadlineText} aria-label="到期截止" className={inputCls} value={deadlineText} onChange={(e) => setDeadlineText(e.target.value)} placeholder="如 2026-12-31" /></label>
      <label className="text-sm">标签（、分隔）<input aria-label="标签" className={inputCls} value={tags} onChange={(e) => setTags(e.target.value)} placeholder="无需信用卡、限量" /></label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={eligible} onChange={(e) => setEligible(e.target.checked)} className="h-4 w-4" />
        我能领（取消勾选 = 你领不了，仅记录）
      </label>
      {error && <p role="alert" className="text-sm text-[var(--red)] sm:col-span-2">{error}</p>}
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-sm text-[var(--on-accent)]" disabled={save.isPending}>保存</button>
        <button type="button" className="text-sm text-[var(--dim)]" onClick={onDone}>取消</button>
      </div>
    </form>
  );
}

/* ---------- Bills ---------- */

function BillsModule({ bills, dueBills, period, onChanged }: { bills: Bill[]; dueBills: Bill[]; period: Period; onChanged: () => void }) {
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Bill | null>(null);
  const windowLabel = period === "daily" ? "未来 7 天" : period === "weekly" ? "未来 14 天" : "本月及下月初";
  return (
    <div>
      <ModuleTitle title="保底线" sub="资产与日程" count={dueBills.length} />
      <p className="mb-4 rounded-[var(--radius)] bg-[var(--surface-alt)] p-3.5 text-sm leading-relaxed">
        邮箱与日历尚未连接，这里不会自动检索账单邮件或日程。手动添加的账单/续费/DDL 会按周期窗口（当前：{windowLabel}）提醒，并进入顶部「必须关注」。
      </p>
      <button className="mb-3 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm text-[var(--on-accent)]"
        onClick={() => { setEditing(null); setShowForm(!showForm); }}>
        {showForm && !editing ? "收起" : "添加账单 / 续费 / DDL"}
      </button>
      {showForm && <BillForm initial={editing ?? undefined} onDone={() => { setShowForm(false); setEditing(null); onChanged(); }} />}
      {bills.length === 0 && !showForm && <EmptyState text="还没有手动条目。添加你的订阅续费、域名、VPS 账单或重要 DDL 后，这里会按到期日提醒。" />}
      <div className="space-y-2.5">
        {bills.map((b) => (
          <BillRow key={b.id} b={b} urgent={dueBills.some((d) => d.id === b.id)} onChanged={onChanged}
            onEdit={() => { setEditing(b); setShowForm(true); }} />
        ))}
      </div>
    </div>
  );
}

function BillRow({ b, urgent, onChanged, onEdit }: { b: Bill; urgent: boolean; onChanged: () => void; onEdit: () => void }) {
  const toggle = useMutation({ mutationFn: () => api.toggleBillDone({ id: b.id, done: !b.done }), onSuccess: onChanged });
  const del = useMutation({ mutationFn: () => api.deleteBill({ id: b.id }), onSuccess: onChanged });
  return (
    <article className={`flex items-start gap-3 rounded-[var(--radius)] border bg-[var(--surface)] p-3.5 ${urgent ? "border-[var(--amber)]" : "border-[var(--border)]"} ${b.done ? "opacity-55" : ""}`}>
      <input type="checkbox" aria-label={`标记 ${b.name} 已处理`} checked={b.done} onChange={() => toggle.mutate()} className="mt-1 h-5 w-5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className={`font-medium ${b.done ? "line-through" : ""}`}>
          {b.name}
          <span className="ml-2 rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-xs text-[var(--dim)]">{b.kind === "bill" ? "账单/续费" : "DDL"}</span>
          {b.autoRenew && <span className="ml-1.5 rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-xs text-[var(--amber)]">自动续费</span>}
        </p>
        <p className="text-sm text-[var(--dim)]">
          到期 {b.dueDate}{b.amount && ` · ${b.amount}`}{b.note && ` · ${b.note}`}
        </p>
      </div>
      <button className="shrink-0 text-sm text-[var(--dim)] underline" onClick={onEdit}>编辑</button>
      <button className="shrink-0 text-sm text-[var(--red)] underline" onClick={() => del.mutate()}>删除</button>
    </article>
  );
}

function BillForm({ initial, onDone }: { initial?: Bill; onDone: () => void }) {
  const [name, setName] = useState(initial?.name ?? "");
  const [kind, setKind] = useState(initial?.kind ?? "bill");
  const [amount, setAmount] = useState(initial?.amount ?? "");
  const [dueDate, setDueDate] = useState(initial?.dueDate ?? "");
  const [autoRenew, setAutoRenew] = useState(initial?.autoRenew ?? false);
  const [note, setNote] = useState(initial?.note ?? "");
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: () => api.upsertBill({
      id: initial?.id ?? null, name: name.trim(), kind: kind as "bill" | "ddl",
      amount, dueDate, autoRenew, note,
    }),
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : "保存失败"),
  });
  const inputCls = "w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm";
  return (
    <form className="mb-4 grid gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:grid-cols-2"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!name.trim()) { setError("名称不能为空"); return; }
        if (!dueDate) { setError("请选择到期/续费日期"); return; }
        save.mutate();
      }}>
      <label className="text-sm">名称*<input aria-label="名称" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} {...FIELDS.upsertBill.name} placeholder="如：VPS 续费 / 域名到期" /></label>
      <label className="text-sm">类型
        <select aria-label="类型" className={inputCls} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="bill">账单/续费</option><option value="ddl">重要节点/DDL</option>
        </select>
      </label>
      <label className="text-sm">金额<input {...FIELDS.upsertBill.amount} aria-label="金额" className={inputCls} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="如 ¥99/月" /></label>
      <label className="text-sm">到期/续费日期*<input aria-label="到期日期" type="date" className={inputCls} value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></label>
      <label className="text-sm sm:col-span-2">备注<input {...FIELDS.upsertBill.note} aria-label="备注" className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={autoRenew} onChange={(e) => setAutoRenew(e.target.checked)} className="h-4 w-4" />自动续费
      </label>
      {error && <p role="alert" className="text-sm text-[var(--red)] sm:col-span-2">{error}</p>}
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-sm text-[var(--on-accent)]" disabled={save.isPending}>保存</button>
        <button type="button" className="text-sm text-[var(--dim)]" onClick={onDone}>取消</button>
      </div>
    </form>
  );
}

/* ---------- Favorites ---------- */

function FavsModule({ data, onChanged }: { data: Dash; onChanged: () => void }) {
  const favMarks = data.marks.filter((m) => m.fav);
  const favBenefits = data.benefits.filter((b) => b.fav);
  const unmark = useMutation({
    mutationFn: (key: string) => api.markItem({ itemKey: key, title: "", url: "", state: null, fav: false }),
    onSuccess: onChanged,
  });
  return (
    <div>
      <ModuleTitle title="收藏" sub="稍后看" count={favMarks.length + favBenefits.length} />
      {favMarks.length === 0 && favBenefits.length === 0 && (
        <EmptyState text="还没有收藏。在各栏目条目上点「收藏稍后看」，会汇总到这里。" />
      )}
      <div className="space-y-2.5">
        {favMarks.map((m) => (
          <article key={m.itemKey} className="flex items-center gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3.5">
            <div className="min-w-0 flex-1">
              {m.url ? <a href={m.url} target="_blank" rel="noreferrer" className="font-medium hover:underline">{m.title || m.url}</a>
                : <span className="font-medium">{m.title}</span>}
            </div>
            <button className="shrink-0 text-sm text-[var(--dim)] underline" onClick={() => unmark.mutate(m.itemKey)}>取消收藏</button>
          </article>
        ))}
        {favBenefits.map((b) => <BenefitCard key={b.id} b={b} onChanged={onChanged} />)}
      </div>
    </div>
  );
}

function ModuleTitle({ title, sub, count }: { title: string; sub: string; count: number }) {
  return (
    <div className="mb-3 flex items-baseline gap-2">
      <h2 className="font-serif-cn text-xl font-bold">{title}</h2>
      <span className="text-sm text-[var(--dim)]">{sub}</span>
      {count > 0 && <span className="text-xs text-[var(--dim)]">Top {Math.min(count, 10)}{count > 10 ? ` / 共 ${count}` : ""}</span>}
    </div>
  );
}

function EmptyState({ text }: { text: string }) {
  return (
    <p className="rounded-[var(--radius)] border border-dashed border-[var(--border)] bg-[var(--surface)] p-5 text-center text-sm leading-relaxed text-[var(--dim)]">
      {text}
    </p>
  );
}

/* ---------- Xianyu （闲鱼好价） ---------- */

const XY_CATEGORIES = ["手机", "笔记本电脑", "平板", "耳机/音响", "相机/镜头", "游戏机/掌机", "电脑硬件", "显示器", "键盘鼠标外设", "智能手表/手环", "其他"];
const XY_CONDITIONS = ["全新", "几乎全新", "轻微使用", "明显使用"];
const RISK_LABEL: Record<string, string> = { low: "低风险", medium: "中风险", high: "高风险" };

function RiskBadge({ level }: { level: string }) {
  const cls = level === "high" ? "bg-[var(--red)] text-white" : level === "medium" ? "bg-[var(--amber)] text-white" : "bg-[var(--accent)] text-[var(--on-accent)]";
  return <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${cls}`}>{RISK_LABEL[level] ?? level}</span>;
}

function XianyuModule({ marks, onChanged }: { marks: Map<string, Dash["marks"][number]>; onChanged: () => void }) {
  const queryClient = useQueryClient();
  const xy = useQuery({
    queryKey: ["xianyu"], queryFn: () => api.getXianyu({}),
    // While a search is pending/running (Mac Chrome route writes results
    // back asynchronously), poll so new listings appear without a reload.
    refetchInterval: (query) => {
      const s = query.state.data?.searchState.status;
      return s === "running" || s === "pending" ? 5000 : false;
    },
  });
  const [draft, setDraft] = useState<null | {
    categories: string[]; keyword: string; priceMin: string; priceMax: string;
    conditions: string[]; freeShippingOnly: boolean; sellerType: string; sort: string;
  }>(null);
  const [msg, setMsg] = useState("");
  const [showRest, setShowRest] = useState(false);
  const [analyzeText, setAnalyzeText] = useState("");
  const [analyzeRef, setAnalyzeRef] = useState("");
  const [analyzeMsg, setAnalyzeMsg] = useState("");

  const refreshXy = () => { void queryClient.invalidateQueries({ queryKey: ["xianyu"] }); onChanged(); };
  const saveFilter = useMutation({
    mutationFn: (thenRefresh: boolean) => api.saveXianyuFilter({ filter: {
      categories: f.categories, keyword: f.keyword.trim(),
      priceMin: f.priceMin ? Number(f.priceMin) : null,
      priceMax: f.priceMax ? Number(f.priceMax) : null,
      conditions: f.conditions, freeShippingOnly: f.freeShippingOnly,
      sellerType: f.sellerType as "any" | "personal" | "merchant",
      sort: f.sort as "value" | "priceAsc" | "newest",
    } }).then(async (r) => {
      if (thenRefresh && r.filterActive) {
        setMsg("筛选已保存，正在启动闲鱼检索…");
        const rr = await api.refreshXianyu({});
        setMsg(rr.message);
      } else if (thenRefresh) {
        setMsg("筛选已保存，但还没选类别也没填关键词——请至少选一个类别或填型号关键词，再点「保存并立即检索闲鱼」。");
      } else setMsg(r.filterActive ? "筛选已保存。点「保存并立即检索闲鱼」会马上按此筛选检索；每日 08:10 也会按此筛选自动检索。" : "筛选已保存。未选类别/关键词时不会检索。");
      return r;
    }),
    onSuccess: refreshXy,
    onError: (e) => setMsg(`保存/检索失败：${e instanceof Error ? e.message : "请稍后重试"}`),
  });
  const analyze = useMutation({
    mutationFn: () => api.analyzeXianyuLink({ text: analyzeText, marketRefPrice: analyzeRef ? Number(analyzeRef) : null }),
    onSuccess: (r) => { setAnalyzeMsg(`分析完成：结论「${r.conclusion}」`); setAnalyzeText(""); refreshXy(); },
    onError: (e) => setAnalyzeMsg(e instanceof Error ? e.message : "分析失败，请重试"),
  });
  const delAnalysis = useMutation({ mutationFn: (id: number) => api.deleteXianyuAnalysis({ id }), onSuccess: refreshXy });

  if (xy.isPending) return <p className="py-10 text-center text-[var(--dim)]">加载闲鱼好价…</p>;
  if (xy.error || !xy.data) return <EmptyState text="闲鱼模块加载失败，请稍后重试。" />;
  const data = xy.data;
  const f = draft ?? {
    categories: data.filter.categories, keyword: data.filter.keyword,
    priceMin: data.filter.priceMin?.toString() ?? "", priceMax: data.filter.priceMax?.toString() ?? "",
    conditions: data.filter.conditions, freeShippingOnly: data.filter.freeShippingOnly,
    sellerType: data.filter.sellerType, sort: data.filter.sort,
  };
  const setF = (patch: Partial<typeof f>) => setDraft({ ...f, ...patch });
  const toggleIn = (list: string[], v: string) => list.includes(v) ? list.filter((x) => x !== v) : [...list, v];

  const listings = [...data.listings].sort((a, b) => {
    if (f.sort === "priceAsc") return (a.price ?? Infinity) - (b.price ?? Infinity);
    if (f.sort === "newest") return (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "");
    return (b.discountPct ?? -999) - (a.discountPct ?? -999);
  });
  const search = data.searchState;
  const searchRunning = search.status === "running";
  const searchPending = search.status === "pending";
  // The displayed batch is the last SUCCESSFUL search. A newer pending/
  // failed attempt is shown as a secondary note only — it never hides
  // or replaces the successful batch below.
  const attemptAfterSuccess = (() => {
    if (search.status === "done" || search.status === "idle") return false;
    if (!data.lastSearchAt) return true;
    const attemptAt = search.finishedAt ?? search.startedAt;
    return !attemptAt || attemptAt > data.lastSearchAt;
  })();
  const chip = (active: boolean) => `rounded-full border px-3 py-1 text-xs ${active ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"}`;
  const inputCls = "rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm";

  return (
    <div>
      <ModuleTitle title="闲鱼好价" sub="二手数码 · 风险分析" count={listings.length} />

      {/* Filter */}
      <div className="mb-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
        <h3 className="text-sm font-semibold">筛选模式（可多选，保存后检索时沿用）</h3>
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
          点「保存并立即检索闲鱼」就会直接提交检索：自动执行器约 1 分钟内经你 Mac 的 Chrome 登录状态打开闲鱼按筛选搜索，完成后自动把商品写回本页，不用再到聊天里催。检索时需 Mac 与 Chrome 开着、闲鱼保持登录（云端无闲鱼登录态，搜不到商品）；每日 08:10 也会按保存的筛选自动检索一次。新结果到达前保留当前商品批次，检索失败会明确说明原因且不清空已有商品。
        </p>
        <p className="mt-2 text-xs text-[var(--dim)]">数码产品类别</p>
        <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-label="选择数码产品类别">
          {XY_CATEGORIES.map((c) => (
            <button key={c} aria-pressed={f.categories.includes(c)} className={chip(f.categories.includes(c))}
              onClick={() => setF({ categories: toggleIn(f.categories, c) })}>{c}</button>
          ))}
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <label className="text-sm">自定义关键词/型号
            <input {...FIELDS.saveXianyuFilter.filter.keyword} aria-label="自定义关键词或型号" className={`${inputCls} mt-1 w-full`} value={f.keyword}
              onChange={(e) => setF({ keyword: e.target.value })} placeholder="如 iPhone 17 Pro、RTX 5070" />
          </label>
          <div className="flex items-end gap-2">
            <label className="flex-1 text-sm">最低价（元）
              <input {...FIELDS.saveXianyuFilter.filter.priceMin} aria-label="最低价" type="number" className={`${inputCls} mt-1 w-full`} value={f.priceMin}
                onChange={(e) => setF({ priceMin: e.target.value })} placeholder="不限" />
            </label>
            <label className="flex-1 text-sm">最高价（元）
              <input {...FIELDS.saveXianyuFilter.filter.priceMax} aria-label="最高价" type="number" className={`${inputCls} mt-1 w-full`} value={f.priceMax}
                onChange={(e) => setF({ priceMax: e.target.value })} placeholder="不限" />
            </label>
          </div>
        </div>
        <p className="mt-3 text-xs text-[var(--dim)]">成色</p>
        <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-label="选择成色">
          {XY_CONDITIONS.map((c) => (
            <button key={c} aria-pressed={f.conditions.includes(c)} className={chip(f.conditions.includes(c))}
              onClick={() => setF({ conditions: toggleIn(f.conditions, c) })}>{c}</button>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={f.freeShippingOnly} onChange={(e) => setF({ freeShippingOnly: e.target.checked })} className="h-4 w-4" />只看包邮
          </label>
          <label className="flex items-center gap-1.5 text-sm">卖家
            <select aria-label="卖家类型" className={inputCls} value={f.sellerType} onChange={(e) => setF({ sellerType: e.target.value })}>
              <option value="any">不限</option><option value="personal">个人</option><option value="merchant">商家</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-sm">排序
            <select aria-label="排序方式" className={inputCls} value={f.sort} onChange={(e) => setF({ sort: e.target.value })}>
              <option value="value">性价比</option><option value="priceAsc">价格低到高</option><option value="newest">最新发布</option>
            </select>
          </label>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm disabled:opacity-50" disabled={saveFilter.isPending}
            onClick={() => { setMsg("正在保存筛选…"); saveFilter.mutate(false); }}>保存筛选</button>
          <button className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
            disabled={saveFilter.isPending || searchRunning}
            onClick={() => { setMsg("正在保存筛选并启动闲鱼检索…"); saveFilter.mutate(true); }}>
            {saveFilter.isPending ? "正在保存并提交检索…" : searchRunning ? "正在经 Mac Chrome 检索闲鱼…" : searchPending ? "已提交检索 · 等待自动执行（可再次点击更新筛选）" : "保存并立即检索闲鱼"}
          </button>
          {msg && <span role="status" className="text-sm text-[var(--dim)]">{msg}</span>}
        </div>
        {/* Status: last successful batch first; a newer pending/failed
            attempt is only a secondary note and never covers the batch. */}
        {listings.length > 0 ? (
          <div role="status" className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm leading-relaxed text-[var(--dim)]">
            <p>
              最近一次成功检索{data.lastSearchAt ? ` · ${fmtTime(data.lastSearchAt)}` : ""}，共 {listings.length} 条
              {data.lastSearchNote ? `：${data.lastSearchNote}` : "（经 Mac Chrome 登录状态获取）。"}
            </p>
            {attemptAfterSuccess && searchPending && (
              <p className="mt-1">已提交检索{search.startedAt ? `（${fmtTime(search.startedAt)}）` : ""}，自动执行器约 1 分钟内开始经 Mac Chrome 检索，完成后本页自动刷新；新结果到达前保留当前批次。</p>
            )}
            {attemptAfterSuccess && searchRunning && (
              <p className="mt-1">检索进行中{search.startedAt ? ` · 开始于 ${fmtTime(search.startedAt)}` : ""}：正经你 Mac 的 Chrome 搜索闲鱼，完成后本页自动刷新；新结果到达前保留当前批次。{search.note}</p>
            )}
            {attemptAfterSuccess && search.status === "failed" && (
              <p className="mt-1 text-[var(--amber)]">最近一次检索未获取到新商品{search.finishedAt ? `（${fmtTime(search.finishedAt)}）` : ""}：{search.note || "原因未知。"} 当前批次保留不变。</p>
            )}
          </div>
        ) : search.status !== "idle" && (
          <p role="status" className={`mt-3 rounded-lg border px-3 py-2 text-sm leading-relaxed ${
            search.status === "failed"
              ? "border-[var(--red)] text-[var(--red)]"
              : "border-[var(--border)] bg-[var(--bg)] text-[var(--dim)]"}`}>
            {searchPending && <>已提交检索{search.startedAt ? ` · ${fmtTime(search.startedAt)}` : ""}，自动执行器约 1 分钟内开始经你 Mac 的 Chrome 检索闲鱼，完成后自动写回本页。{search.note}</>}
            {searchRunning && <>检索进行中{search.startedAt ? ` · 开始于 ${fmtTime(search.startedAt)}` : ""}：正经你 Mac 的 Chrome 搜索闲鱼，完成后本页会自动刷新出结果。{search.note}</>}
            {search.status === "done" && <>上次检索已完成{search.finishedAt ? ` · ${fmtTime(search.finishedAt)}` : ""}：{search.note || "未获取到商品。"}</>}
            {search.status === "failed" && <>检索未获取到商品{search.finishedAt ? ` · ${fmtTime(search.finishedAt)}` : ""}：{search.note || "原因未知，请确认 Mac 与 Chrome 开着、闲鱼已登录后，再点「保存并立即检索闲鱼」重试。"}</>}
          </p>
        )}
      </div>

      {/* Listings */}
      {!data.filterActive && listings.length === 0 && (
        <EmptyState text="先在上方选择你想看的数码产品类别（可多选），或填写具体型号关键词，再点「保存并立即检索闲鱼」，自动执行器就会经你 Mac 的 Chrome 检索并把商品写到这里。未设置筛选时不会乱抓全品类。" />
      )}
      {data.filterActive && listings.length === 0 && (
        <EmptyState text={searchPending
          ? "已提交检索，自动执行器约 1 分钟内开始经你 Mac 的 Chrome 登录状态检索（需 Mac 与 Chrome 开着），结果会自动显示在这里。"
          : searchRunning
            ? "正在经你 Mac 的 Chrome 检索闲鱼在售商品，完成后会自动显示在这里（通常需要几分钟）。"
            : search.status === "failed"
              ? `上次检索未获取到商品：${search.note} 你也可以把看到的商品链接粘贴到下方做风险分析。`
              : "筛选已保存，点「保存并立即检索闲鱼」就会自动经你 Mac 的 Chrome 检索并写回本页；每日 08:10 也会按此筛选自动检索（需 Mac 与 Chrome 开着）。"} />
      )}
      {listings.length > 0 && (
        <>
          <p className="mb-2 text-xs text-[var(--dim)]">以下为最近一次成功检索的商品{data.lastSearchAt ? `（${fmtTime(data.lastSearchAt)} 经 Mac Chrome 获取）` : ""}，按{f.sort === "priceAsc" ? "价格低到高" : f.sort === "newest" ? "最新发布" : "性价比"}排列。</p>
          <div className="space-y-3">
            {listings.slice(0, 3).map((l, i) => <XianyuCard key={l.id} l={l} rank={i + 1} highlight marks={marks} onChanged={onChanged} />)}
          </div>
          {listings.length > 3 && (
            <>
              <button className="mt-3 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] py-2.5 text-sm text-[var(--dim)]"
                aria-expanded={showRest} onClick={() => setShowRest(!showRest)}>
                {showRest ? "收起第 4–10 条" : `展开第 4–${listings.length} 条（紧凑列表）`}
              </button>
              {showRest && (
                <div className="mt-2 divide-y divide-[var(--border)] rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
                  {listings.slice(3).map((l, i) => <XianyuCard key={l.id} l={l} rank={i + 4} compact marks={marks} onChanged={onChanged} />)}
                </div>
              )}
            </>
          )}
        </>
      )}

      {/* Link analysis */}
      <div className="mt-6 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
        <h3 className="font-serif-cn text-lg font-bold">粘贴闲鱼链接分析风险</h3>
        <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
          粘贴商品链接或闲鱼分享文案（带标题/价格/描述效果更好；仅链接时闲鱼页面需登录，可能解析不到商品信息，会明确标「未获取」）。可选填你了解的市场参考价，用于判断是否明显低于市场价。
        </p>
        <textarea {...FIELDS.analyzeXianyuLink.text} aria-label="闲鱼商品链接或分享文案" rows={3} value={analyzeText} onChange={(e) => setAnalyzeText(e.target.value)}
          className="mt-2 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
          placeholder="粘贴闲鱼链接或分享文案…" />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-sm">市场参考价（元，可选）
            <input {...FIELDS.analyzeXianyuLink.marketRefPrice} aria-label="市场参考价" type="number" className={`${inputCls} w-32`} value={analyzeRef}
              onChange={(e) => setAnalyzeRef(e.target.value)} placeholder="如 6500" />
          </label>
          <button className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
            disabled={analyze.isPending || analyzeText.trim().length < 4} onClick={() => analyze.mutate()}>
            {analyze.isPending ? "分析中…" : "分析风险"}
          </button>
          {analyzeMsg && <span role="status" className="text-sm text-[var(--dim)]">{analyzeMsg}</span>}
        </div>
      </div>

      {data.analyses.length > 0 && (
        <div className="mt-4 space-y-3">
          {data.analyses.map((a) => (
            <article key={a.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="font-semibold">{a.title || "闲鱼商品风险报告"}</h4>
                <RiskBadge level={a.riskLevel} />
                <span className={`text-sm font-semibold ${a.conclusion === "不建议" ? "text-[var(--red)]" : a.conclusion === "谨慎" ? "text-[var(--amber)]" : "text-[var(--accent)]"}`}>
                  结论：{a.conclusion}
                </span>
                <span className="text-xs text-[var(--dim)]">{fmtTime(a.createdAt)}</span>
                <button className="ml-auto text-xs text-[var(--dim)] underline" onClick={() => delAnalysis.mutate(a.id)}>删除报告</button>
              </div>
              <dl className="mt-2 grid gap-x-4 gap-y-0.5 text-sm sm:grid-cols-2">
                {a.report.parsed.map((row) => (
                  <div key={row.label} className="flex gap-2"><dt className="shrink-0 text-[var(--dim)]">{row.label}</dt><dd className="min-w-0">{row.value}</dd></div>
                ))}
              </dl>
              {a.report.discountPct !== null && (
                <p className="mt-1.5 text-sm">价差：{a.report.discountPct >= 0 ? `低于参考价 ${a.report.discountPct}%` : `高于参考价 ${-a.report.discountPct}%`}</p>
              )}
              <h5 className="mt-3 text-sm font-semibold">风险证据</h5>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm leading-relaxed">
                {a.report.evidence.map((e, i) => <li key={i}>{e}</li>)}
              </ul>
              <h5 className="mt-3 text-sm font-semibold">下单前核对清单</h5>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm leading-relaxed text-[var(--dim)]">
                {a.report.checklist.map((c, i) => <li key={i}>{c}</li>)}
              </ul>
              <p className="mt-2 break-all text-xs text-[var(--dim)]">原文：{a.inputText}</p>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

type XyListing = ApiResponse<typeof api, "getXianyu">["listings"][number];
function XianyuCard({ l, rank, highlight, compact, marks, onChanged }: {
  l: XyListing; rank: number; highlight?: boolean; compact?: boolean;
  marks: Map<string, Dash["marks"][number]>; onChanged: () => void;
}) {
  const mark = marks.get(l.url);
  const [showIgnored, setShowIgnored] = useState(false);
  const markMut = useMutation({
    mutationFn: (args: { state?: "none" | "read" | "ignored"; fav?: boolean }) =>
      api.markItem({ itemKey: l.url, title: l.title, url: l.url, state: args.state ?? null, fav: args.fav ?? null }),
    onSuccess: onChanged,
  });
  if (mark?.state === "ignored" && !showIgnored) {
    return (
      <div className={`${compact ? "px-3.5 py-2" : "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2"} flex items-center gap-2 text-sm text-[var(--dim)]`}>
        <span className="truncate line-through">{l.title}</span>
        <button className="ml-auto shrink-0 underline" onClick={() => setShowIgnored(true)}>已忽略 · 查看</button>
        <button className="shrink-0 underline" onClick={() => markMut.mutate({ state: "none" })}>恢复</button>
      </div>
    );
  }
  return (
    <article className={`${compact ? "px-3.5 py-3" : "rounded-[var(--radius)] border bg-[var(--surface)] p-4"} ${highlight ? "border-[var(--amber)]" : "border-[var(--border)]"} ${mark?.state === "read" ? "opacity-60" : ""}`}>
      <div className="flex items-start gap-2.5">
        <span className={`font-serif-cn text-xl font-bold leading-none ${highlight ? "text-[var(--amber)]" : "text-[var(--dim)]"}`}>{rank}</span>
        <div className="min-w-0 flex-1">
          <h4 className="text-[15px] font-semibold leading-snug">
            <a href={l.url} target="_blank" rel="noreferrer" className="hover:underline">{l.title}</a>
          </h4>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            {l.price !== null && <span className="text-base font-bold text-[var(--amber)]">¥{l.price}</span>}
            {l.marketRefPrice !== null && (
              <span className="text-xs text-[var(--dim)]">
                市场参考价 ¥{l.marketRefPrice}
                {l.discountPct !== null && (l.discountPct >= 0 ? ` · 低 ${l.discountPct}%` : ` · 高 ${-l.discountPct}%`)}
              </span>
            )}
            <RiskBadge level={l.riskLevel} />
          </p>
          <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-[var(--dim)]">
            {l.category && <span>{l.category}</span>}
            {l.condition && <span>成色：{l.condition}</span>}
            {l.location && <span>{l.location}</span>}
            {l.sellerType && <span>{l.sellerType}卖家</span>}
            {l.freeShipping === true && <span>包邮</span>}
            {l.publishedAt && <span>{fmtDate(l.publishedAt)}发布</span>}
          </p>
          {l.marketRefSource && <p className="mt-0.5 text-xs text-[var(--dim)]">参考价来源：{l.marketRefSource}</p>}
          {l.whyGood && <p className="mt-1.5 text-sm leading-relaxed">{l.whyGood}</p>}
          {l.riskNotes.length > 0 && (
            <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-sm leading-relaxed text-[var(--amber)]">
              {l.riskNotes.map((n, i) => <li key={i}>{n}</li>)}
            </ul>
          )}
          <div className="mt-2 flex flex-wrap gap-2 text-xs">
            <a href={l.url} target="_blank" rel="noreferrer" className="rounded-full border border-[var(--border)] px-2.5 py-1 text-[var(--accent)]">闲鱼原链接</a>
            <button aria-pressed={mark?.state === "read"} className="rounded-full border border-[var(--border)] px-2.5 py-1"
              onClick={() => markMut.mutate({ state: mark?.state === "read" ? "none" : "read" })}>{mark?.state === "read" ? "已读 ✓" : "已读"}</button>
            <button className="rounded-full border border-[var(--border)] px-2.5 py-1" onClick={() => markMut.mutate({ state: "ignored" })}>忽略</button>
            <button aria-pressed={!!mark?.fav} className={`rounded-full border px-2.5 py-1 ${mark?.fav ? "border-[var(--amber)] text-[var(--amber)]" : "border-[var(--border)]"}`}
              onClick={() => markMut.mutate({ fav: !mark?.fav })}>{mark?.fav ? "已收藏 ★" : "收藏稍后看"}</button>
          </div>
        </div>
      </div>
    </article>
  );
}
