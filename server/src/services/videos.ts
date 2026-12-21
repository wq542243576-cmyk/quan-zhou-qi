import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import fs from "node:fs";
import { z } from "zod";
import { get as getSetting, put as putSetting } from "../db";

const execFileAsync = promisify(execFile);

const CHROME_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CHROME_PROFILE_DIR = path.resolve(process.cwd(), "data/douyin-chrome-profile");
const CHROME_DEBUG_PORT = Number(process.env.DOUYIN_CDP_PORT || 9230);
const portConflict = CHROME_DEBUG_PORT === Number(process.env.XIANYU_CDP_PORT || 9229);
const portConflictNote = "抖音与闲鱼的 Chrome 调试端口相同，请设置不同的 DOUYIN_CDP_PORT。";
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

export interface HotVideoItem {
  id: string;
  platform: "bilibili" | "douyin";
  videoId: string;
  title: string;
  author: string;
  cover: string;
  url: string;
  embedUrl: string | null;
  playable: boolean;
  playCount: number | null;
  likeCount: number | null;
  hotValue: number | null;
  videoCount: number | null;
  durationSec: number | null;
  category: string;
  desc: string;
  publishedAt: string | null;
}

export interface HotVideosPayload {
  updatedAt: string | null;
  bilibili: HotVideoItem[];
  douyin: HotVideoItem[];
  douyinPlayableCount: number;
  douyinNote: string;
}

// 旧缓存无法区分已验证和仅尝试嵌入的抖音视频。
const VIDEOS_CACHE_KEY = "hot_videos_cache_v2";

function loadCache(): HotVideosPayload {
  const raw = getSetting(VIDEOS_CACHE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as HotVideosPayload;
      if (parsed && Array.isArray(parsed.bilibili) && Array.isArray(parsed.douyin)) {
        return parsed;
      }
    } catch {
      /* ignore */
    }
  }
  return {
    updatedAt: null,
    bilibili: [],
    douyin: [],
    douyinPlayableCount: 0,
    douyinNote: "",
  };
}

function saveCache(payload: HotVideosPayload) {
  putSetting(VIDEOS_CACHE_KEY, JSON.stringify(payload));
}

export function getCachedHotVideos(): HotVideosPayload {
  return loadCache();
}

function toHttps(u: string): string {
  if (!u) return "";
  if (u.startsWith("//")) return "https:" + u;
  return u.replace(/^http:\/\//i, "https://");
}

/* ---------- Bilibili Hot Videos (Official Public API + Official Embed Player) ---------- */

const biliItemSchema = z.object({
  bvid: z.string(),
  aid: z.number().optional(),
  title: z.string(),
  pic: z.string().catch(""),
  desc: z.string().catch(""),
  tname: z.string().catch("热门"),
  duration: z.number().catch(0),
  pubdate: z.number().catch(0),
  owner: z.object({ name: z.string().catch("UP主") }).optional(),
  stat: z
    .object({
      view: z.number().catch(0),
      like: z.number().catch(0),
    })
    .optional(),
});

export async function fetchBilibiliHot(limit = 12): Promise<HotVideoItem[]> {
  const endpoints = [
    "https://api.bilibili.com/x/web-interface/popular?ps=15&pn=1",
    "https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all",
  ];
  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": UA, Referer: "https://www.bilibili.com/" },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as { code?: number; data?: { list?: unknown[] } };
      if (json.code !== 0 || !Array.isArray(json.data?.list)) continue;
      const parsed = z.array(biliItemSchema).safeParse(json.data.list);
      if (!parsed.success || parsed.data.length === 0) continue;

      return parsed.data.slice(0, limit).map((v) => ({
        id: `bili:${v.bvid}`,
        platform: "bilibili" as const,
        videoId: v.bvid,
        title: v.title.trim(),
        author: v.owner?.name || "B站 UP 主",
        cover: toHttps(v.pic),
        url: `https://www.bilibili.com/video/${v.bvid}`,
        embedUrl: `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(v.bvid)}&autoplay=1&high_quality=1&danmaku=0`,
        playable: true,
        playCount: v.stat?.view ?? null,
        likeCount: v.stat?.like ?? null,
        hotValue: null,
        videoCount: null,
        durationSec: v.duration || null,
        category: v.tname || "热门",
        desc: v.desc.replace(/\s+/g, " ").trim().slice(0, 180),
        publishedAt: v.pubdate ? new Date(v.pubdate * 1000).toISOString() : null,
      }));
    } catch {
      /* fallback */
    }
  }
  return [];
}

