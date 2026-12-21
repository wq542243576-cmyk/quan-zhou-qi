import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {Settings,ImportBatch} from "./Settings";
import { HomeModule, WeatherBar, type MustWatchCard } from "./WeatherWidget";
import { AiPlansModule } from "./AiPlansModule";
import { SocialHotModule } from "./SocialHotModule";
import { VideosModule } from "./VideosModule";
import { TodoModule } from "./TodoModule";
import { api, type ApiResponse } from "./api";
import { safeHref } from "./safeHref";



type Dash = ApiResponse<typeof api, "getDashboard">;
type Item = Dash["items"][number];
type Benefit = Dash["benefits"][number];
type Period = "daily" | "weekly" | "monthly";

const PERIODS: { key: Period; label: string; hint: string }[] = [
  { key: "daily", label: "每日", hint: "当天 · 24 小时" },
  { key: "weekly", label: "每周", hint: "近 7 天" },
  { key: "monthly", label: "每月", hint: "近 30 天" },
];

const MODULES = [
  { key: "home", label: "首页", sub: "时间 · 天气 · 今日待办" },
  { key: "todos", label: "待办清单", sub: "任务 · 子步骤 · 专注钟" },
  { key: "benefits", label: "赛博鸡蛋", sub: "API 福利" },
  { key: "ai_plans", label: "AI 订阅", sub: "会员定价 · 官方优惠" },
  { key: "deals", label: "好价捡漏", sub: "刚需好价 · 闲鱼好价" },
  { key: "hotspot", label: "实时热点", sub: "资讯 · 社媒 · 热门视频" },
  { key: "github", label: "GitHub", sub: "日/周/月榜 · 作用与优缺点" },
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
  const [module, setModule] = useState<ModuleKey>("home");
  const [dealsSubTab, setDealsSubTab] = useState<"deals" | "xianyu">("deals");
  const [hotspotSubTab, setHotspotSubTab] = useState<"news" | "social" | "videos">("news");
  const [notice, setNotice] = useState("");
  const [showSettings,setShowSettings]=useState(false);
  const [theme,setTheme]=useState(()=>localStorage.getItem("theme")||"system");
  useEffect(()=>{
    document.documentElement.dataset.theme=theme;
    localStorage.setItem("theme",theme);
  },[theme]);
  const xy=useQuery({queryKey:["xianyu"],queryFn:()=>api.getXianyu({}),refetchInterval:30000});
  const hotVideos=useQuery({queryKey:["hot-videos"],queryFn:()=>api.getHotVideos({}),staleTime:60000});
  const aiPlans = useQuery({ queryKey: ["ai-plans"], queryFn: () => api.getAiPlans({}), staleTime: 60000 });
  const todos=useQuery({queryKey:["todos"],queryFn:()=>api.getTodos({})});
  const state=useQuery({
    queryKey:["progress",period],queryFn:()=>api.getRefreshStatus({period}),
    refetchInterval:q=>q.state.data?.status==="running"?1200:30000
  });
  const running=state.data?.status==="running";
  const lastDoneAt=useRef<Record<string,string|null>>({});
  useEffect(()=>{
    const doneAt=state.data?.status==="done"?state.data.updatedAt:null;
    if(doneAt&&lastDoneAt.current[period]!==doneAt){
      lastDoneAt.current[period]=doneAt;
      void queryClient.invalidateQueries({queryKey:["dash",period]});
    }
  },[state.data?.status,state.data?.updatedAt,period,queryClient]);
  const dash = useQuery({
    queryKey: ["dash", period, editionKey],
    queryFn: () => api.getDashboard({ period, editionKey }),
  });
  const weather = useQuery({
    queryKey: ["weather", dash.data?.city],
    queryFn: () => api.getWeather({}),
    enabled: dash.data !== undefined,
  });
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["dash"] });
    void queryClient.invalidateQueries({ queryKey: ["weather"] });
  };
  const refresh = useMutation({
    mutationFn: () => api.refreshPeriod({ period }),
    onSuccess:()=>{setNotice("");setEditionKey(null);void queryClient.invalidateQueries({queryKey:["progress"]})},
    onError: () => setNotice("刷新启动失败，请稍后重试。"),
  });

  const data = dash.data;
  const marks = useMemo(() => new Map((data?.marks ?? []).map((m) => [m.itemKey, m])), [data]);

  const mustWatch = useMemo<MustWatchCard[]>(() => {
    const cards: MustWatchCard[] = [];
    const today = todos.data?.today ?? data?.today ?? "";
    const priority = { high: "高", medium: "中", low: "低" };
    const order = { high: 0, medium: 1, low: 2 };
    const t = todos.data?.items
      .filter(t => !t.done && t.dueDate && t.dueDate <= today)
      .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!) ||
        order[a.priority] - order[b.priority])[0];
    if (t) cards.push({
      id: "todo-" + t.id, tag: "待办", title: t.title, targetTab: "todos",
      summary: [
        t.dueDate === today ? "今日截止" : `已逾期（${t.dueDate} 截止）`,
        t.category, priority[t.priority] + "优先级", t.note,
      ].filter(Boolean).join(" · "),
    });

    const b = data?.benefits
      .filter(b => !b.archived && isHighValueBenefit(b) && b.userMark !== "claimed" &&
        b.userMark !== "ignored" && (b.status === "available" || b.status === "expiring") &&
        (b.deadlineAt ? hoursLeft24(b) !== null : /今日|今天|今晚|24\s*(小时|h)内/i.test(b.deadlineText ?? "")))
      .sort((a, b) => (a.deadlineAt ?? "z").localeCompare(b.deadlineAt ?? "z") || b.priority - a.priority)[0];
    if (b) cards.push({
      id: "benefit-" + b.id, tag: "限时福利", title: b.name, url: b.sourceUrl, targetTab: "benefits",
      summary: [b.amount || "额度未注明", b.requirement || "门槛未注明", b.deadlineAt ? fmtTime(b.deadlineAt) + " 截止" : b.deadlineText]
        .filter(Boolean).join(" · "),
    });

    for (const tab of ["hotspot", "github"] as const) {
      if (cards.length === 3) break;
      const first = data?.items.find(i => i.kind === "top" && i.module === tab);
      if (!first?.summary.trim()) continue;
      cards.push({
        id: tab + "-" + first.id, tag: tab === "hotspot" ? "实时热点" : "GitHub 热门",
        title: first.title, summary: first.summary, url: first.sources[0]?.url, targetTab: tab,
      });
    }
    return cards;
  }, [data, todos.data]);

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      {showSettings&&<Settings close={()=>setShowSettings(false)} saved={invalidate}/>}
      <header className="toolbar"><div>
        <h1 className="font-serif-cn font-bold text-lg lg:text-xl">全周期掌控台</h1>
        {module !== "ai_plans" && <>
          <div className="periods" aria-label="时间维度">
            {PERIODS.map(p=><button key={p.key} title={p.hint} aria-pressed={period===p.key}
              onClick={()=>{setPeriod(p.key);setEditionKey(null);setNotice("")}}>{p.label}</button>)}
          </div>
          <button className="primary ml-auto" disabled={running||refresh.isPending} onClick={()=>refresh.mutate()}>{running?"采集中…":"立即刷新"}</button>
        </>}
        <select className={module === "ai_plans" ? "ml-auto" : undefined} aria-label="外观" value={theme} onChange={e=>setTheme(e.target.value)}>
          <option value="system">跟随系统</option><option value="light">亮色</option><option value="dark">暗色</option>
        </select>
        <button aria-label="设置" className="text-xl" onClick={()=>setShowSettings(true)}>⚙</button>
      </div></header>
      <main className="layout">
        <nav aria-label="栏目">
          {MODULES.map(m=>{
            const dealsTopCount = data?.items.filter(i=>i.module==="deals"&&i.kind==="top").length ?? 0;
            const hotspotNewsCount = data?.items.filter(i=>(i.module==="hotspot"||i.module==="ai")&&i.kind==="top").length ?? 0;
            const videoCount = (hotVideos.data?.bilibili.length??0)+(hotVideos.data?.douyin.length??0);
            const count=m.key==="home"?null:m.key==="todos"?todos.data?.items.filter(t=>!t.done).length:m.key==="benefits"?data?.benefits.length:
            m.key==="ai_plans"?aiPlans.data?.platforms.length ?? null:
            m.key==="deals"?dealsTopCount+(xy.data?.listings.length??0):
            m.key==="hotspot"?hotspotNewsCount+videoCount:
            m.key==="favs"?(data?.marks.filter(x=>x.fav).length??0)+(data?.benefits.filter(x=>x.fav).length??0):
            data?.items.filter(i=>i.module===m.key&&i.kind==="top").length;
            return <button key={m.key} aria-pressed={module===m.key} onClick={()=>setModule(m.key)}>
              <span>{m.label}<small className="hidden lg:block">{m.sub}</small></span>{count!==null&&<b>{count??0}</b>}
            </button>
          })}
        </nav>
        <div className="min-w-0">
        {module === "ai_plans" && <AiPlansModule query={aiPlans} />}
        {module !== "ai_plans" && dash.isPending && <p className="py-16 text-center text-[var(--dim)]">加载中…</p>}
        {module !== "ai_plans" && dash.error && <p className="py-16 text-center text-[var(--red)]">加载失败，请刷新页面或稍后再打开。</p>}

        {module !== "ai_plans" && data && (
          <>
            {module !== "home" && (
              <WeatherBar
                city={data.city}
                weather={weather.data}
                weatherPending={weather.isPending}
                onSaved={invalidate}
              />
            )}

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
              <span role="status" className="text-sm text-[var(--dim)]">{notice||state.error?.message||state.data?.message}</span>
            </div>
            <section className="mt-5">
              {module === "home" && (
                <HomeModule
                  data={data}
                  weather={weather.data}
                  weatherPending={weather.isPending}
                  mustWatch={mustWatch}
                  todos={todos.data}
                  onSaved={invalidate}
                  onNavigate={(tab) => {
                    if (tab === "hotspot") setHotspotSubTab("news");
                    setModule(tab);
                  }}
                />
              )}
              {module === "todos" && <TodoModule />}
              {module === "benefits" && <BenefitsModule benefits={data.benefits} summary={data.edition?.benefitSummary ?? ""} onChanged={invalidate} />}

              {module === "deals" && (
                <div>
                  <div className="mb-4 flex flex-wrap gap-2 border-b border-[var(--border)] pb-3" role="tablist" aria-label="好价捡漏分栏">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={dealsSubTab === "deals"}
                      className={`rounded-lg border px-4 py-2 text-sm font-medium transition ${
                        dealsSubTab === "deals"
                          ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                          : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"
                      }`}
                      onClick={() => setDealsSubTab("deals")}
                    >
                      🏷️ 刚需好价 ({data.items.filter((i) => i.module === "deals" && i.kind === "top").length})
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={dealsSubTab === "xianyu"}
                      className={`rounded-lg border px-4 py-2 text-sm font-medium transition ${
                        dealsSubTab === "xianyu"
                          ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                          : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"
                      }`}
                      onClick={() => setDealsSubTab("xianyu")}
                    >
                      🐟 闲鱼好价 ({xy.data?.listings.length ?? 0})
                    </button>
                  </div>

                  {dealsSubTab === "deals" ? (
                    <IntelModule
                      key="deals"
                      moduleKey="deals"
                      items={data.items.filter((i) => i.module === "deals")}
                      trend=""
                      hasEdition={!!data.edition}
                      period={period}
                      onPeriodChange={(p) => { setPeriod(p); setEditionKey(null); setNotice(""); }}
                      onRefresh={() => refresh.mutate()}
                      refreshing={running || refresh.isPending}
                      rangeLabel={data.edition ? (data.edition.rangeStart === data.edition.rangeEnd ? data.edition.rangeStart : `${data.edition.rangeStart} ~ ${data.edition.rangeEnd}`) : ""}
                      marks={marks}
                      onChanged={invalidate}
                    />
                  ) : (
                    <XianyuModule marks={marks} onChanged={invalidate} />
                  )}
                </div>
              )}

              {module === "hotspot" && (
                <div>
                  <div className="mb-4 flex flex-wrap gap-2 border-b border-[var(--border)] pb-3" role="tablist" aria-label="实时热点分栏">
                    {([
                      ["news", `🔥 实时资讯 (${data.items.filter(i => (i.module === "hotspot" || i.module === "ai") && i.kind === "top").length})`],
                      ["social", "🌐 社媒热榜 (X / INS / 微博)"],
                      ["videos", `🎬 热门视频 (${(hotVideos.data?.bilibili.length ?? 0) + (hotVideos.data?.douyin.length ?? 0)})`],
                    ] as const).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={hotspotSubTab === key}
                        className={`rounded-lg border px-4 py-2 text-sm font-medium transition ${
                          hotspotSubTab === key
                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                            : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"
                        }`}
                        onClick={() => setHotspotSubTab(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {hotspotSubTab === "news" ? (
                    <IntelModule
                      key="hotspot"
                      moduleKey="hotspot"
                      items={data.items.filter((i) => i.module === "hotspot" || i.module === "ai")}
                      trend={data.edition?.newsTrend ?? ""}
                      hasEdition={!!data.edition}
                      period={period}
                      onPeriodChange={(p) => { setPeriod(p); setEditionKey(null); setNotice(""); }}
                      onRefresh={() => refresh.mutate()}
                      refreshing={running || refresh.isPending}
                      rangeLabel={data.edition ? (data.edition.rangeStart === data.edition.rangeEnd ? data.edition.rangeStart : `${data.edition.rangeStart} ~ ${data.edition.rangeEnd}`) : ""}
                      marks={marks}
                      onChanged={invalidate}
                    />
                  ) : hotspotSubTab === "social" ? (
                    <SocialHotModule />
                  ) : (
                    <VideosModule />
                  )}
                </div>
              )}

              {module === "github" && (
                <IntelModule
                  key="github"
                  moduleKey="github"
                  items={data.items.filter((i) => i.module === "github")}
                  trend={data.edition?.githubTrend ?? ""}
                  hasEdition={!!data.edition}
                  period={period}
                  onPeriodChange={(p) => { setPeriod(p); setEditionKey(null); setNotice(""); }}
                  onRefresh={() => refresh.mutate()}
                  refreshing={running || refresh.isPending}
                  rangeLabel={data.edition ? (data.edition.rangeStart === data.edition.rangeEnd ? data.edition.rangeStart : `${data.edition.rangeStart} ~ ${data.edition.rangeEnd}`) : ""}
                  marks={marks}
                  onChanged={invalidate}
                />
              )}

              {module === "favs" && <FavsModule data={data} onChanged={invalidate} />}
            </section>
          </>
        )}
        </div>
      </main>
    </div>
  );
}

/* ---------- Intel modules (Top 10 / GitHub Multi-Period + Dropdown Filters) ---------- */

function IntelModule({
  moduleKey,
  items,
  trend,
  hasEdition,
  period,
  onPeriodChange,
  onRefresh,
  refreshing,
  rangeLabel,
  marks,
  onChanged,
}: {
  moduleKey: string;
  items: Item[];
  trend: string;
  hasEdition: boolean;
  period: Period;
  onPeriodChange: (p: Period) => void;
  onRefresh: () => void;
  refreshing: boolean;
  rangeLabel: string;
  marks: Map<string, Dash["marks"][number]>;
  onChanged: () => void;
}) {
  const [showRest, setShowRest] = useState(false);
  const [category, setCategory] = useState("全部");
  const [ghLang, setGhLang] = useState("全部");
  const [ghDomain, setGhDomain] = useState("全部");
  const [ghSort, setGhSort] = useState<"rank" | "starsTotal" | "starsGain">("rank");

  useEffect(() => {
    setCategory("全部");
    setGhLang("全部");
    setGhDomain("全部");
    setGhSort("rank");
    setShowRest(false);
  }, [period, rangeLabel]);

  const meta = MODULES.find((m) => m.key === moduleKey);
  const topRaw = useMemo(() => items.filter((i) => i.kind === "top"), [items]);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const i of topRaw) {
      const cat = typeof i.meta.category === "string" && i.meta.category ? i.meta.category : (i.module === "ai" ? "科技与AI" : "");
      if (cat) counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    const order = [
      "数码/硬件低价", "国补/消费补贴", "云服务促销", "淘宝数码券", "京东数码券",
      "科技与AI", "游戏", "国内", "国际", "财经", "社会民生", "文体资讯",
    ];
    const sorted = [...counts.entries()].sort((a, b) => {
      const ia = order.indexOf(a[0]);
      const ib = order.indexOf(b[0]);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      return b[1] - a[1];
    });
    return [{ name: "全部", count: topRaw.length }, ...sorted.map(([name, count]) => ({ name, count }))];
  }, [topRaw]);

  const ghLanguages = useMemo(() => {
    if (moduleKey !== "github") return [] as string[];
    const set = new Set<string>();
    for (const i of topRaw) {
      if (typeof i.meta.language === "string" && i.meta.language) set.add(i.meta.language);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [moduleKey, topRaw]);

  const ghDomains = useMemo(() => {
    if (moduleKey !== "github") return [] as string[];
    const set = new Set<string>();
    for (const i of topRaw) {
      const d = (typeof i.meta.domain === "string" && i.meta.domain) || (typeof i.meta.category === "string" && i.meta.category) || "";
      if (d) set.add(d);
    }
    return [...set];
  }, [moduleKey, topRaw]);

  const top = useMemo(() => {
    let list = topRaw;
    if (moduleKey === "github") {
      if (ghLang !== "全部") {
        list = list.filter((i) => String(i.meta.language || "") === ghLang);
      }
      if (ghDomain !== "全部") {
        list = list.filter((i) => String(i.meta.domain || i.meta.category || "") === ghDomain);
      }
      return [...list].sort((a, b) => {
        if (ghSort === "starsTotal") return (Number(b.meta.starsTotal) || 0) - (Number(a.meta.starsTotal) || 0);
        if (ghSort === "starsGain") return (Number(b.meta.starsGain) || 0) - (Number(a.meta.starsGain) || 0);
        return a.rank - b.rank;
      });
    }
    if (category !== "全部") {
      list = list.filter((i) => {
        const cat = typeof i.meta.category === "string" && i.meta.category ? i.meta.category : (i.module === "ai" ? "科技与AI" : "");
        return cat === category;
      });
    }
    return [...list].sort((a, b) => a.rank - b.rank);
  }, [topRaw, moduleKey, category, ghLang, ghDomain, ghSort]);

  const visibleLimit = moduleKey === "github" ? top.length : 3;

  const titleLabel =
    moduleKey === "deals"
      ? "刚需好价"
      : moduleKey === "hotspot"
        ? "实时资讯"
        : meta?.label ?? "";
  const subLabel =
    moduleKey === "deals"
      ? "淘宝 · 京东券 · 国补 · 数码低价"
      : moduleKey === "hotspot"
        ? "科技AI · 游戏 · 国内 · 国际 · 财经 · 民生 · 文体"
        : meta?.sub ?? "";

  return (
    <div>
      <ModuleTitle title={titleLabel} sub={subLabel} count={top.length} />

      {/* GitHub dedicated period switcher (每日 / 每周 / 每月) + Dropdown filters */}
      {moduleKey === "github" && (
        <div className="mb-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="GitHub 榜单周期">
              <span className="mr-1 text-xs font-medium text-[var(--dim)]">榜单周期：</span>
              {PERIODS.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  aria-pressed={period === p.key}
                  className={`rounded-full border px-3 py-1 text-xs font-medium ${
                    period === p.key
                      ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                      : "border-[var(--border)] bg-[var(--bg)] text-[var(--dim)]"
                  }`}
                  onClick={() => onPeriodChange(p.key)}
                >
                  {p.label}（{p.hint}）
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 text-xs text-[var(--dim)]">
              {rangeLabel && <span>周期窗口：{rangeLabel}</span>}
              <button
                type="button"
                disabled={refreshing}
                className="rounded-lg border border-[var(--accent)] px-2.5 py-1 font-medium text-[var(--accent)] disabled:opacity-50"
                onClick={onRefresh}
              >
                {refreshing ? "采集中…" : `刷新${PERIODS.find((p) => p.key === period)?.label ?? ""}榜单`}
              </button>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2.5 text-xs">
            <label className="flex items-center gap-1.5 text-[var(--dim)]">
              <span>语言</span>
              <select
                aria-label="按编程语言筛选"
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-xs text-[var(--text)]"
                value={ghLang}
                onChange={(e) => setGhLang(e.target.value)}
              >
                <option value="全部">全部语言 ({topRaw.length})</option>
                {ghLanguages.map((l) => (
                  <option key={l} value={l}>{l}</option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1.5 text-[var(--dim)]">
              <span>方向</span>
              <select
                aria-label="按项目方向筛选"
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-xs text-[var(--text)]"
                value={ghDomain}
                onChange={(e) => setGhDomain(e.target.value)}
              >
                <option value="全部">全部方向</option>
                {ghDomains.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1.5 text-[var(--dim)]">
              <span>排序</span>
              <select
                aria-label="GitHub 排序方式"
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-xs text-[var(--text)]"
                value={ghSort}
                onChange={(e) => setGhSort(e.target.value as "rank" | "starsTotal" | "starsGain")}
              >
                <option value="rank">按榜单原序</option>
                <option value="starsTotal">按总 Star 从高到低</option>
                <option value="starsGain">按本周期新增 Star</option>
              </select>
            </label>

            {(ghLang !== "全部" || ghDomain !== "全部" || ghSort !== "rank") && (
              <button
                type="button"
                className="text-xs text-[var(--accent)] underline"
                onClick={() => {
                  setGhLang("全部");
                  setGhDomain("全部");
                  setGhSort("rank");
                }}
              >
                重置筛选
              </button>
            )}
          </div>
        </div>
      )}

      {!hasEdition && (
        <EmptyState
          text={`当前「${PERIODS.find((p) => p.key === period)?.label ?? ""}」周期还没有数据。点击上方「刷新」立即抓取本周期真实情报。`}
        />
      )}

      {hasEdition && (
        <>
          {trend && (
            <p className="mb-4 rounded-[var(--radius)] bg-[var(--surface-alt)] p-3.5 text-sm leading-relaxed">
              <span className="font-semibold text-[var(--accent)]">
                {moduleKey === "github" ? "GitHub 趋势小结：" : "实时热点总分析："}
              </span>
              {trend}
            </p>
          )}
          {moduleKey !== "github" && categories.length > 2 && (
            <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="按分类筛选">
              {categories.map((c) => (
                <button
                  key={c.name}
                  aria-pressed={category === c.name}
                  className={`rounded-full border px-3 py-1 text-xs ${
                    category === c.name
                      ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
                  }`}
                  onClick={() => {
                    setCategory(c.name);
                    setShowRest(false);
                  }}
                >
                  {c.name} ({c.count})
                </button>
              ))}
            </div>
          )}
          {top.length === 0 && <EmptyState text="当前筛选条件下暂无符合条目（不凑数）。" />}
          <div className="space-y-3">
            {top.slice(0, visibleLimit).map((i, idx) => (
              <ItemCard
                key={i.id}
                item={i}
                displayRank={moduleKey === "github" ? i.rank : idx + 1}
                highlight={idx < 3}
                marks={marks}
                onChanged={onChanged}
              />
            ))}
          </div>
          {top.length > visibleLimit && (
            <>
              <button
                className="mt-3 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] py-2.5 text-sm text-[var(--dim)]"
                aria-expanded={showRest}
                onClick={() => setShowRest(!showRest)}
              >
                {showRest
                  ? `收起第 ${visibleLimit + 1}–${top.length} 名`
                  : `展开第 ${visibleLimit + 1}–${top.length} 名（共 ${top.length} 条）`}
              </button>
              {showRest && (
                <div className="mt-2 divide-y divide-[var(--border)] rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
                  {top.slice(visibleLimit).map((i, idx) => (
                    <ItemCard
                      key={i.id}
                      item={i}
                      displayRank={visibleLimit + idx + 1}
                      compact
                      marks={marks}
                      onChanged={onChanged}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

function ItemCard({ item, displayRank, highlight, compact, pick, marks, onChanged }: {
  item: Item; displayRank?: number; highlight?: boolean; compact?: boolean; pick?: boolean;
  marks: Map<string, Dash["marks"][number]>; onChanged: () => void;
}) {
  const key = item.sources[0]?.url || `${item.module}|${item.title}`;
  const mark = marks.get(key);
  const ignored = mark?.state === "ignored";
  const [showIgnored, setShowIgnored] = useState(false);
  const [copied, setCopied] = useState(false);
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
        {!pick && <span className={`font-serif-cn text-xl font-bold leading-none ${highlight ? "text-[var(--amber)]" : "text-[var(--dim)]"}`}>{displayRank ?? item.rank}</span>}
        <div className="min-w-0 flex-1">
          <h4 className={`${compact ? "text-[15px]" : "text-base"} font-semibold leading-snug`}>
            {item.sources[0] ? (
              <a href={safeHref(item.sources[0].url)} target="_blank" rel="noreferrer" className="hover:underline">{item.title}</a>
            ) : item.title}
            {item.isRepeat && <span className="ml-2 rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-xs font-normal text-[var(--accent)]">连续上榜</span>}
          </h4>
          <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-[var(--dim)]">
            {typeof m.language === "string" && m.language && <span>{m.language}</span>}
            {typeof m.starsGain === "number" && <span className="font-medium text-[var(--amber)]">+{stars(m.starsGain)} Star</span>}
            {typeof m.starsTotal === "number" && <span>总 {stars(m.starsTotal)} Star</span>}
            {typeof m.forks === "number" && m.forks > 0 && <span>Fork {stars(m.forks)}</span>}
            {typeof m.license === "string" && m.license && <span>协议 {m.license}</span>}
            {typeof m.category === "string" && m.category && <span>{m.category}</span>}
            {typeof m.verifyStatus === "string" && m.verifyStatus && (
              <span className={m.verifyStatus === "已确认" ? "text-[var(--accent)]" : m.verifyStatus === "待核实" ? "text-[var(--red)]" : "text-[var(--amber)]"}>{m.verifyStatus}</span>
            )}
            {typeof m.kind2 === "string" && m.kind2 && (
              <span className={m.kind2 === "真实可用变更" ? "rounded bg-[var(--accent)]/15 px-1.5 py-0.5 font-medium text-[var(--accent)]" : "rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-[var(--dim)]"}>{m.kind2}</span>
            )}
            {typeof m.price === "string" && m.price && <span className="font-medium text-[var(--amber)]">{m.price}</span>}
            {typeof m.deadline === "string" && m.deadline && <span className="text-[var(--red)]">截止：{m.deadline}</span>}
            {item.publishedAt && <span>{fmtDate(item.publishedAt)}</span>}
          </p>
          {item.summary && <p className="mt-1.5 whitespace-pre-line text-sm leading-relaxed">{item.summary}</p>}
          {item.detail && (
            <div className="mt-2 space-y-1.5 rounded-lg bg-[var(--surface-alt)] px-3 py-2.5 text-xs leading-relaxed text-[var(--dim)]">
              {item.detail.split("\n").map((line, lineIdx) => {
                const isPro = line.startsWith("【项目优点】");
                const isCon = line.startsWith("【缺点与注意】");
                const isUsage = line.startsWith("【核心用法】");
                return (
                  <p key={lineIdx} className={isPro ? "text-[var(--accent)]" : isCon ? "text-[var(--amber)]" : isUsage ? "text-[var(--text)]" : ""}>
                    {line}
                  </p>
                );
              })}
            </div>
          )}
          {item.sources.length > 0 && (
            <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs">
              {item.sources.map((s, idx) => (
                <a key={idx} href={safeHref(s.url)} target="_blank" rel="noreferrer" className="text-[var(--accent)] underline">
                  {s.name || "原文"}{item.sources.length > 1 ? ` ${idx + 1}` : ""}
                </a>
              ))}
            </p>
          )}
          <div className="mt-2 flex flex-wrap gap-2 text-xs">
            {typeof m.couponCode === "string" && m.couponCode && (
              <button
                className="rounded-full border border-[var(--amber)] px-2.5 py-1 font-medium text-[var(--amber)]"
                onClick={() => {
                  void navigator.clipboard?.writeText(String(m.couponCode));
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1800);
                }}
              >
                {copied ? "已复制口令 ✓" : "复制淘口令"}
              </button>
            )}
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

function hoursLeft24(b: Benefit): number | null {
  if (b.deadlineAt) {
    const ms = new Date(b.deadlineAt).getTime() - Date.now();
    if (ms > 0 && ms <= 24 * 3600 * 1000) return Math.max(1, Math.ceil(ms / 3600000));
    return null;
  }
  if (/今日|今天|24小时|今晚|整点|24h/i.test(`${b.deadlineText ?? ""} ${b.tags.join(" ")}`)) {
    return 12;
  }
  return null;
}

function isHighValueBenefit(b: Benefit): boolean {
  return b.eligible && (b.priority >= 8 || b.watchlist || b.tags.includes("高价值"));
}

function BenefitsModule({ benefits, summary, onChanged }: { benefits: Benefit[]; summary: string; onChanged: () => void }) {
  const [search, setSearch] = useState("");
  const [quick, setQuick] = useState<"all" | "highValue" | "expiring24h" | "noCard">("all");
  const [cat, setCat] = useState("全部");
  const [status, setStatus] = useState("全部");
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
  const activeEligible = active.filter((b) => b.eligible);
  const highValueCount = activeEligible.filter(isHighValueBenefit).length;
  const expiring24hList = activeEligible.filter((b) => hoursLeft24(b) !== null);
  const noCardCount = activeEligible.filter((b) => b.tags.includes("无需信用卡")).length;
  const recent = active.filter((b) => Date.now() - new Date(b.firstSeenAt).getTime() < 7 * 864e5).length;
  const watch = active.filter((b) => b.watchlist);

  const match = (b: Benefit) =>
    (cat === "全部" || b.category === cat) &&
    (status === "全部" || b.status === status) &&
    (quick !== "highValue" || isHighValueBenefit(b)) &&
    (quick !== "expiring24h" || hoursLeft24(b) !== null) &&
    (quick !== "noCard" || b.tags.includes("无需信用卡")) &&
    (!search || `${b.name} ${b.provider ?? ""} ${b.amount}`.toLowerCase().includes(search.toLowerCase()));
  const eligible = active
    .filter((b) => b.eligible && match(b))
    .sort((a, b) => {
      const ha = hoursLeft24(a);
      const hb = hoursLeft24(b);
      if (ha !== null && hb === null) return -1;
      if (hb !== null && ha === null) return 1;
      if (ha !== null && hb !== null && ha !== hb) return ha - hb;
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.firstSeenAt.localeCompare(a.firstSeenAt);
    });
  const ineligible = active.filter((b) => !b.eligible && match(b));

  const pillCls = (on: boolean) =>
    `rounded-full border px-3 py-1 text-xs font-medium ${on ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"}`;

  return (
    <div>
      <ModuleTitle title="赛博鸡蛋 & API 福利" sub="高价值精选 · 24h 到期提醒" count={eligible.length} />
      <p className="mb-3 rounded-[var(--radius)] bg-[var(--surface-alt)] p-3.5 text-sm leading-relaxed">
        本期汇总：可领 {activeEligible.length} 条 · 高价值 {highValueCount} 条 · 24 小时内到期 {expiring24hList.length} 条 · 近 7 天新增 {recent} 条
        {summary ? ` · ${summary}` : ""}
      </p>

      {expiring24hList.length > 0 && quick !== "expiring24h" && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border border-[var(--amber)] bg-[var(--surface)] px-4 py-3 text-sm">
          <span className="font-medium text-[var(--amber)]">
            ⏰ 有 {expiring24hList.length} 条福利将在 24 小时内到期，建议优先领取！
          </span>
          <button
            className="rounded-lg bg-[var(--accent)] px-3 py-1 text-xs font-medium text-[var(--on-accent)]"
            onClick={() => setQuick("expiring24h")}
          >
            只看 24h 到期 →
          </button>
        </div>
      )}

      {/* Quick filter pills */}
      <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="快捷筛选">
        <button aria-pressed={quick === "all"} className={pillCls(quick === "all")} onClick={() => setQuick("all")}>
          全部可领 ({activeEligible.length})
        </button>
        <button aria-pressed={quick === "highValue"} className={pillCls(quick === "highValue")} onClick={() => setQuick("highValue")}>
          🔥 高价值精选 ({highValueCount})
        </button>
        <button aria-pressed={quick === "expiring24h"} className={pillCls(quick === "expiring24h")} onClick={() => setQuick("expiring24h")}>
          ⏰ 24小时到期 ({expiring24hList.length})
        </button>
        <button aria-pressed={quick === "noCard"} className={pillCls(quick === "noCard")} onClick={() => setQuick("noCard")}>
          无需信用卡 ({noCardCount})
        </button>
      </div>

      {quick === "all" && watch.length > 0 && (
        <div className="mb-5">
          <h3 className="font-serif-cn text-lg font-bold">重点盯守</h3>
          <p className="text-xs text-[var(--dim)]">ChatGPT / Google One / Google AI·Gemini / Claude / Perplexity / Copilot 等主流官方免费层</p>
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
        <button className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm text-[var(--on-accent)]" onClick={() => setShowAdd(!showAdd)}>
          {showAdd ? "收起" : "手动添加"}
        </button>
      </div>

      {showAdd && <BenefitForm onDone={() => { setShowAdd(false); onChanged(); }} />}

      <div className="mb-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3.5">
        <label htmlFor="parse-input" className="text-sm font-medium">粘贴活动链接或介绍文字，自动解析入表</label>
        <textarea maxLength={4000} id="parse-input" value={parseText} onChange={(e) => setParseText(e.target.value)} rows={3}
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
  const h24 = hoursLeft24(b);
  const highVal = isHighValueBenefit(b);
  return (
    <article className={`rounded-[var(--radius)] border bg-[var(--surface)] p-4 ${h24 !== null ? "border-[var(--red)]" : b.status === "expiring" ? "border-[var(--amber)]" : "border-[var(--border)]"} ${b.userMark === "ignored" || b.userMark === "read" ? "opacity-60" : ""}`}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        {h24 !== null && (
          <span className="rounded bg-[var(--red)] px-1.5 py-0.5 text-xs font-medium text-white">
            ⏰ 剩 {h24}h 到期
          </span>
        )}
        {highVal && (
          <span className="rounded bg-[var(--amber)] px-1.5 py-0.5 text-xs font-medium text-white">
            🔥 高价值
          </span>
        )}
        <h4 className="text-base font-semibold">
          {b.sourceUrl ? <a href={safeHref(b.sourceUrl)} target="_blank" rel="noreferrer" className="hover:underline">{b.name}</a> : b.name}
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
          <a href={safeHref(b.sourceUrl)} target="_blank" rel="noreferrer" className="rounded-full border border-[var(--border)] px-2.5 py-1 text-[var(--accent)]">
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
      <label className="text-sm">福利名称*<input aria-label="福利名称" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={200} /></label>
      <label className="text-sm">提供方<input maxLength={100} aria-label="提供方" className={inputCls} value={provider} onChange={(e) => setProvider(e.target.value)} /></label>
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
      <label className="text-sm sm:col-span-2">来源链接<input maxLength={1000} aria-label="来源链接" className={inputCls} value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://…" /></label>
      <label className="text-sm">额度/时长<input maxLength={300} aria-label="额度或时长" className={inputCls} value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
      <label className="text-sm">领取门槛<input maxLength={500} aria-label="领取门槛" className={inputCls} value={requirement} onChange={(e) => setRequirement(e.target.value)} /></label>
      <label className="text-sm">到期截止<input maxLength={100} aria-label="到期截止" className={inputCls} value={deadlineText} onChange={(e) => setDeadlineText(e.target.value)} placeholder="如 2026-12-31" /></label>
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
              {m.url ? <a href={safeHref(m.url)} target="_blank" rel="noreferrer" className="font-medium hover:underline">{m.title || m.url}</a>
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

function xianyuCategoryCounts(items: { category: string }[] = []) {
  if (!items.length) return [];
  const counts = new Map<string, number>();
  for (const { category } of items) {
    if (category) counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return [{ name: "全部", count: items.length }, ...[...counts].map(([name, count]) => ({ name, count }))];
}

function XianyuModule({ marks, onChanged }: { marks: Map<string, Dash["marks"][number]>; onChanged: () => void }) {
  const queryClient = useQueryClient();
  const xy = useQuery({
    queryKey: ["xianyu"], queryFn: () => api.getXianyu({}),
    // While a search is pending/running (external worker writes results
    // back asynchronously), poll so new listings appear without a reload.
    refetchInterval: (query) => {
      const s = query.state.data?.searchState.status;
      return s === "running" || s === "pending" ? 2000 : false;
    },
  });
  const [draft, setDraft] = useState<null | {
    categories: string[]; keyword: string; excludeKeywords: string; location: string;
    priceMin: string; priceMax: string;
    conditions: string[]; freeShippingOnly: boolean; goodCreditOnly: boolean; escrowOnly: boolean;
    sellerType: string; sort: string;
  }>(null);
  const [kwInput, setKwInput] = useState("");
  const [filterCatTab, setFilterCatTab] = useState("全部");
  const [msg, setMsg] = useState("");
  const [analyzeText, setAnalyzeText] = useState("");
  const [analyzeRef, setAnalyzeRef] = useState("");
  const [analyzeMsg, setAnalyzeMsg] = useState("");
  const [goodCreditOnly, setGoodCreditOnly] = useState(false);
  const [xyTab, setXyTab] = useState<"value" | "filter">("value");
  const [valCat, setValCat] = useState("全部");
  const [valGoodCreditOnly, setValGoodCreditOnly] = useState(false);
  const [valMsg, setValMsg] = useState("");
  const valQuery = useQuery({
    queryKey: ["xianyu-value"],
    queryFn: () => api.getXianyuValuePicks({}),
    refetchInterval: (query) => (query.state.data?.state.status === "running" ? 2000 : 30000),
  });
  const valStatus = valQuery.data?.state.status;
  const valFinishedAt = valQuery.data?.state.finishedAt;
  useEffect(() => {
    if (valStatus === "done" || valStatus === "failed") setValMsg("");
  }, [valStatus, valFinishedAt]);
  const triggerSweep = useMutation({
    mutationFn: () => api.refreshXianyuValuePicks({}),
    onSuccess: (r) => {
      setValMsg(r.message);
      void queryClient.invalidateQueries({ queryKey: ["xianyu-value"] });
    },
    onError: (e) => setValMsg(e instanceof Error ? e.message : "启动巡检失败"),
  });
  const toggleSchedule = useMutation({
    mutationFn: (enabled: boolean) => api.setXianyuValueSchedule({ enabled }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["xianyu-value"] }),
  });
  const listingsRef = useRef<HTMLDivElement>(null);
  const prevStatus = useRef<string | undefined>(undefined);
  const searchStatus = xy.data?.searchState.status;
  const searchFinishedAt = xy.data?.searchState.finishedAt;
  useEffect(() => {
    if (searchStatus === "done" || searchStatus === "failed") setMsg("");
    if (prevStatus.current === "running" && searchStatus === "done") {
      listingsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    prevStatus.current = searchStatus;
  }, [searchStatus, searchFinishedAt]);

  const parseKwList = (raw: string) =>
    [...new Set(raw.split(/[,，、+＋/／;；|\n]+/).map((s) => s.trim()).filter(Boolean))];
  const refreshXy = () => { void queryClient.invalidateQueries({ queryKey: ["xianyu"] }); onChanged(); };
  const saveFilter = useMutation({
    mutationFn: (thenRefresh: boolean) => {
      const mergedKws = parseKwList(kwInput.trim() ? `${f.keyword}、${kwInput}` : f.keyword).slice(0, 5);
      const finalKeyword = mergedKws.join("、");
      if (kwInput.trim()) {
        setF({ keyword: finalKeyword });
        setKwInput("");
      }
      return api.saveXianyuFilter({ filter: {
        categories: f.categories,
        keyword: finalKeyword,
        excludeKeywords: f.excludeKeywords.trim(),
        location: f.location.trim(),
        priceMin: f.priceMin ? Number(f.priceMin) : null,
        priceMax: f.priceMax ? Number(f.priceMax) : null,
        conditions: f.conditions,
        freeShippingOnly: f.freeShippingOnly,
        goodCreditOnly: f.goodCreditOnly,
        escrowOnly: f.escrowOnly,
        sellerType: f.sellerType as "any" | "personal" | "merchant",
        sort: f.sort as "value" | "priceAsc" | "newest",
      } }).then(async (r) => {
        if (thenRefresh && r.filterActive) {
          setFilterCatTab("全部");
          setMsg("筛选已保存，正在后台静默检索闲鱼…");
          const rr = await api.refreshXianyu({});
          setMsg(rr.message);
        } else if (thenRefresh) {
          setMsg("筛选已保存，但还没选类别也没填关键词——请至少选一个类别或添加设备关键词，再点「保存并立即检索闲鱼」。");
        } else setMsg("筛选已保存。点「保存并立即检索闲鱼」即可按多条件后台静默搜索。");
        return r;
      });
    },
    onSuccess: () => {
      setDraft(null);
      refreshXy();
    },
    onError: (e) => setMsg(`保存/检索失败：${e instanceof Error ? e.message : "请稍后重试"}`),
  });
  const openLogin = useMutation({
    mutationFn: () => api.openXianyuLogin({}),
    onSuccess: (r) => setMsg(r.message),
    onError: (e) => setMsg(e instanceof Error ? e.message : "无法打开闲鱼登录窗口"),
  });
  const analyze = useMutation({
    mutationFn: () => api.analyzeXianyuLink({ text: analyzeText, marketRefPrice: analyzeRef ? Number(analyzeRef) : null }),
    onSuccess: (r) => { setAnalyzeMsg(`分析完成：结论「${r.conclusion}」`); setAnalyzeText(""); refreshXy(); },
    onError: (e) => setAnalyzeMsg(e instanceof Error ? e.message : "分析失败，请重试"),
  });
  const delAnalysis = useMutation({ mutationFn: (id: number) => api.deleteXianyuAnalysis({ id }), onSuccess: refreshXy });

  const sort = draft?.sort ?? xy.data?.filter.sort;
  const allListings = useMemo(() => [...(xy.data?.listings ?? [])].sort((a, b) => {
    if (sort === "priceAsc") return (a.price ?? Infinity) - (b.price ?? Infinity);
    if (sort === "newest") return (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "");
    return (b.discountPct ?? -999) - (a.discountPct ?? -999);
  }), [xy.data?.listings, sort]);
  const filterResultCats = useMemo(() => xianyuCategoryCounts(allListings), [allListings]);
  const valData = valQuery.data;
  const valRunning = valData?.state.status === "running";
  const allValItems = valData?.items ?? [];
  const valCats = useMemo(() => xianyuCategoryCounts(valData?.items), [valData?.items]);

  if (xy.isPending) return <p className="py-10 text-center text-[var(--dim)]">加载闲鱼好价…</p>;
  if (xy.error || !xy.data) return <EmptyState text="闲鱼模块加载失败，请稍后重试。" />;
  const data = xy.data;
  const f = draft ?? {
    categories: data.filter.categories,
    keyword: data.filter.keyword,
    excludeKeywords: data.filter.excludeKeywords ?? "",
    location: data.filter.location ?? "",
    priceMin: data.filter.priceMin?.toString() ?? "",
    priceMax: data.filter.priceMax?.toString() ?? "",
    conditions: data.filter.conditions,
    freeShippingOnly: data.filter.freeShippingOnly,
    goodCreditOnly: data.filter.goodCreditOnly ?? false,
    escrowOnly: data.filter.escrowOnly ?? false,
    sellerType: data.filter.sellerType,
    sort: data.filter.sort,
  };
  const setF = (patch: Partial<typeof f>) => setDraft({ ...f, ...patch });
  const toggleIn = (list: string[], v: string) => list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
  const kwTags = parseKwList(f.keyword);
  const addKw = () => {
    if (!kwInput.trim()) return;
    const next = parseKwList(`${f.keyword}、${kwInput}`).slice(0, 5);
    setF({ keyword: next.join("、") });
    setKwInput("");
  };
  const removeKw = (kw: string) => {
    setF({ keyword: kwTags.filter((x) => x !== kw).join("、") });
  };

  const listings = allListings.filter(
    (l) =>
      (filterCatTab === "全部" || l.category === filterCatTab) &&
      (!goodCreditOnly || l.riskNotes.some((n) => n.includes("【卖家信誉：低风险】"))),
  );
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

  const visibleValItems = allValItems.filter(
    (it) =>
      (valCat === "全部" || it.category === valCat) &&
      (!valGoodCreditOnly || it.riskNotes.some((n) => n.includes("【卖家信誉：低风险】"))),
  );

  return (
    <div>
      <ModuleTitle
        title="闲鱼好价"
        sub={xyTab === "value" ? "全平台高性价比定时推荐" : "自定义筛选检索 · 风险分析"}
        count={xyTab === "value" ? allValItems.length : allListings.length}
      />

      {/* Independent sub-tabs: Value Picks vs Custom Filter */}
      <div className="mb-4 grid grid-cols-2 gap-1.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] p-1" role="tablist" aria-label="闲鱼功能模式">
        <button
          role="tab"
          aria-selected={xyTab === "value"}
          className={`rounded-xl px-3 py-2 text-sm font-semibold ${
            xyTab === "value" ? "bg-[var(--accent)] text-[var(--on-accent)] shadow-sm" : "text-[var(--dim)]"
          }`}
          onClick={() => setXyTab("value")}
        >
          🔥 性价比好物（{allValItems.length}）
        </button>
        <button
          role="tab"
          aria-selected={xyTab === "filter"}
          className={`rounded-xl px-3 py-2 text-sm font-semibold ${
            xyTab === "filter" ? "bg-[var(--accent)] text-[var(--on-accent)] shadow-sm" : "text-[var(--dim)]"
          }`}
          onClick={() => setXyTab("filter")}
        >
          🔍 筛选检索与风控（{allListings.length}）
        </button>
      </div>

      {xyTab === "value" && (
        <div>
          <div className="mb-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold">全平台高性价比好物 · 定时巡检</h3>
                <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                  独立于筛选模式，定时后台静默巡检 10 大数码品类（手机、笔记本、平板、耳机、相机、掌机、显卡硬件、显示器、键鼠外设、智能手表），精选最多 30 件高性价比好物，自动剔除高风险与低价引流帖。
                </p>
              </div>
              <button
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
                disabled={valRunning || triggerSweep.isPending}
                onClick={() => triggerSweep.mutate()}
              >
                {valRunning || triggerSweep.isPending ? "后台巡检中…" : "立即巡检性价比好物"}
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3 text-xs">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  checked={valData?.schedule.enabled ?? true}
                  disabled={toggleSchedule.isPending}
                  onChange={(e) => toggleSchedule.mutate(e.target.checked)}
                />
                <span>
                  定时自动搜索（上海时间每日 {(valData?.schedule.slots ?? ["08:15", "12:30", "18:30", "21:30"]).join(" / ")}）
                </span>
              </label>
              {valData?.updatedAt && (
                <span className="text-[var(--dim)]">上次更新：{fmtTime(valData.updatedAt)}</span>
              )}
            </div>
            {(valMsg || valData?.state.status === "running" || valData?.state.status === "failed" || valData?.note) && (
              <p
                role="status"
                className={`mt-2.5 rounded-lg border px-3 py-2 text-xs leading-relaxed ${
                  valData?.state.status === "failed"
                    ? "border-[var(--amber)] text-[var(--amber)]"
                    : "border-[var(--border)] bg-[var(--bg)] text-[var(--dim)]"
                }`}
              >
                {valMsg || (valData?.state.status === "running" ? valData.state.note : valData?.state.status === "failed" ? valData.state.note : valData?.note)}
              </p>
            )}
          </div>

          {allValItems.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="按品类筛选好物">
                {valCats.map((c) => (
                  <button
                    key={c.name}
                    aria-pressed={valCat === c.name}
                    className={chip(valCat === c.name)}
                    onClick={() => setValCat(c.name)}
                  >
                    {c.name} ({c.count})
                  </button>
                ))}
              </div>
              <label className="flex items-center gap-1.5 text-xs text-[var(--dim)]">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5"
                  checked={valGoodCreditOnly}
                  onChange={(e) => setValGoodCreditOnly(e.target.checked)}
                />
                只看卖家信誉低风险
              </label>
            </div>
          )}

          {allValItems.length === 0 && (
            <EmptyState text="还没有生成全平台性价比好物推荐。点上方「立即巡检性价比好物」即可后台静默扫描，或等待定时巡检自动更新。" />
          )}
          {allValItems.length > 0 && visibleValItems.length === 0 && (
            <EmptyState text="当前筛选条件下暂无好物，请切换品类或取消勾选信誉筛选。" />
          )}
          {visibleValItems.length > 0 && (
            <div className="space-y-3">
              {visibleValItems.map((it, idx) => (
                <XianyuCard
                  key={it.url}
                  l={{ ...it, id: idx + 1, fetchedAt: valData?.updatedAt ?? "" }}
                  rank={idx + 1}
                  highlight={idx < 3}
                  valueScore={it.valueScore}
                  marks={marks}
                  onChanged={onChanged}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {xyTab === "filter" && (
        <>
      {/* Filter */}
      <div className="mb-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
        <h3 className="text-sm font-semibold">筛选模式（可多选，保存后检索时沿用）</h3>
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
          点击「保存并立即检索闲鱼」会在后台静默检索（不弹新窗口），自动计算同批中位价并完成风控评分后直接显示在下方列表。
        </p>
        <p className="mt-2 text-xs text-[var(--dim)]">数码产品类别</p>
        <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-label="选择数码产品类别">
          {XY_CATEGORIES.map((c) => (
            <button key={c} aria-pressed={f.categories.includes(c)} className={chip(f.categories.includes(c))}
              onClick={() => setF({ categories: toggleIn(f.categories, c) })}>{c}</button>
          ))}
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <div className="text-sm">
            <label htmlFor="xy-kw-input">多设备/关键词（最多 5 个，如 小米 + 华为）</label>
            <div className="mt-1 flex gap-1.5">
              <input
                id="xy-kw-input"
                maxLength={120}
                aria-label="添加设备关键词"
                className={`${inputCls} min-w-0 flex-1`}
                value={kwInput}
                onChange={(e) => setKwInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addKw();
                  }
                }}
                placeholder="输入设备按回车添加，或直接填 小米、华为"
              />
              <button
                type="button"
                className="shrink-0 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-medium"
                onClick={addKw}
              >
                + 添加
              </button>
            </div>
            {kwTags.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {kwTags.map((kw) => (
                  <span
                    key={kw}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-xs font-medium text-[var(--on-accent)]"
                  >
                    {kw}
                    <button
                      type="button"
                      aria-label={`移除 ${kw}`}
                      className="ml-0.5 min-h-0 opacity-80 hover:opacity-100"
                      onClick={() => removeKw(kw)}
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
          <div className="flex items-start gap-2">
            <label className="flex-1 text-sm">最低价（元）
              <input min={0} step="any" aria-label="最低价" type="number" className={`${inputCls} mt-1 w-full`} value={f.priceMin}
                onChange={(e) => setF({ priceMin: e.target.value })} placeholder="不限" />
            </label>
            <label className="flex-1 text-sm">最高价（元）
              <input min={0} step="any" aria-label="最高价" type="number" className={`${inputCls} mt-1 w-full`} value={f.priceMax}
                onChange={(e) => setF({ priceMax: e.target.value })} placeholder="不限" />
            </label>
          </div>
        </div>
        <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
          <label className="text-sm">排除关键词（可选，顿号/逗号分隔）
            <input
              maxLength={200}
              aria-label="排除关键词"
              className={`${inputCls} mt-1 w-full`}
              value={f.excludeKeywords}
              onChange={(e) => setF({ excludeKeywords: e.target.value })}
              placeholder="如 碎屏、配件机、有锁、屏线"
            />
          </label>
          <label className="text-sm">发货地区（可选）
            <input
              maxLength={40}
              aria-label="发货地区"
              className={`${inputCls} mt-1 w-full`}
              value={f.location}
              onChange={(e) => setF({ location: e.target.value })}
              placeholder="如 上海、广东、北京"
            />
          </label>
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
          <label className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={f.goodCreditOnly} onChange={(e) => setF({ goodCreditOnly: e.target.checked })} className="h-4 w-4" />只看信用极好/优秀
          </label>
          <label className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={f.escrowOnly} onChange={(e) => setF({ escrowOnly: e.target.checked })} className="h-4 w-4" />只看验货宝/保障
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
            onClick={() => { setMsg("正在后台静默检索闲鱼，约 5–10 秒后直接显示在下方…"); saveFilter.mutate(true); }}>
            {saveFilter.isPending ? "正在启动检索…" : searchRunning ? "后台静默检索中…" : "保存并立即检索闲鱼"}
          </button>
          <button
            className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)] disabled:opacity-50"
            disabled={openLogin.isPending}
            onClick={() => openLogin.mutate()}
          >
            {openLogin.isPending ? "正在打开…" : "登录闲鱼账号（仅需一次）"}
          </button>
          {(f.keyword.trim() || f.categories.length > 0) && (
            <a
              href={`https://www.goofish.com/search?q=${encodeURIComponent(f.keyword.trim() || (f.categories[0] === "其他" ? "数码" : f.categories[0]!))}`}
              target="_blank"
              rel="noreferrer"
              className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--accent)] hover:underline"
            >
              直达闲鱼搜索页 ↗
            </a>
          )}
          {msg && <span role="status" className="text-sm text-[var(--dim)]">{msg}</span>}
        </div>
        {/* Status: last successful batch first; a newer pending/failed
            attempt is only a secondary note and never covers the batch. */}
        {allListings.length > 0 ? (
          <div role="status" className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm leading-relaxed text-[var(--dim)]">
            <p>
              最近一次成功检索{data.lastSearchAt ? ` · ${fmtTime(data.lastSearchAt)}` : ""}，共 {allListings.length} 条
              {data.lastSearchNote ? `：${data.lastSearchNote}` : "（外部导入）。"}
            </p>
            {attemptAfterSuccess && searchPending && (
              <p>等待外部脚本领取，保留当前批次。</p>
            )}
            {attemptAfterSuccess && searchRunning && (
              <p className="mt-1">检索进行中{search.startedAt ? ` · 开始于 ${fmtTime(search.startedAt)}` : ""}：正在通过本机 Chrome 搜索闲鱼，完成后本页自动刷新；新结果到达前保留当前批次。</p>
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
            {searchPending && <>等待外部脚本领取。{search.note}</>}
            {searchRunning && <>检索进行中{search.startedAt ? ` · 开始于 ${fmtTime(search.startedAt)}` : ""}：正在通过本机 Chrome 搜索闲鱼，完成后本页会自动刷新出结果。</>}
            {search.status === "done" && <>上次检索已完成{search.finishedAt ? ` · ${fmtTime(search.finishedAt)}` : ""}：{search.note || "未获取到商品。"}</>}
            {search.status === "failed" && <>检索未获取到商品{search.finishedAt ? ` · ${fmtTime(search.finishedAt)}` : ""}：{search.note || "原因未知，请确认 Chrome 已打开后重试。"}</>}
          </p>
        )}
      </div>

      <div ref={listingsRef}>
      {allListings.length > 0 && (
        <div className="mb-2 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="font-serif-cn text-base font-bold">实时检索结果（{listings.length} / {allListings.length} 条）</h3>
              <label className="flex items-center gap-1.5 text-xs text-[var(--dim)]">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5"
                  checked={goodCreditOnly}
                  onChange={(e) => setGoodCreditOnly(e.target.checked)}
                />
                只看卖家信誉低风险（信用极好/优秀）
              </label>
            </div>
            <p className="text-xs text-[var(--dim)]">
              {data.lastSearchAt ? `更新于 ${fmtTime(data.lastSearchAt)} · ` : ""}按{f.sort === "priceAsc" ? "价格低到高" : f.sort === "newest" ? "最新发布" : "性价比"}排列
            </p>
          </div>
          {filterResultCats.length > 2 && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="按设备/关键词筛选结果">
              {filterResultCats.map((c) => (
                <button
                  key={c.name}
                  aria-pressed={filterCatTab === c.name}
                  className={chip(filterCatTab === c.name)}
                  onClick={() => setFilterCatTab(c.name)}
                >
                  {c.name} ({c.count})
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {allListings.length===0&&<EmptyState text="选择上方的数码类别或输入型号关键词，点击「保存并立即检索闲鱼」即可后台静默搜索并直接显示在下方。"/>}
      {allListings.length > 0 && listings.length === 0 && (
        <EmptyState text="当前批次中没有标注「信用极好/优秀」的商品，取消勾选上方筛选可查看全部条目。" />
      )}
      {listings.length > 0 && (
        <div className="space-y-3">
          {listings.map((l, i) => <XianyuCard key={l.id} l={l} rank={i + 1} highlight={i < 3} marks={marks} onChanged={onChanged} />)}
        </div>
      )}
      </div>
      <div className="mt-4"><ImportBatch saved={refreshXy}/></div>

      {/* Link analysis */}
      <div className="mt-6 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
        <h3 className="font-serif-cn text-lg font-bold">粘贴闲鱼链接分析风险</h3>
        <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
          粘贴商品链接或闲鱼分享文案（带上标题、价格、卖家芝麻信用/评价信息效果更好，会自动评估商品与卖家信誉风险；仅链接时未获取信息会明确标「未获取」）。
        </p>
        <textarea maxLength={4000} aria-label="闲鱼商品链接或分享文案" rows={3} value={analyzeText} onChange={(e) => setAnalyzeText(e.target.value)}
          className="mt-2 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
          placeholder="粘贴闲鱼链接或分享文案…" />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-sm">市场参考价（元，可选）
            <input min={0} step="any" aria-label="市场参考价" type="number" className={`${inputCls} w-32`} value={analyzeRef}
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
        </>
      )}
    </div>
  );
}

type XyListing = ApiResponse<typeof api, "getXianyu">["listings"][number];
function XianyuCard({ l, rank, highlight, compact, valueScore, marks, onChanged }: {
  l: XyListing; rank: number; highlight?: boolean; compact?: boolean; valueScore?: number;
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
  const sellerNote = l.riskNotes.find((n) => n.startsWith("【卖家信誉："));
  const sellerRiskTag = sellerNote?.match(/^【卖家信誉：([^】]+)】/)?.[1] ?? "";
  const sellerBadgeCls =
    sellerRiskTag === "高风险"
      ? "bg-[var(--red)]/15 text-[var(--red)] border border-[var(--red)]/40"
      : sellerRiskTag === "低风险"
        ? "bg-[var(--accent)]/15 text-[var(--accent)] border border-[var(--accent)]/40"
        : "bg-[var(--amber)]/15 text-[var(--amber)] border border-[var(--amber)]/40";
  const sellerLabel = l.sellerType === "merchant" ? "商家/鱼小铺" : l.sellerType === "personal" ? "个人卖家" : l.sellerType;

  return (
    <article className={`${compact ? "px-3.5 py-3" : "rounded-[var(--radius)] border bg-[var(--surface)] p-4"} ${highlight ? "border-[var(--amber)]" : "border-[var(--border)]"} ${mark?.state === "read" ? "opacity-60" : ""}`}>
      <div className="flex items-start gap-2.5">
        <span className={`font-serif-cn text-xl font-bold leading-none ${highlight ? "text-[var(--amber)]" : "text-[var(--dim)]"}`}>{rank}</span>
        <div className="min-w-0 flex-1">
          <h4 className="text-[15px] font-semibold leading-snug">
            <a href={safeHref(l.url)} target="_blank" rel="noreferrer" className="hover:underline">{l.title}</a>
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
            {typeof valueScore === "number" && (
              <span className="rounded bg-[var(--accent)] px-1.5 py-0.5 text-xs font-medium text-[var(--on-accent)]">
                性价比 {valueScore} 分
              </span>
            )}
            {sellerRiskTag && (
              <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${sellerBadgeCls}`}>
                卖家信誉：{sellerRiskTag}
              </span>
            )}
          </p>
          <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-[var(--dim)]">
            {l.category && <span>{l.category}</span>}
            {l.condition && <span>成色：{l.condition}</span>}
            {l.location && <span>{l.location}</span>}
            {sellerLabel && <span>{sellerLabel}</span>}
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
            <a href={safeHref(l.url)} target="_blank" rel="noreferrer" className="rounded-full border border-[var(--border)] px-2.5 py-1 text-[var(--accent)]">闲鱼原链接</a>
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
