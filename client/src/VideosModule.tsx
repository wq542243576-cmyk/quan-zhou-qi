import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { safeHref } from "./safeHref";

type HotVideosData = ApiResponse<typeof api, "getHotVideos">;
type VideoItem = HotVideosData["bilibili"][number];

function playerUrl(video: VideoItem | null) {
  if (!video?.playable || !video.embedUrl) return null;
  const url = video.embedUrl;
  return url.startsWith("https://player.bilibili.com/") || url.startsWith("https://open.douyin.com/") ? url : null;
}

function fmtCount(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "";
  if (n >= 100000000) return `${(n / 100000000).toFixed(1)}亿`;
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  return String(n);
}

function fmtDuration(sec: number | null): string {
  if (!sec || sec <= 0) return "";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function fmtDateTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function VideosModule() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"all" | "bilibili" | "douyin">("all");
  const [playing, setPlaying] = useState<VideoItem | null>(null);
  const [linkInput, setLinkInput] = useState("");
  const [msg, setMsg] = useState("");

  const q = useQuery({
    queryKey: ["hot-videos"],
    queryFn: () => api.getHotVideos({}),
    staleTime: 60_000,
  });

  const refreshMut = useMutation({
    mutationFn: (syncDouyinChrome: boolean) => api.refreshHotVideos({ syncDouyinChrome }),
    onSuccess: (res) => {
      setMsg(res.douyinNote || "已更新 B站 与 抖音热门视频");
      void qc.invalidateQueries({ queryKey: ["hot-videos"] });
    },
    onError: (e) => setMsg(e instanceof Error ? e.message : "刷新失败，请稍后重试。"),
  });

  const dyLoginMut = useMutation({
    mutationFn: () => api.openDouyinLogin({}),
    onSuccess: (r) => setMsg(r.message),
    onError: (e) => setMsg(e instanceof Error ? e.message : "打开浏览器失败"),
  });

  const resolveMut = useMutation({
    mutationFn: (input: string) => api.resolveVideoPlayer({ input }),
    onSuccess: (video) => {
      setPlaying(video);
      setLinkInput("");
      setMsg(playerUrl(video) ? `已加载站内播放器：${video.title}` : "暂不支持站内播放，请到原站观看。");
    },
    onError: (e) => setMsg(e instanceof Error ? e.message : "解析视频链接失败"),
  });

  const onResolve = (e: FormEvent) => {
    e.preventDefault();
    if (!linkInput.trim()) return;
    resolveMut.mutate(linkInput.trim());
  };

  const embedUrl = playerUrl(playing);
  const biliList = q.data?.bilibili ?? [];
  const dyList = q.data?.douyin ?? [];
  const visibleList: VideoItem[] =
    tab === "bilibili"
      ? biliList
      : tab === "douyin"
        ? dyList
        : (() => {
            // Interleave Bilibili & Douyin so "全部" shows both platforms side by side
            const out: VideoItem[] = [];
            const max = Math.max(biliList.length, dyList.length);
            for (let i = 0; i < max; i++) {
              if (biliList[i]) out.push(biliList[i]!);
              if (dyList[i]) out.push(dyList[i]!);
            }
            return out;
          })();

  const pillCls = (on: boolean) =>
    `rounded-full border px-3 py-1 text-xs font-medium ${
      on
        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
        : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
    }`;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="font-serif-cn text-2xl font-bold">热门视频</h2>
          <span className="text-sm text-[var(--dim)]">B站 · 抖音 · 站内直接播放</span>
          <span className="rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs text-[var(--dim)]">
            {biliList.length + dyList.length} 条
          </span>
        </div>
        {q.data?.updatedAt && (
          <span className="text-xs text-[var(--dim)]">更新于 {fmtDateTime(q.data.updatedAt)}</span>
        )}
      </div>

      {/* Inline Video Player Stage */}
      {playing && (
        <div className="mb-5 overflow-hidden rounded-[var(--radius)] border border-[var(--accent)] bg-[var(--surface)] shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <span
                className={`mr-2 inline-block rounded px-1.5 py-0.5 text-[11px] font-medium ${
                  playing.platform === "bilibili"
                    ? "bg-sky-500/15 text-sky-600 dark:text-sky-400"
                    : "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                }`}
              >
                {playing.platform === "bilibili" ? "B站播放器" : "抖音官方播放器"}
              </span>
              <span className="text-sm font-semibold">{playing.title}</span>
              {playing.author && <span className="ml-2 text-xs text-[var(--dim)]">UP / 作者：{playing.author}</span>}
            </div>
            <div className="flex items-center gap-2 text-xs">
              <a
                href={safeHref(playing.url)}
                target="_blank"
                rel="noreferrer"
                className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[var(--accent)] hover:underline"
              >
                原站打开 ↗
              </a>
              <button
                type="button"
                className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[var(--dim)] hover:text-[var(--text)]"
                onClick={() => setPlaying(null)}
              >
                关闭播放器 ✕
              </button>
            </div>
          </div>
          {embedUrl && (
            <div className="relative aspect-video w-full bg-black">
              <iframe
                key={playing.id}
                src={embedUrl}
                title={playing.title}
                className="h-full w-full border-0"
                allowFullScreen
                allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
                referrerPolicy={playing.platform === "douyin" ? "strict-origin-when-cross-origin" : "no-referrer"}
              />
            </div>
          )}
          <p className="px-4 py-2 text-xs text-[var(--dim)]">
            {embedUrl ? "若嵌入受限可点右上「原站打开」。" : "暂不支持嵌入播放，可点右上「原站打开」。"}
          </p>
        </div>
      )}

      {/* Quick link resolver + Refresh Controls */}
      <div className="mb-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
        <form className="flex flex-wrap gap-2" onSubmit={onResolve}>
          <input
            type="text"
            className="min-w-[220px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm"
            value={linkInput}
            onChange={(e) => setLinkInput(e.target.value)}
            placeholder="粘贴任意 B站（BV号/链接）或 抖音视频链接（含 v.douyin.com），立即站内播放…"
          />
          <button
            type="submit"
            disabled={resolveMut.isPending || !linkInput.trim()}
            className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--on-accent)] disabled:opacity-50"
          >
            {resolveMut.isPending ? "解析中…" : "▶ 立即播放"}
          </button>
        </form>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="按平台筛选">
            <button type="button" aria-pressed={tab === "all"} className={pillCls(tab === "all")} onClick={() => setTab("all")}>
              全部 ({biliList.length + dyList.length})
            </button>
            <button type="button" aria-pressed={tab === "bilibili"} className={pillCls(tab === "bilibili")} onClick={() => setTab("bilibili")}>
              📺 B站热门 ({biliList.length})
            </button>
            <button type="button" aria-pressed={tab === "douyin"} className={pillCls(tab === "douyin")} onClick={() => setTab("douyin")}>
              🎵 抖音热门 ({dyList.length})
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={refreshMut.isPending}
              className="rounded-lg border border-[var(--border)] px-3 py-1 text-xs font-medium"
              onClick={() => refreshMut.mutate(false)}
            >
              {refreshMut.isPending ? "刷新中…" : "刷新热门视频"}
            </button>
            <button
              type="button"
              disabled={refreshMut.isPending}
              className="rounded-lg border border-[var(--accent)] px-3 py-1 text-xs font-medium text-[var(--accent)]"
              onClick={() => refreshMut.mutate(true)}
            >
              同步抖音可播视频
            </button>
            <button
              type="button"
              disabled={dyLoginMut.isPending}
              className="rounded-lg border border-[var(--border)] px-3 py-1 text-xs text-[var(--dim)]"
              onClick={() => dyLoginMut.mutate()}
            >
              在浏览器登录抖音
            </button>
          </div>
        </div>

        {(msg || q.data?.douyinNote) && (
          <p className="mt-2.5 text-xs leading-relaxed text-[var(--dim)]">{msg || q.data?.douyinNote}</p>
        )}
      </div>

      {q.isPending && <p className="py-12 text-center text-sm text-[var(--dim)]">正在加载 B站与抖音热门视频…</p>}

      {!q.isPending && visibleList.length === 0 && (
        <div className="rounded-[var(--radius)] border border-dashed border-[var(--border)] bg-[var(--surface)] p-8 text-center text-sm text-[var(--dim)]">
          暂未获取到热门视频，请点击上方「刷新热门视频」。
        </div>
      )}

      {visibleList.length > 0 && (
        <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
          {visibleList.map((v) => {
            const isActive = playing?.id === v.id;
            const canPlay = !!playerUrl(v);
            return (
              <article
                key={v.id}
                className={`flex flex-col overflow-hidden rounded-[var(--radius)] border bg-[var(--surface)] transition ${
                  isActive ? "border-[var(--accent)] ring-1 ring-[var(--accent)]" : "border-[var(--border)]"
                }`}
              >
                <div className="relative aspect-video w-full overflow-hidden bg-[var(--surface-alt)]">
                  {v.cover ? (
                    <img
                      src={v.cover}
                      alt={v.title}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-xs text-[var(--dim)]">
                      {v.platform === "bilibili" ? "B站热门视频" : "抖音热门视频"}
                    </div>
                  )}
                  <span
                    className={`absolute left-2 top-2 rounded px-1.5 py-0.5 text-[11px] font-medium text-white shadow ${
                      v.platform === "bilibili" ? "bg-sky-500/90" : "bg-neutral-900/85"
                    }`}
                  >
                    {v.platform === "bilibili" ? `B站 · ${v.category}` : `抖音 · ${v.category}`}
                  </span>
                  {v.durationSec && (
                    <span className="absolute bottom-2 right-2 rounded bg-black/75 px-1.5 py-0.5 text-[11px] tabular-nums text-white">
                      {fmtDuration(v.durationSec)}
                    </span>
                  )}
                  {canPlay && (
                    <button
                      type="button"
                      aria-label={`站内播放 ${v.title}`}
                      onClick={() => {
                        setPlaying(v);
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }}
                      className="absolute inset-0 flex items-center justify-center bg-black/15 opacity-90 transition hover:bg-black/35"
                    >
                      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-black/70 text-base text-white shadow-lg">
                        ▶
                      </span>
                    </button>
                  )}
                </div>

                <div className="flex flex-1 flex-col p-3.5">
                  <h3 className="line-clamp-2 text-sm font-semibold leading-snug">
                    <a href={safeHref(v.url)} target="_blank" rel="noreferrer" className="hover:underline">
                      {v.title}
                    </a>
                  </h3>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--dim)]">
                    <span>{v.author}</span>
                    {v.playCount !== null && <span>播放 {fmtCount(v.playCount)}</span>}
                    {v.likeCount !== null && <span>点赞 {fmtCount(v.likeCount)}</span>}
                    {v.hotValue !== null && <span className="text-[var(--amber)]">热度 {fmtCount(v.hotValue)}</span>}
                    {v.videoCount !== null && <span>{v.videoCount} 条相关视频</span>}
                  </div>
                  {v.desc && <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[var(--dim)]">{v.desc}</p>}

                  <div className="mt-auto flex items-center justify-between gap-2 pt-3 text-xs">
                    {canPlay ? (
                      <button
                        type="button"
                        onClick={() => {
                          setPlaying(v);
                          window.scrollTo({ top: 0, behavior: "smooth" });
                        }}
                        className="rounded-lg bg-[var(--accent)] px-3 py-1 font-medium text-[var(--on-accent)]"
                      >
                        {isActive ? "正在播放" : "▶ 站内播放"}
                      </button>
                    ) : (
                      <a
                        href={safeHref(v.url)}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-lg bg-[var(--surface-alt)] px-3 py-1 font-medium text-[var(--text)] hover:underline"
                      >
                        原站观看 ↗
                      </a>
                    )}
                    <a href={safeHref(v.url)} target="_blank" rel="noreferrer" className="text-[var(--accent)] hover:underline">
                      原链接 ↗
                    </a>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