/* ---------- Douyin Official Hot List + Optional Logged-In Chrome Playable Video Fetch ---------- */

const dyWordSchema = z.object({
  word: z.string(),
  sentence_id: z.string().catch(""),
  hot_value: z.number().catch(0),
  event_time: z.number().catch(0),
  video_count: z.number().catch(0),
  word_cover: z.object({ url_list: z.array(z.string()).default([]) }).optional(),
});

export async function fetchDouyinHotBoard(limit = 12): Promise<HotVideoItem[]> {
  try {
    const res = await fetch(
      "https://www.douyin.com/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1",
      {
        headers: { "User-Agent": UA, Referer: "https://www.douyin.com/" },
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!res.ok) return [];
    const json = (await res.json()) as { data?: { word_list?: unknown[] } };
    const list = z.array(dyWordSchema).safeParse(json.data?.word_list ?? []);
    if (!list.success) return [];

    return list.data
      .filter((w) => w.word && w.sentence_id)
      .slice(0, limit)
      .map((w) => ({
        id: `dy-hot:${w.sentence_id}`,
        platform: "douyin" as const,
        videoId: w.sentence_id,
        title: w.word.trim(),
        author: "抖音热榜合集",
        cover: toHttps(w.word_cover?.url_list?.[0] || ""),
        url: `https://www.douyin.com/hot/${encodeURIComponent(w.sentence_id)}/${encodeURIComponent(w.word)}`,
        embedUrl: null,
        playable: false,
        playCount: null,
        likeCount: null,
        hotValue: w.hot_value || null,
        videoCount: w.video_count || null,
        durationSec: null,
        category: "抖音热榜",
        desc: `实时热度 ${w.hot_value ? `${(w.hot_value / 10000).toFixed(1)} 万` : "上升中"}${w.video_count ? ` · ${w.video_count} 条热点视频` : ""}`,
        publishedAt: w.event_time ? new Date(w.event_time * 1000).toISOString() : null,
      }));
  } catch {
    return [];
  }
}

async function verifyDouyinEmbed(videoId: string): Promise<
  { ok: true; title: string; embedUrl: string } | { ok: false; title?: never }
> {
  if (!/^\d{15,22}$/.test(videoId)) return { ok: false };
  try {
    const res = await fetch(
      `https://open.douyin.com/api/douyin/v1/video/get_iframe_by_video?video_id=${encodeURIComponent(videoId)}`,
      { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(6000) },
    );
    if (!res.ok) return { ok: false };
    const json = (await res.json()) as {
      err_no?: number;
      data?: { iframe_code?: string; video_title?: string };
    };
    if (json.err_no !== 0) return { ok: false };
    return {
      ok: true,
      title: json.data?.video_title || "",
      embedUrl: `https://open.douyin.com/player/video?vid=${encodeURIComponent(videoId)}&autoplay=1`,
    };
  } catch {
    return { ok: false };
  }
}

async function connectDouyinPage(wsUrl: string) {
  const ws = new WebSocket(wsUrl);
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("连接抖音页面超时")), 4000);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      ws.onerror = ws.onclose = () => {
        clearTimeout(timer);
        reject(new Error("连接抖音页面失败"));
      };
    });
  } catch (error) {
    ws.close();
    throw error;
  }

  let msgId = 0;
  const send = (method: string, params: Record<string, unknown> = {}) => {
    if (ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("CDP 连接已关闭"));
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = ++msgId;
      const timer = setTimeout(() => reject(new Error(`CDP ${method} 超时`)), 8000);
      ws.onerror = ws.onclose = () => {
        clearTimeout(timer);
        reject(new Error(`CDP ${method} 连接中断`));
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as {
            id?: number;
            result?: Record<string, unknown>;
            error?: { message?: string };
          };
          if (msg.id !== id) return;
          clearTimeout(timer);
          if (msg.error) reject(new Error(msg.error.message || method));
          else resolve(msg.result ?? {});
        } catch {
          clearTimeout(timer);
          reject(new Error(`CDP ${method} 响应格式错误`));
        }
      };
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    });
  };
  return { ws, send };
}

/**
 * Passively reads already-visible public Douyin video cards from the user's own local Chrome worker
 * ONLY if the user has logged in via openDouyinLoginWindow (never bypasses CAPTCHAs or login walls).
 */
