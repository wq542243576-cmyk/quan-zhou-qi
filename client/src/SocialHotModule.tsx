import { useState } from "react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { safeHref } from "./safeHref";

const platforms = ["weibo", "x", "ins"] as const;
const names = { all: "全部", weibo: "微博热搜", x: "X (Twitter)", ins: "Instagram (INS)" };
const queryKey = ["social-hot"];

function hasValidUrl(row: { url: string }) {
  const href = safeHref(row.url);
  return !!href && URL.canParse(href);
}

export function SocialHotModule() {
  const [filter, setFilter] = useState<keyof typeof names>("all");
  const client = useQueryClient();
  const refreshing = useIsMutating({ mutationKey: queryKey }) > 0;
  const { data, isFetching, error } = useQuery({
    queryKey, queryFn: () => api.getSocialHot({}), retry: false, staleTime: 60000, enabled: !refreshing,
    select: board => ({
      ...board,
      weibo: board.weibo.filter(hasValidUrl),
      x: board.x.filter(hasValidUrl),
      ins: board.ins.filter(hasValidUrl),
    }),
  });
  const refresh = useMutation({
    mutationKey: queryKey,
    mutationFn: () => api.refreshSocialHot({}),
    onSuccess: board => client.setQueryData(queryKey, board),
  });
  const rows = (filter === "all" ? platforms : [filter]).flatMap(key => data?.[key] ?? []);
  const total = platforms.reduce((sum, key) => sum + (data?.[key].length ?? 0), 0);
  const busy = isFetching || refreshing;
  return (
    <section aria-label="社媒热榜" aria-busy={busy}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="筛选平台">
          {(["all", ...platforms] as const).map(key => (
            <button key={key} type="button" onClick={() => setFilter(key)} aria-pressed={key === filter}
              className={`rounded-full border px-3 py-1 text-sm ${key === filter
                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"}`}>
              {names[key]} ({key === "all" ? total : data?.[key].length ?? 0})
            </button>
          ))}
        </div>
        <button type="button" className="primary" disabled={busy} onClick={() => refresh.mutate()}>
          {busy ? "正在获取热榜…" : "刷新社媒热榜"}
        </button>
      </div>
      <p className="mb-3 text-xs leading-relaxed text-[var(--dim)]">
        微博与 X 热词直达平台搜索。X 和 Instagram 新闻来自 Google 新闻，时间为媒体发布时间。
        {data && <span className="ml-2">最近采集 {new Date(data.fetchedAt).toLocaleString("zh-CN")}</span>}
      </p>
      {(error || refresh.error) && <p role="alert">{refresh.error?.message || error?.message}</p>}
      {data?.stale.map(key => (
        <p key={key} role="status" className="mb-2 text-sm text-[var(--amber)]">
          {names[key]} 暂不可用{data[key].length ? "，保留上次数据" : ""}
        </p>
      ))}
      {!busy && data && !rows.length && <p className="py-8 text-center text-[var(--dim)]">暂无可用条目</p>}
      {rows.length > 0 && (
        <ul className="divide-y divide-[var(--border)] rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
          {rows.map(row => {
            const href = row.url;
            const related = safeHref(row.relatedUrl);
            return (
              <li key={row.platform + href} className="px-4 py-3">
                <div className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--dim)]">
                  <span className="rounded bg-[var(--surface-alt)] px-2 py-1 font-medium text-[var(--accent)]">{names[row.platform]}</span>
                  {row.label && <span className="font-medium text-[var(--amber)]">{row.label}</span>}
                  {row.source !== names[row.platform] && <span>{row.source}</span>}
                  {row.num !== null && <span>{row.platform === "weibo" ? "热度" : "帖子数"} {row.num.toLocaleString("zh-CN")}</span>}
                  {row.publishedAt && <time dateTime={row.publishedAt}>{new Date(row.publishedAt).toLocaleString("zh-CN")}</time>}
                </div>
                <a className="font-semibold hover:underline" href={href} target="_blank" rel="noreferrer">{row.title} ↗</a>
                {row.summary && (
                  <p className="mt-1.5 text-sm leading-relaxed break-words text-[var(--dim)]">{row.summary}</p>
                )}
                {related && URL.canParse(related) && (
                  <div className="mt-2 text-xs">
                    <a className="text-[var(--accent)] hover:underline" href={related} target="_blank" rel="noreferrer">
                      相关报道（{row.relatedSource || "来源"}）↗
                    </a>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
