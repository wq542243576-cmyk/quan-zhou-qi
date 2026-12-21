import { useId, useState } from "react";
import { useIsMutating, useMutation, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { safeHref } from "./safeHref";

type Board = ApiResponse<typeof api, "getAiPlans">;
type Platform = Board["platforms"][number];
type Tier = Platform["tiers"][number];
const categories = { chat: "综合对话", coding: "AI 编程", search: "AI 搜索" };
const filters = ["全部", "🇨🇳 国内可直付", "🌍 海外平台", "🎁 含官方优惠或试用"] as const;
const panel = "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]";
const select = "rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-sm";
const badge = "rounded-md px-2 py-1 text-xs font-medium";
const green = "bg-emerald-500/10 text-[var(--accent)]";
const amber = "bg-amber-500/10 text-[var(--amber)]";
const time = (s: string) => new Date(s).toLocaleString("zh-CN", {
  year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
});

function checkedHref(value?: string) {
  const href = safeHref(value);
  return href && URL.canParse(href) && !/[\s\\]/.test(href) && !new URL(href).username && !new URL(href).password
    ? href : undefined;
}

function startingPrice(platform: Platform, rate: number | null) {
  // Compare regular paid monthly plans only. Free tiers and usage-based APIs are not subscriptions.
  const amounts = platform.tiers.flatMap(t => {
    if (!t.monthlyPrice) return [];
    if (t.currency === "CNY") return [t.monthlyPrice];
    return rate ? [t.monthlyPrice * rate] : [];
  });
  return Math.min(...amounts);
}

function hasOffer(p: Platform) {
  return !!p.promoHighlight || p.tiers.some(t => t.promoHighlight ||
    (t.annualMonthlyPrice !== null && t.monthlyPrice !== null && t.annualMonthlyPrice < t.monthlyPrice));
}

function TierPrice({ tier, rate }: { tier: Tier; rate: number | null }) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const { features, models, inheritsFrom } = tier;
  const count = features.length;
  const parent = inheritsFrom === "Free" ? "免费版" : inheritsFrom === "Team" ? "团队版" : inheritsFrom;
  const included = parent?.startsWith("包含") ? parent.replace(/^包含/, "含").replace(/[，,]?以及[：:]?$/, "")
    : parent ? "含 " + parent : "";
  const symbol = tier.currency === "USD" ? "$" : "¥";
  const exchange = tier.currency === "USD" && rate;
  const annual = tier.annualMonthlyPrice;
  const unit = tier.billingUnit;
  const metered = tier.perMillion;
  const prices = metered && [
    ["输入", metered.input], ["输出", metered.output], ["缓存命中", metered.cached],
  ] as const;
  return (
    <li className="py-3 text-sm tabular-nums [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold">{tier.name}</span>
            {count > 0 && <span className={badge + " " + green}>
              {included ? included + " · 本档列出 " : "含 "}{count} 项功能
            </span>}
          </div>
          <div className="mt-0.5 text-xs text-[var(--dim)]">{tier.tierSummary}</div>
        </div>
        {!metered && (
          <div className="ml-auto text-right">
            {tier.monthlyPrice !== null && <>
              <div className="font-semibold">{symbol}{tier.monthlyPrice}{unit}</div>
              {!!exchange && tier.monthlyPrice > 0 &&
                <div className="text-xs text-[var(--dim)]">≈ ¥{(tier.monthlyPrice * exchange).toFixed(2)}{unit}</div>}
            </>}
            {annual !== null && (
              <div className="mt-0.5 text-xs font-medium text-[var(--accent)]">
                年付折合 {symbol}{annual}{unit}
                {!!exchange && <span className="ml-1">≈ ¥{(annual * exchange).toFixed(2)}{unit}</span>}
              </div>
            )}
          </div>
        )}
      </div>
      {prices && (
        <dl className="mt-2 flex gap-2">
          {prices.map(([label, amount]) => amount !== undefined && (
            <div key={label} className="flex-1">
              <dt className="text-xs text-[var(--dim)]">{label}</dt>
              <dd className="font-medium">{symbol}{amount}
                {!!exchange && <span className="block text-xs text-[var(--dim)]">≈ ¥{+(amount * exchange).toFixed(4)}</span>}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {tier.promoHighlight && <p className="mt-1 text-xs font-medium text-[var(--amber)]">{tier.promoHighlight}</p>}
      {models.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1 text-xs">
          <span className="text-[var(--dim)]">可用模型</span>
          {models.map(model => <span key={model} className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5">
            {model}
          </span>)}
        </div>
      )}
      {count > 0 ? (
        <>
          <ul id={listId} className="mt-2 list-disc space-y-0.5 pl-4 text-[13px] leading-5 marker:text-[var(--accent)]">
            {(expanded ? features : features.slice(0, 4)).map(feature => <li key={feature}>{feature}</li>)}
          </ul>
          {count > 4 && (
            <button type="button" className="mt-1 py-1 text-xs font-medium text-[var(--accent)] hover:underline"
              aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(value => !value)}>
              {expanded ? "收起 ▴" : "展开全部 " + count + " 项功能 ▾"}
            </button>
          )}
        </>
      ) : (
        <p className="mt-2 text-xs text-[var(--dim)]">详细权益请点下方链接查看官网</p>
      )}
    </li>
  );
}

function PlanCard({ platform: p, rate }: { platform: Platform; rate: number | null }) {
  const href = checkedHref(p.pricingUrl);
  const website = checkedHref(p.websiteUrl);
  const verified = p.priceStatus === "verified";
  const details = [
    ["核心定位与模型", p.positioning], ["免费版与付费版差异", p.differences],
    ["适合人群与性价比建议", p.recommendation], ["支付与使用提醒", p.paymentNote],
  ];
  const rows = p.tiers.map(t => <TierPrice key={t.name + t.tierSummary} tier={t} rate={rate} />);
  return (
    <article className={panel + " flex h-[520px] min-w-0 flex-col overflow-hidden p-4 sm:h-[560px] sm:p-5"}>
      <header className="mb-3 shrink-0">
        <h3 className="text-lg font-bold">{p.name}</h3>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className={badge + " bg-[var(--surface-alt)] text-[var(--dim)]"}>{categories[p.category]}</span>
          <span className={badge + " " + (p.domesticPay ? green : amber)}>{p.domesticPay ? "国内可直付" : "需海外支付"}</span>
          <span className={badge + " " + (verified ? green : "bg-[var(--surface-alt)] text-[var(--dim)]")} title={p.verifiedAt ? time(p.verifiedAt) : undefined}>
            {verified ? "官网实时核验" : "请直达官网核价"}
          </span>
        </div>
      </header>
      <div className="ai-plan-scroll min-h-0 flex-1 overflow-y-auto pr-1.5"
        role="group" aria-label={p.name + " 订阅详情"} tabIndex={0}>
        <div className="mb-4 rounded-xl bg-[var(--bg)] px-3 py-1">
          {p.priceNote && <p className="py-2.5 text-sm leading-6 text-[var(--dim)]">{p.priceNote}</p>}
          {p.promoHighlight && <p className="pt-2 text-sm font-medium text-[var(--amber)]">{p.promoHighlight}</p>}
          {rows.length > 0 && <ul className="divide-y divide-[var(--border)]">{rows.slice(0, 3)}</ul>}
          {rows.length > 3 && (
            <details className="border-t border-[var(--border)]">
              <summary className="py-2 text-sm font-medium text-[var(--accent)]">更多档位（{rows.length - 3}）</summary>
              <ul className="divide-y divide-[var(--border)]">{rows.slice(3)}</ul>
            </details>
          )}
        </div>
        <dl className="space-y-3 text-sm">
          {details.map(([label, text]) => (
            <div key={label}>
              <dt className="mb-0.5 font-semibold">{label}</dt>
              <dd className="leading-relaxed text-[var(--dim)]">{text}</dd>
            </div>
          ))}
        </dl>
      </div>
      <footer className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3 text-sm font-medium text-[var(--accent)]">
        {href && <a className="rounded-lg bg-[var(--surface-hover)] px-3 py-2 hover:underline" href={href}
          target="_blank" rel="noopener noreferrer" aria-label={p.name + " 打开官网定价页"}>打开官网定价页 ↗</a>}
        {website && <a className="hover:underline" href={website} target="_blank" rel="noopener noreferrer">访问 Kimi 官网 ↗</a>}
      </footer>
    </article>
  );
}

function Updates({ promos }: { promos: Board["promos"] }) {
  const now = Date.now();
  const items = promos.filter(p => checkedHref(p.url) && Date.parse(p.publishedAt) <= now &&
    now - Date.parse(p.publishedAt) <= 14 * 86400000);
  return (
    <section aria-label="近期官方优惠与调价动态" className={panel + " mt-6 p-4 sm:p-5"}>
      <h3 className="font-serif-cn text-lg font-bold">近期官方优惠与调价动态</h3>
      <p className="mt-1 text-xs leading-5 text-[var(--dim)]">近 14 天的中文媒体报道，参与条件依据报道标注。活动是否仍有效请以平台官网为准。</p>
      {!items.length && <p className="py-6 text-center text-sm text-[var(--dim)]">暂未获取到符合条件的近期报道</p>}
      <ul className="mt-2 divide-y divide-[var(--border)]">
        {items.map(row => (
          <li key={row.url} className="py-4 last:pb-0">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-[var(--dim)]">
              <span className="font-semibold text-[var(--accent)]">{row.platformHint}</span>
              <span>{row.source}</span>
              <time dateTime={row.publishedAt}>{time(row.publishedAt)}</time>
              <span className={badge + " " + (row.domesticEligible ? green : amber)}>{row.eligibilityNote}</span>
            </div>
            <a className="font-semibold hover:underline" href={checkedHref(row.url)} target="_blank" rel="noopener noreferrer">
              {row.title} ↗
            </a>
            {!row.title.includes(row.summary) && <p className="mt-1 text-sm text-[var(--dim)]">{row.summary}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function AiPlansModule({ query }: { query: UseQueryResult<Board> }) {
  const client = useQueryClient();
  const { data, isFetching, error } = query;
  const [filter, setFilter] = useState<(typeof filters)[number]>("全部");
  const [category, setCategory] = useState("all");
  const [sort, setSort] = useState("default");
  const refreshing = useIsMutating({ mutationKey: ["ai-plans"] }) > 0;
  const refresh = useMutation({
    mutationKey: ["ai-plans"],
    mutationFn: () => api.refreshAiPlans({}),
    onSuccess: board => client.setQueryData(["ai-plans"], board),
  });
  const busy = isFetching || refreshing;
  const rate = data?.usdToCny ?? null;
  const platforms = data?.platforms ?? [];
  const list = platforms.filter(p => (category === "all" || p.category === category) &&
    (filter === filters[0] || (filter === filters[1] && p.domesticPay) ||
      (filter === filters[2] && !p.domesticPay) || (filter === filters[3] && hasOffer(p))));
  if (sort === "price") list.sort((a, b) => startingPrice(a, rate) - startingPrice(b, rate));
  if (sort === "verified") list.sort((a, b) => Number(!!b.verifiedAt) - Number(!!a.verifiedAt));
  return (
    <section aria-busy={busy} aria-label="AI 会员订阅与优惠">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-serif-cn text-2xl font-bold">AI 会员订阅与优惠</h2>
          <div role="status" className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--dim)]">
            {data ? <>
              <span>已核验 {platforms.filter(p => p.verifiedAt).length} / {platforms.length} 家</span>
              <span className="font-medium text-[var(--accent)]">{rate ? "1 USD ≈ ¥" + rate.toFixed(4) : "实时汇率暂不可用"}</span>
              <time dateTime={data.fetchedAt}>核验于 {time(data.fetchedAt)}</time>
            </> : busy ? "正在读取官网定价与近期动态…" : "暂无核验结果"}
          </div>
        </div>
        <button type="button" className="primary" disabled={busy} onClick={() => refresh.mutate()}>
          {busy ? "正在核验…" : "刷新实时定价与优惠"}
        </button>
      </div>
      <p className="my-4 rounded-lg border-l-4 border-[var(--accent)] bg-[var(--surface-hover)] px-3 py-2 text-sm leading-6 text-[var(--accent)]">
        价格与优惠均从官网实时核验，仅收官方正规渠道，不收代充与共享账号。
        <span className="block text-xs leading-5 text-[var(--dim)]">卡片仅列出上次核验到的档位。人民币折算仅供参考，实际价格、税费和活动资格以结算页为准。</span>
      </p>
      {(error || refresh.error) && <p role="alert" className="mb-3 text-sm text-[var(--red)]">
        {refresh.error?.message || error?.message}{data && "，仍显示上次核验结果。"}
      </p>}
      {data && <>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div role="group" aria-label="快捷筛选" className="flex flex-wrap gap-2">
            {filters.map(label => (
              <button key={label} type="button" aria-pressed={filter === label} onClick={() => setFilter(label)}
                className={"rounded-full border px-3 py-1 text-sm " + (filter === label
                  ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]")}>
                {label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select className={select} aria-label="平台类型" value={category} onChange={e => setCategory(e.target.value)}>
              <option value="all">全部类型</option>
              {Object.entries(categories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
            <select className={select} aria-label="排序方式" value={sort} onChange={e => setSort(e.target.value)}>
              <option value="default">默认推荐</option>
              <option value="price">按起步月费从低到高</option>
              <option value="verified">优先已核验实价</option>
            </select>
            <span className="text-xs text-[var(--dim)]">共 {list.length} 家</span>
          </div>
        </div>
        {sort === "price" && <p className="mb-3 text-xs text-[var(--dim)]">
          按常规付费月价比较，不计免费档和首月优惠。按量计费、暂无月价{!rate && "或无法折算人民币"}的平台排在后面。
        </p>}
        {!list.length && <p className="py-10 text-center text-sm text-[var(--dim)]">暂无匹配平台，请调整筛选条件。</p>}
        <div className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-2">
          {list.map(p => <PlanCard key={p.id} platform={p} rate={rate} />)}
        </div>
        <Updates promos={data.promos} />
      </>}
    </section>
  );
}