async function tryFetchDouyinPlayableFromLocalChrome(limit = 10): Promise<{
  items: HotVideoItem[];
  note: string;
}> {
  if (portConflict) return { items: [], note: portConflictNote };
  try {
    const res = await fetch(`http://127.0.0.1:${CHROME_DEBUG_PORT}/json/list`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) {
      return { items: [], note: "如需抖音精选视频站内直播，请点「在浏览器登录抖音」扫码一次。" };
    }
    const tabs = (await res.json()) as { type: string; url: string; webSocketDebuggerUrl?: string }[];
    const page = tabs.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!page?.webSocketDebuggerUrl) {
      return { items: [], note: "如需抖音精选视频站内直播，请点「在浏览器登录抖音」扫码一次。" };
    }

    const { ws, send } = await connectDouyinPage(page.webSocketDebuggerUrl);
    try {
      await send("Page.enable");
      await send("Page.navigate", { url: "https://www.douyin.com/discover" });
      await new Promise((r) => setTimeout(r, 4200));

      const evalRes = await send("Runtime.evaluate", {
        expression: `(() => {
          const bodyText = (document.body?.innerText || "").replace(/\\s+/g, " ");
          const needsCaptcha = /滑块验证|安全验证|人机验证|拖动滑块|captcha/i.test(bodyText);
          const needsLogin = /扫一扫.*验证码登录|登录后即可/i.test(bodyText);
          const seen = new Set();
          const out = [];
          for (const a of document.querySelectorAll("a[href]")) {
            const m = a.href.match(/\\/video\\/(\\d{15,22})/) || a.href.match(/[?&]modal_id=(\\d{15,22})/);
            if (!m) continue;
            const vid = m[1];
            if (seen.has(vid)) continue;
            seen.add(vid);
            const card = a.closest("li, [data-e2e], article, div") || a;
            const img = a.querySelector("img") || card.querySelector("img");
            const title = (a.getAttribute("title") || img?.getAttribute("alt") || card.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 120);
            if (!title) continue;
            out.push({
              vid,
              title,
              cover: img?.src || "",
              url: "https://www.douyin.com/video/" + vid
            });
            if (out.length >= 16) break;
          }
          return JSON.stringify({ needsCaptcha, needsLogin, out });
        })()`,
        returnByValue: true,
      });

      const rawVal = (evalRes.result as { value?: string } | undefined)?.value;
      if (!rawVal) return { items: [], note: "未读取到抖音精选列表。" };
      const parsed = JSON.parse(rawVal) as {
        needsCaptcha: boolean;
        needsLogin: boolean;
        out: { vid: string; title: string; cover: string; url: string }[];
      };

      if (parsed.needsCaptcha) {
        return { items: [], note: "抖音触发安全验证，已自动停止抓取（绝不绕过验证）；可点「在浏览器登录抖音」手动完成或直接粘贴视频链接播放。" };
      }
      if (parsed.out.length === 0) {
        return {
          items: [],
          note: parsed.needsLogin
            ? "抖音精选需登录一次才能读取可播放视频列表：点「在浏览器登录抖音」扫码后，再点刷新即可解锁抖音站内直播。"
            : "当前已展示抖音实时热榜；如需抖音单条视频站内直播，可登录抖音或粘贴视频链接。",
        };
      }

      // Verify embeddability via official Douyin Open Platform API
      const verified = await Promise.all(
        parsed.out.slice(0, limit).map(async (v) => {
          const check = await verifyDouyinEmbed(v.vid);
          return {
            id: `dy-vid:${v.vid}`,
            platform: "douyin" as const,
            videoId: v.vid,
            title: (check.title || v.title).slice(0, 140),
            author: "抖音热门精选",
            cover: toHttps(v.cover),
            url: v.url,
            embedUrl: check.ok ? check.embedUrl : null,
            playable: check.ok,
            playCount: null,
            likeCount: null,
            hotValue: null,
            videoCount: null,
            durationSec: null,
            category: "抖音精选",
            desc: check.ok ? "已通过抖音开放平台官方播放器校验，可直接站内播放。" : "未通过嵌入校验，可到抖音原站观看。",
            publishedAt: null,
          } satisfies HotVideoItem;
        }),
      );

      return {
        items: verified,
        note: `已同步 ${verified.length} 条抖音精选，其中 ${verified.filter((v) => v.playable).length} 条可站内播放。`,
      };
    } finally {
      if (ws.readyState === WebSocket.OPEN) {
        await send("Page.navigate", { url: "about:blank" }).catch(() => {});
      }
      ws.close();
    }
  } catch {
    return {
      items: [],
      note: "当前展示抖音实时热榜；如需解锁抖音精选视频站内直播，请先点「在浏览器登录抖音」扫码一次，或直接粘贴任意抖音链接播放。",
    };
  }
}

export async function refreshHotVideos(includeChromeDouyin = false): Promise<HotVideosPayload> {
  const [bilibili, dyHot] = await Promise.all([fetchBilibiliHot(12), fetchDouyinHotBoard(12)]);
  let douyin: HotVideoItem[] = [];
  let douyinNote =
    "已加载抖音官方实时热榜（点击可直达抖音视频合集）。如需抖音单条视频站内直播，可点「在浏览器登录抖音」扫码一次，或在上方粘贴任意抖音视频链接播放。";

  if (includeChromeDouyin) {
    const chromeRes = await tryFetchDouyinPlayableFromLocalChrome(10);
    if (chromeRes.items.length > 0) {
      douyin = [...chromeRes.items, ...dyHot.slice(0, Math.max(0, 10 - chromeRes.items.length))];
      douyinNote = chromeRes.note;
    } else {
      douyin = dyHot;
      douyinNote = chromeRes.note;
    }
  } else {
    // Preserve previously fetched playable Douyin videos if still cached alongside fresh hot board
    const prev = loadCache();
    const prevPlayable = prev.douyin.filter((v) => v.playable);
    if (prevPlayable.length > 0) {
      douyin = [...prevPlayable.slice(0, 10), ...dyHot.slice(0, 6)];
      douyinNote = `已保留 ${prevPlayable.length} 条可站内播放的抖音精选视频，并更新实时热榜。`;
    } else {
      douyin = dyHot;
    }
  }

  const payload: HotVideosPayload = {
    updatedAt: new Date().toISOString(),
    bilibili,
    douyin,
    douyinPlayableCount: douyin.filter((v) => v.playable).length,
    douyinNote,
  };
  saveCache(payload);
  return payload;
}

/**
 * Opens visible Chrome window on Douyin so the user can manually scan QR code once.
 * Never automates login or solves CAPTCHAs.
 */
export async function openDouyinLoginWindow(): Promise<{ ok: boolean; message: string }> {
  if (portConflict) return { ok: false, message: portConflictNote };
  fs.mkdirSync(CHROME_PROFILE_DIR, { recursive: true });
  try {
    const res = await fetch(`http://127.0.0.1:${CHROME_DEBUG_PORT}/json/list`, {
      signal: AbortSignal.timeout(1200),
    });
    if (res.ok) {
      const tabs = (await res.json()) as { type: string; webSocketDebuggerUrl?: string }[];
      const page = tabs.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page?.webSocketDebuggerUrl) {
        try {
          const { ws, send } = await connectDouyinPage(page.webSocketDebuggerUrl);
          try {
            const result = await send("Page.navigate", { url: "https://www.douyin.com/discover" });
            if (result.errorText) throw new Error(String(result.errorText));
          } finally {
            ws.close();
          }
        } catch (error) {
          return { ok: false, message: error instanceof Error ? error.message : "打开抖音页面失败" };
        }
        await execFileAsync("osascript", [
          "-e",
          'tell application "Google Chrome" to activate',
        ]).catch(() => {});
        return {
          ok: true,
          message: "已在 Chrome 打开抖音精选页，请手动扫码登录后回到本页点击「同步抖音可播视频」。",
        };
      }
    }
  } catch {
    /* spawn fresh */
  }

  if (!fs.existsSync(CHROME_BIN)) {
    return { ok: false, message: "未在本机找到 Google Chrome。" };
  }
  const child = execFile(
    CHROME_BIN,
    [
      `--user-data-dir=${CHROME_PROFILE_DIR}`,
      `--remote-debugging-port=${CHROME_DEBUG_PORT}`,
      "--no-first-run",
      "--no-default-browser-check",
      "https://www.douyin.com/discover",
    ],
    () => {},
  );
  child.unref();
  return {
    ok: true,
    message: "已打开独立 Chrome 窗口加载抖音，请手动扫码登录后回到本页点击「同步抖音可播视频」。",
  };
}

const shortLinkHosts = new Set(["b23.tv", "v.douyin.com", "www.iesdouyin.com", "iesdouyin.com"]);

/**
 * Resolves any user-pasted Bilibili or Douyin link/ID into a verified in-page embeddable player.
 */
export async function resolveVideoUrl(rawInput: string): Promise<HotVideoItem> {
  const text = rawInput.trim();
  if (!text) throw new Error("请粘贴 B站或抖音视频链接 / BV号 / 视频ID");

  // Extract URL if pasted with surrounding share text (e.g. "复制打开抖音...")
  const urlMatch = text.match(/https?:\/\/[a-z0-9._~:/?#@!$&*+,;=%-]+/i);
  let targetUrl = urlMatch?.[0].replace(/[.,;:!?]+$/, "") ?? "";

  // 只请求白名单短链，最终视频页仅在本地提取 ID。
  if (targetUrl) {
    try {
      let url = new URL(targetUrl);
      const signal = AbortSignal.timeout(7000);
      for (let hop = 0; hop < 5 && shortLinkHosts.has(url.hostname); hop++) {
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) break;
        const response = await fetch(url, {
          headers: { "User-Agent": UA },
          redirect: "manual",
          signal,
        }).catch(() => null);
        const location = response?.headers.get("location");
        if (!response || response.status < 300 || response.status >= 400 || !location) break;
        url = new URL(location, url);
        targetUrl = url.href;
      }
    } catch {
      // 链接或重定向地址无效时，仍从分享原文提取视频 ID。
      targetUrl = text;
    }
  }

  // 1. Bilibili BV ID
  const bvMatch = (targetUrl || text).match(/\b(BV[0-9A-Za-z]{10})\b/);
  if (bvMatch) {
    const bvid = bvMatch[1]!;
    let title = `B站视频 ${bvid}`;
    let author = "B站 UP 主";
    let cover = "";
    let desc = "";
    let playCount: number | null = null;
    let likeCount: number | null = null;
    let durationSec: number | null = null;
    let publishedAt: string | null = null;
    let category = "B站视频";
    try {
      const r = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, {
        headers: { "User-Agent": UA, Referer: "https://www.bilibili.com/" },
        signal: AbortSignal.timeout(6000),
      });
      const j = (await r.json()) as {
        code?: number;
        data?: {
          title?: string;
          pic?: string;
          desc?: string;
          tname?: string;
          duration?: number;
          pubdate?: number;
          owner?: { name?: string };
          stat?: { view?: number; like?: number };
        };
      };
      if (j.code === 0 && j.data) {
        title = j.data.title || title;
        author = j.data.owner?.name || author;
        cover = toHttps(j.data.pic || "");
        desc = (j.data.desc || "").slice(0, 180);
        playCount = j.data.stat?.view ?? null;
        likeCount = j.data.stat?.like ?? null;
        durationSec = j.data.duration ?? null;
        publishedAt = j.data.pubdate ? new Date(j.data.pubdate * 1000).toISOString() : null;
        category = j.data.tname || category;
      }
    } catch {
      /* metadata optional */
    }
    return {
      id: `bili:${bvid}`,
      platform: "bilibili",
      videoId: bvid,
      title,
      author,
      cover,
      url: `https://www.bilibili.com/video/${bvid}`,
      embedUrl: `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvid)}&autoplay=1&high_quality=1&danmaku=0`,
      playable: true,
      playCount,
      likeCount,
      hotValue: null,
      videoCount: null,
      durationSec,
      category,
      desc,
      publishedAt,
    };
  }

  // 2. Douyin video ID (15-22 digits from URL or raw input)
  const dyMatch =
    targetUrl.match(/\/(?:video|note)\/(\d{15,22})/) ||
    targetUrl.match(/[?&]modal_id=(\d{15,22})/) ||
    text.match(/\b(\d{18,21})\b/);
  if (dyMatch) {
    const vid = dyMatch[1]!;
    const check = await verifyDouyinEmbed(vid);
    return {
      id: `dy-vid:${vid}`,
      platform: "douyin",
      videoId: vid,
      title: check.title || `抖音视频 ${vid}`,
      author: "抖音创作者",
      cover: "",
      url: `https://www.douyin.com/video/${vid}`,
      embedUrl: check.ok ? check.embedUrl : null,
      playable: check.ok,
      playCount: null,
      likeCount: null,
      hotValue: null,
      videoCount: null,
      durationSec: null,
      category: "抖音视频",
      desc: check.ok ? "已通过抖音开放平台官方接口校验，支持站内直接播放。" : "未通过嵌入校验，可到抖音原站观看。",
      publishedAt: null,
    };
  }

  throw new Error("未能识别出 B站 BV号 或 抖音视频链接，请粘贴如 bilibili.com/video/BV... 或 douyin.com/video/...");
}
