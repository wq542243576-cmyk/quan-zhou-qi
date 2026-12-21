import { z } from "zod";
import { get, put } from "../db";
import { complete, benefit } from "./llm";

export const refreshSchema = z.object({
  status: z.enum(["idle", "running", "done", "failed"]),
  message: z.string(),
  updatedAt: z.string().nullable(),
});
type State = z.infer<typeof refreshSchema>;
const active = new Set<string>();
function update(period: string, status: State["status"], message: string) {
  put("refresh_state:" + period, JSON.stringify({ status, message, updatedAt: new Date().toISOString() }));
}
export function status(period: string): State {
  const saved = get("refresh_state:" + period);
  if (!saved) return { status: "idle", message: "", updatedAt: null };
  let state: State;
  try {
    state = refreshSchema.parse(JSON.parse(saved));
  } catch {
    return { status: "idle", message: "", updatedAt: null };
  }
  if (state.status === "running" && !active.has(period))
    return { ...state, status: "failed", message: "服务重启，采集中断" };
  return state;
}
type Progress = (message: string) => void;
export function refresh(period: string, task: (progress: Progress) => Promise<{ itemCount: number }>) {
  if (active.has(period)) return { ok: true, message: "正在采集" };
  active.add(period);
  const progress: Progress = (msg) => update(period, "running", msg);
  progress("正在连接公开数据源");
  void task(progress)
    .then((r) => update(period, "done", `采集完成，共 ${r.itemCount} 条`))
    .catch((e) =>
      update(period, "failed", e instanceof Error && e.message ? e.message : String(e || "采集失败")),
    )
    .finally(() => active.delete(period));
  return { ok: true, message: "采集已启动" };
}

type Item = {
  module: "github" | "showhn" | "hotspot" | "ai" | "deals";
  title: string;
  summary: string;
  detail: string;
  publishedAt: string | null;
  sources: { name: string; url: string }[];
  meta: Record<string, string | number>;
  rank?: number;
  kind?: "top" | "pick";
  _score?: number;
  _branch?: string;
  _topics?: string[];
  _homepage?: string;
  _license?: string;
  _forks?: number;
  _openIssues?: number;
  _pickCandidate?: boolean;
  _liveBoard?: boolean;
};

function item(
  module: Item["module"],
  name: string,
  url: string,
  title: string,
  date: string | number | null,
  summary = "",
  meta: Item["meta"] = {},
): Item {
  let publishedAt: string | null = null;
  if (date !== null && date !== "") {
    const parsed = new Date(date);
    if (!Number.isNaN(parsed.getTime())) publishedAt = parsed.toISOString();
  }
  return {
    module,
    sources: [{ name, url }],
    title: title.trim().slice(0, 300),
    publishedAt,
    summary: (summary || "").slice(0, 800),
    detail: "",
    meta,
  };
}

export function decodeHtml(str: string): string {
  return str
    // Protect literal comparisons and generic parameters before stripping markup.
    .replace(/<(?=\s|[A-Z]>)/g, "&lt;")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&#x2F;/g, "/")
    .replace(/&nbsp;/g, " ")
    .replace(/<\/?(?:p|div|span|br|a|img|ul|ol|li|strong|em|b|i|h[1-6]|blockquote|table|tr|td|pre|code|hr)\b[^>]*>/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const zhCache = new Map<string, string>();
function hasEnoughChinese(s: string) {
  const cn = (s.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  return cn >= 4 && cn / Math.max(1, s.replace(/\s+/g, "").length) >= 0.25;
}
export async function toChinese(text: string): Promise<string> {
  const clean = text.replace(/\s+/g, " ").trim().slice(0, 600);
  if (!clean || hasEnoughChinese(clean)) return clean;
  const cached = zhCache.get(clean);
  if (cached) return cached;
  try {
    const res = await fetch(
      "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q=" +
        encodeURIComponent(clean),
      { signal: AbortSignal.timeout(4500) },
    );
    if (!res.ok) return clean;
    const data = (await res.json()) as [[string, string][]];
    const translated = (data?.[0] ?? [])
      .map((seg) => seg?.[0] ?? "")
      .join("")
      .trim();
    if (translated) {
      zhCache.set(clean, translated);
      return translated;
    }
  } catch {
    /* fallback to original text */
  }
  return clean;
}

async function request(url: string, headers: Record<string, string> = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw Error(String(res.status));
  return res;
}

async function fetchReadmeUsage(
  fullName: string,
  branch: string,
): Promise<{ intro: string; commands: string[] }> {
  const branches = [...new Set([branch || "main", "main", "master"])];
  let md = "";
  for (const b of branches) {
    try {
      const res = await fetch(`https://raw.githubusercontent.com/${fullName}/${b}/README.md`, {
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        md = (await res.text()).slice(0, 12000);
        break;
      }
    } catch {
      /* next branch */
    }
  }
  if (!md) return { intro: "", commands: [] };

  const cmdRe =
    /^(?:\$\s*)?(?:npm\s+(?:i|install|run|exec)|pnpm\s+(?:add|i|install|dlx|dev)|yarn\s+add|npx\s+|bun\s+(?:add|x|install)|pip3?\s+install|uv\s+(?:pip|tool|run|add)|pipx\s+install|cargo\s+(?:install|add|run)|brew\s+install|go\s+(?:install|get|run)|docker\s+(?:run|compose|pull)|git\s+clone|curl\s+-[a-zA-Z]*\s+https?:|python3?\s+[\w./-]+|make\b|\.\/[\w.-]+)/i;
  const commands: string[] = [];
  for (const m of md.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
    const block = m[1] ?? "";
    for (const rawLine of block.split("\n")) {
      const line = rawLine.trim().replace(/^\$\s*/, "");
      if (!line || line.startsWith("#") || line.length > 140) continue;
      if (cmdRe.test(line) && !commands.includes(line)) {
        commands.push(line);
        if (commands.length >= 2) break;
      }
    }
    if (commands.length >= 2) break;
  }

  const stripped = md
    .replace(/```[\s\S]*?```/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  const intro =
    stripped
      .split(/\n{2,}/)
      .map((p) => p.replace(/\s+/g, " ").trim())
      .find(
        (p) =>
          p.length >= 30 &&
          p.length <= 500 &&
          !/^[#|>*-]/.test(p) &&
          !/\[!|\]\[|https?:\/\/|shields\.io/i.test(p) &&
          !/^(?:license|contributing|table of contents|sponsors?)/i.test(p),
      ) ?? "";

  return { intro: intro.slice(0, 320), commands };
}

async function fetchPageDescription(url: string): Promise<string> {
  if (!/^https?:\/\//i.test(url)) return "";
  try {
    const gh = url.match(/^https?:\/\/github\.com\/([^/?#]+\/[^/?#]+)(?:\/|$)/i);
    if (gh) {
      const { intro } = await fetchReadmeUsage(gh[1]!, "main");
      if (intro) return intro;
    }
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; PeriodDashboard/1.0)" },
      signal: AbortSignal.timeout(3800),
    });
    if (!res.ok) return "";
    const ctype = res.headers.get("content-type") || "";
    if (!ctype.includes("html") && !ctype.includes("text")) return "";
    const html = (await res.text()).slice(0, 40000);
    const metaDesc =
      html.match(
        /<meta[^>]+(?:name|property)=["'](?:og:description|twitter:description|description)["'][^>]+content=["']([^"']{15,500})["']/i,
      )?.[1] ||
      html.match(
        /<meta[^>]+content=["']([^"']{15,500})["'][^>]+(?:name|property)=["'](?:og:description|twitter:description|description)["']/i,
      )?.[1];
    if (metaDesc) return decodeHtml(metaDesc).slice(0, 360);
    for (const m of html.matchAll(/<p\b[^>]*>([\s\S]{30,600}?)<\/p>/gi)) {
      const txt = decodeHtml(m[1] || "");
      if (txt.length >= 30 && !/cookie|javascript|sign in|subscribe|privacy policy/i.test(txt)) {
        return txt.slice(0, 360);
      }
    }
  } catch {
    /* ignore */
  }
  return "";
}

/* ---------- Sources ---------- */

function githubDomain(text: string) {
  return /\b(ai|agent|llm|mcp|gpt|claude|gemini|rag|diffusion|model|openai|anthropic|embedding|whisper|vlm)\b|大模型|智能体/i.test(
    text,
  )
    ? "AI / Agent"
    : /\b(cli|terminal|tui|shell|editor|ide|devtool|sdk|workflow|automat|debug|lint|test|git|mcp|plugin)\b|效率|终端|自动化/i.test(
          text,
        )
      ? "开发者效率 / CLI"
      : /\b(react|next|vue|svelte|web|app|ui|css|tailwind|browser|desktop|electron|tauri|ios|android|mobile|dashboard)\b|前端|应用|界面/i.test(
            text,
          )
        ? "Web / 应用"
        : /\b(kernel|runtime|compiler|db|database|sql|docker|k8s|proxy|network|security|crypto|rust|wasm|server|infra|os)\b|系统|数据库|安全|代理/i.test(
              text,
            )
          ? "系统 / 基础设施"
          : "数据 / 工具";
}

type Period = "daily" | "weekly" | "monthly";

async function githubTrending(since: Period): Promise<Item[]> {
  const html = await (await request(`https://github.com/trending?since=${since}`)).text();
  const rows = html.matchAll(/<article\b[^>]*class=["'][^"']*\bBox-row\b[^"']*["'][^>]*>([\s\S]*?)<\/article>/gi);
  const board: Item[] = [];
  for (const [, body] of rows) {
    if (!body) continue;
    const heading = body.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i)?.[1];
    const repo = heading?.match(/<a\b[^>]*\bhref=["']\/([\w.-]+\/[\w.-]+)["']/i)?.[1];
    if (!repo) continue;
    const desc = decodeHtml(body.match(/<p\b[^>]*class=["']col-9\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? "");
    const language = decodeHtml(body.match(/itemprop=["']programmingLanguage["'][^>]*>([^<]*)</i)?.[1] ?? "");
    const stats = new Map<string, number>();
    for (const [, kind, contents] of body.matchAll(/<a\b[^>]*href=["'][^"']+\/(stargazers|forks)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const number = decodeHtml(contents ?? "").replace(/,/g, "");
      if (kind && /^\d+$/.test(number)) stats.set(kind, Number(number));
    }
    const starsTotal = stats.get("stargazers");
    if (starsTotal == null) continue;
    const forks = stats.get("forks") ?? 0;
    const gain = body.match(/([\d,]+)\s+stars?\s+(?:today|this week|this month)\b/i)?.[1] ?? "0";
    const domain = githubDomain(repo + " " + desc);
    board.push({
      ...item("github", "GitHub Trending", `https://github.com/${repo}`, repo, null, desc, {
        language, starsTotal, forks, starsGain: Number(gain.replace(/,/g, "")), domain, category: domain,
      }),
      _liveBoard: true,
      _forks: forks,
    });
  }
  if (!board.length) throw Error("GitHub 榜单为空");
  return board;
}

async function githubSearch(start: string, isDaily = false) {
  const token = process.env.GITHUB_TOKEN;
  // For daily 24h window in Asia/Shanghai (+08:00), query from start-1d so UTC date boundary doesn't drop recent repos;
  // strict [from, until] filter in collect() enforces exact 24h window.
  let queryStart = start;
  if (isDaily) {
    const d = new Date(`${start}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    queryStart = d.toISOString().slice(0, 10);
  }
  const res = await request(
    "https://api.github.com/search/repositories?q=created:>=" + queryStart + "&sort=stars&order=desc&per_page=40",
    token ? { Authorization: "Bearer " + token } : {},
  );
  const { items } = z
    .object({
      items: z.array(
        z.object({
          html_url: z.url({ protocol: /^https?$/ }),
          full_name: z.string(),
          created_at: z.string(),
          description: z.string().nullable(),
          language: z.string().nullable(),
          stargazers_count: z.number(),
          forks_count: z.number().optional(),
          open_issues_count: z.number().optional(),
          license: z.object({ spdx_id: z.string().nullish(), name: z.string().nullish() }).nullish(),
          default_branch: z.string().optional(),
          topics: z.array(z.string()).optional(),
          homepage: z.string().nullish(),
        }),
      ),
    })
    .parse(await res.json());
  const GH_SPAM_RE =
    /(?:^|\W)18\+|dchai\.in|\b(nsfw|hentai|porn|onlyfans|waifu|9anime|anime-dl|crack|keygen|activator|free.?nitro|crypto.?drainer|airdrop.?bot)\b|girl.?generator|girlfriend.?generator|boyfriend.?generator/i;
  return items
    .filter((r) => !GH_SPAM_RE.test(`${r.full_name} ${r.description ?? ""} ${(r.topics ?? []).join(" ")}`))
    .map((r) => {
    const desc = r.description ?? "";
    const text = `${r.full_name} ${desc} ${(r.topics ?? []).join(" ")}`;
    const domain = githubDomain(text);
    const licenseId =
      r.license?.spdx_id && r.license.spdx_id !== "NOASSERTION"
        ? r.license.spdx_id
        : r.license?.name && r.license.name !== "Other"
          ? r.license.name
          : "";
    return {
      ...item("github", "GitHub", r.html_url, r.full_name, r.created_at, desc, {
        language: r.language || "多语言",
        starsTotal: r.stargazers_count,
        // Repo created inside current window -> period star gain equals current stars (factual).
        starsGain: r.stargazers_count,
        category: domain,
        domain,
        ...(licenseId ? { license: licenseId } : {}),
        ...(typeof r.forks_count === "number" ? { forks: r.forks_count } : {}),
        ...(typeof r.open_issues_count === "number" ? { openIssues: r.open_issues_count } : {}),
      }),
      _branch: r.default_branch || "main",
      _topics: r.topics ?? [],
      _homepage: r.homepage && /^https?:\/\//i.test(r.homepage) ? r.homepage : "",
      _license: licenseId,
      _forks: r.forks_count ?? 0,
      _openIssues: r.open_issues_count ?? 0,
    };
  });
}

async function hn(mode: "ai" | "hotspot" | "showhn", since: number) {
  const params = new URLSearchParams({
    tags: mode === "showhn" ? "show_hn" : mode === "hotspot" ? "front_page" : "story",
    numericFilters: "created_at_i>=" + since,
    hitsPerPage: "100",
  });
  const { hits } = z
    .object({
      hits: z.array(
        z.object({
          title: z.string().nullish(),
          url: z.string().nullish(),
          story_text: z.string().nullish(),
          objectID: z.string(),
          created_at: z.string(),
          points: z.number().catch(0),
          num_comments: z.number().catch(0),
        }),
      ),
    })
    .parse(await (await request("https://hn.algolia.com/api/v1/search?" + params)).json());
  const targetModule: Item["module"] = mode === "showhn" ? "showhn" : "hotspot";
  return hits
    .filter(
      (h) =>
        h.title &&
        (mode !== "ai" ||
          /\b(AI|LLMs?|Claude|Gemini|OpenAI|MCP|GPT|Anthropic|DeepSeek|Mistral|Qwen|Agent|CLI|Codex|pricing|deprecat)\b/i.test(
            h.title,
          )),
    )
    .sort((a, b) => b.points - a.points)
    .map((h) => {
      const hnUrl = "https://news.ycombinator.com/item?id=" + h.objectID;
      const primaryUrl = h.url && /^https?:\/\//i.test(h.url) ? h.url : hnUrl;
      const it = item(
        targetModule,
        primaryUrl === hnUrl ? "Hacker News" : mode === "showhn" ? "产品官网" : "Hacker News",
        primaryUrl,
        h.title!,
        h.created_at,
        h.points + " 点赞",
        {
          points: h.points || 0,
          comments: h.num_comments || 0,
          ...(mode === "ai" ? { category: "科技与AI" } : {}),
        },
      );
      if (primaryUrl !== hnUrl) {
        it.sources.push({ name: "HN 讨论", url: hnUrl });
      }
      if (mode === "showhn" && h.story_text) {
        it.detail = decodeHtml(h.story_text).slice(0, 600);
      }
      return it;
    });
}

const GOSSIP_RE =
  /明星|综艺|绯闻|恋情|离婚|出轨|红毯|热播剧|穿搭|造型|剧组|粉丝互撕|男团|女团|网红吵架|八卦|热恋|官宣恋情|大乐透|双色球|福彩|体彩|开奖号|彩票|竞彩|盘口|足彩推荐/;

async function toutiaoHot() {
  const { data } = z
    .object({
      data: z
        .array(
          z.object({
            Title: z.string(),
            Url: z.string(),
            HotValue: z.string().optional(),
          }),
        )
        .default([]),
    })
    .parse(
      await (
        await request("https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc", {
          "User-Agent": "Mozilla/5.0",
        })
      ).json(),
    );
  return data
    .filter((d) => d.Title && !GOSSIP_RE.test(d.Title))
    .slice(0, 26)
    .map((d) => ({
      // Live hot-board API does not return article publish timestamp -> honestly record null (never fabricate).
      ...item("hotspot", "今日头条", d.Url, d.Title, null, "", {
        hotScore: Number(d.HotValue || 0),
      }),
      _liveBoard: true,
    }));
}

async function baiduBoard(tab: "realtime" | "sports", sourceName: string, presetCat?: string) {
  const raw = (await (
    await request("https://top.baidu.com/api/board?platform=wise&tab=" + tab, {
      "User-Agent": "Mozilla/5.0",
    })
  ).json()) as {
    data?: {
      cards?: {
        content?: {
          content?: { word?: string; desc?: string; url?: string; hotScore?: string }[];
        }[];
      }[];
    };
  };
  const list = raw.data?.cards?.[0]?.content?.[0]?.content ?? [];
  const cap = tab === "sports" ? 16 : 26;
  return list
    .filter((x) => x.word && x.url && !GOSSIP_RE.test(x.word + " " + (x.desc || "")))
    .slice(0, cap)
    .map((x) => ({
      // Live hot-board API does not return article publish timestamp -> honestly record null (never fabricate).
      ...item("hotspot", sourceName, x.url!, x.word!, null, x.desc || "", {
        ...(presetCat ? { category: presetCat } : {}),
        hotScore: Number(x.hotScore || 0),
      }),
      _liveBoard: true,
    }));
}

async function sinaRoll(lid: number, sourceName: string, presetCat: string, num = 18) {
  const raw = (await (
    await request(
      `https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=${lid}&k=&num=${num}&page=1`,
      { "User-Agent": "Mozilla/5.0" },
    )
  ).json()) as {
    result?: {
      data?: { title?: string; intro?: string; ctime?: string | number; url?: string }[];
    };
  };
  const rows = raw.result?.data ?? [];
  return rows
    .filter((x) => x.title && x.url && !GOSSIP_RE.test(x.title + " " + (x.intro || "")))
    .map((x) => {
      const ctimeSec = Number(x.ctime || 0);
      const ts = Number.isFinite(ctimeSec) && ctimeSec > 1_000_000_000 ? ctimeSec * 1000 : null;
      return item("hotspot", sourceName, x.url!, x.title!, ts, decodeHtml(x.intro || "").slice(0, 260), {
        category: presetCat,
      });
    });
}

async function wallstreetcn() {
  const { data } = z
    .object({
      data: z.object({
        items: z
          .array(
            z.object({
              title: z.string().catch(""),
              content_text: z.string().catch(""),
              display_time: z.number(),
              uri: z.string(),
            }),
          )
          .default([]),
      }),
    })
    .parse(
      await (
        await request("https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=global-channel&limit=25", {
          "User-Agent": "Mozilla/5.0",
        })
      ).json(),
    );
  return data.items
    .filter((x) => (x.title || x.content_text) && x.uri)
    .slice(0, 18)
    .map((x) => {
      const text = x.content_text.replace(/\s+/g, " ").trim();
      const title = (x.title || text.split(/[。！？]/)[0] || text).slice(0, 120);
      return item("hotspot", "华尔街见闻", x.uri, title, x.display_time * 1000, text, {
        category: "财经",
      });
    });
}

async function papers() {
  const rows = z
    .array(
      z.object({
        publishedAt: z.string(),
        paper: z.object({ id: z.string(), title: z.string(), summary: z.string().catch("") }),
      }),
    )
    .parse(await (await request("https://huggingface.co/api/daily_papers")).json());
  return rows.map(({ publishedAt, paper }) =>
    item(
      "hotspot",
      "Hugging Face",
      "https://huggingface.co/papers/" + paper.id,
      paper.title,
      publishedAt,
      paper.summary,
      { category: "科技与AI", kind2: "真实可用变更" },
    ),
  );
}

async function v2Node(node: string, module: Item["module"], match?: RegExp) {
  const endpoint = node === "hot" ? "hot.json" : "show.json?node_name=" + encodeURIComponent(node);
  const rows = z
    .array(
      z.object({
        url: z.string(),
        title: z.string(),
        created: z.number(),
        content: z.string().catch(""),
        node: z.object({ title: z.string() }).optional(),
      }),
    )
    .parse(await (await request("https://www.v2ex.com/api/topics/" + endpoint)).json());
  return rows
    .filter((r) => !match || match.test(r.title + " " + r.content))
    .map((r) =>
      item(module, "V2EX", r.url, r.title, r.created * 1000, r.content, {
        ...(module === "deals" ? { category: "云服务促销" } : {}),
      }),
    );
}

async function rss(
  name: string,
  url: string,
  module: Item["module"] = "hotspot",
  match?: RegExp,
  presetCategory?: string,
) {
  const xml = await (await request(url, { "User-Agent": "Mozilla/5.0" })).text();
  return [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].flatMap(([, block]) => {
    const field = (key: string) =>
      decodeHtml(
        block!
          .match(new RegExp("<" + key + ">([\\s\\S]*?)</" + key + ">", "i"))?.[1]
          ?.replace(/<!\[CDATA\[|\]\]>/g, "") || "",
      );
    const date = field("pubDate");
    const title = field("title");
    const desc = field("description");
    if (!title) return [];
    if (match && !match.test(title)) return [];
    return [
      item(module, name, field("link"), title, Date.parse(date) ? date : null, desc, {
        ...(presetCategory ? { category: presetCategory } : {}),
      }),
    ];
  });
}

/* ---------- Strict Deals Filter (Digital / Hardware / Cloud / Subsidy ONLY) ---------- */

const DEAL_DIGITAL_RE =
  /手机|iPhone|iPad|MacBook|Mac\b|电脑|笔记本|平板|显卡|RTX|RX\d|CPU|主板|内存|SSD|硬盘|固态|显示器|键盘|鼠标|外设|耳机|AirPods|音箱|音响|相机|镜头|路由器|NAS|Switch|PS5|掌机|手表|Watch|手环|充电头|充电宝|氮化镓|扩展坞|投影仪|扫地机|电视|家电|云服务器|VPS|服务器|域名|GPU|算力|对象存储|CDN|阿里云|腾讯云|华为云|AWS|Cloudflare|国补|消费补贴|以旧换新|政府补贴/i;
const DEAL_SOFT_AD_OR_GROCERY_RE =
  /软文|推广合作|我做了一款|我做了个|上线了.*App|代充|拼车|发卡|中转站|方便面|挂面|蜜薯|葡萄干|蜂蜜|洗衣液|牙刷|牙膏|猫抓窝|冻干|润唇膏|啤酒|白酒|威士忌|红酒|洋酒|食品饮料|咖啡液|可可粉|发夹|鞋套|桂圆|甘蔗|羽绒服|外套|洁面|护肤|纸巾|垃圾袋|零食|薯片|牛奶|奶茶|卫生纸|袜子|拖鞋/;
const DEAL_TIP_PICK_RE =
  /技巧|攻略|限免|免费|开源|羊毛|省钱|叠加|返利|补贴|以旧换新|白嫖|替代|神工具|冷门|会员|云盘|网盘/;

function extractPriceText(text: string): string {
  const m =
    text.match(/(?:到手价|实付|国补后|折合|仅售|特价|低至|💰|¥|￥)\s*([¥￥$]?\d+(?:\.\d+)?(?:\s*元)?)/) ||
    text.match(/(\d+(?:\.\d+)?)\s*元/) ||
    text.match(/(\$\d+(?:\.\d+)?)/);
  if (!m) return "";
  const v = m[1]!;
  return /^[¥￥$]/.test(v) ? v : `¥${v.replace(/元$/, "")}`;
}

const calendarDate = z.iso.date();
function extractIsoDate(text: string) {
  const date = text.match(/\b(\d{4}-\d{2}-\d{2})\b/)?.[1];
  return date && calendarDate.safeParse(date).success ? date : null;
}

function activityHours(text: string) {
  const pattern = /(?<!\d)(\d{1,2})点(?=\s*(?:场|开抢|秒杀|限时|截止|发放|领取))|(?:开抢|秒杀|限时|截止|发放|领取)(?:时间)?[：:\s]*(?:今日|今天)?(\d{1,2})点/g;
  return [...text.matchAll(pattern)].map((m) => Number(m[1] ?? m[2])).filter((h) => h <= 23);
}

function extractDeadlineText(text: string): string {
  const iso = extractIsoDate(text);
  if (iso) return iso;
  const cnDate = text.match(/(\d{1,2}月\d{1,2}日(?:前|截止)?)/)?.[1];
  if (cnDate) return cnDate;
  const hour = activityHours(text)[0];
  if (hour !== undefined) return `今日 ${hour}点`;
  if (/今日截止|今天截止|今晚截止|今日限时|24小时内|限今天/.test(text)) return "今日 23:59";
  return "";
}

async function xianbaoCoupons(): Promise<Item[]> {
  const rows = z
    .array(
      z.object({
        id: z.number(),
        title: z.string(),
        content: z.string().catch(""),
        content_html: z.string().catch(""),
        shijianchuo: z.number().optional(),
        price: z.union([z.number(), z.string()]).nullish(),
        catename: z.string().catch(""),
        catename_v2: z.string().catch(""),
        cate_label: z.string().catch(""),
        url: z.string().catch(""),
      }),
    )
    .parse(
      await (
        await request("https://new.xianbao.fun/plus/json/push.json", {
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        })
      ).json(),
    );

  return rows
    .filter((r) => {
      if (!r.title || !r.url.trim()) return false;
      const full = `${r.title} ${r.catename} ${r.cate_label} ${r.content}`;
      if (DEAL_SOFT_AD_OR_GROCERY_RE.test(full) && !DEAL_DIGITAL_RE.test(r.title)) return false;
      return DEAL_DIGITAL_RE.test(full) || /数码|电脑|手机|外设|家电|补贴|消费券/.test(r.catename + " " + r.cate_label);
    })
    .flatMap((r) => {
      try {
        const url = new URL(r.url, "https://new.xianbao.fun");
        return url.protocol === "http:" || url.protocol === "https:" ? [{ ...r, url: url.href }] : [];
      } catch {
        return [];
      }
    })
    .slice(0, 12)
    .map((r) => {
      const catText = `${r.catename} ${r.catename_v2} ${r.content}`;
      const isTb = /淘宝|天猫|猫超|m\.tb\.cn|s\.tb\.cn/i.test(catText);
      const isJd = /京东|jd\.com|u\.jd\.com/i.test(catText);
      const isSubsidy = /国补|消费补贴|以旧换新|消费券/.test(r.title + " " + r.content);
      const category = isSubsidy ? "国补/消费补贴" : isTb ? "淘宝数码券" : isJd ? "京东数码券" : "数码/硬件低价";
      const srcName = isTb ? "淘宝/天猫券" : isJd ? "京东券" : "电商优惠券";

      const directLink =
        r.content_html.match(/href="(https?:\/\/(?:m\.tb\.cn|s\.tb\.cn|u\.jd\.com|item\.jd\.com)[^"]+)"/i)?.[1] ||
        r.content.match(/https?:\/\/(?:m\.tb\.cn|s\.tb\.cn|u\.jd\.com|item\.jd\.com)[^\s<"]+/i)?.[0] ||
        "";
      const detailUrl = r.url;
      const tkl = r.content_html.match(/data-tkl="([^"]+)"/)?.[1]?.trim() || "";
      const priceNum = typeof r.price === "number" ? r.price : r.price ? Number(r.price) : NaN;
      const priceText =
        Number.isFinite(priceNum) && priceNum > 0 ? `¥${priceNum}` : extractPriceText(r.title + " " + r.content);
      const cleanContent = decodeHtml(r.content || r.content_html).slice(0, 280);
      const deadline = extractDeadlineText(r.title + " " + cleanContent);

      const meta: Record<string, string | number> = {
        category,
        ...(priceText ? { price: priceText } : {}),
        ...(deadline ? { deadline } : {}),
        ...(tkl ? { couponCode: tkl } : {}),
      };
      const it = item(
        "deals",
        srcName,
        directLink || detailUrl,
        r.title,
        r.shijianchuo ? r.shijianchuo * 1000 : null,
        cleanContent ? `低价/领券要点：${cleanContent}` : `${srcName}数码硬件低价机会，详见原链接。`,
        meta,
      );
      if (directLink && directLink !== detailUrl) it.sources.push({ name: "线报详情", url: detailUrl });
      it.detail = [
        tkl ? `淘口令：${tkl}（复制后打开淘宝/天猫 App 领券）` : "",
        deadline ? `窗口期：${deadline}，建议核对实时券后价再下单` : "适用场景：刚需数码/外设换新，下单前核对店铺保修与价保",
      ]
        .filter(Boolean)
        .join("\n");
      it._score = 72 + (isSubsidy ? 15 : 0) + (priceText ? 8 : 0) + (deadline ? 8 : 0);
      return it;
    });
}

function curateDeals(rawDeals: Item[]): { top: Item[]; picks: Item[] } {
  const topCandidates: Item[] = [];
  const pickCandidates: Item[] = [];
  const seen = new Set<string>();

  for (const d of rawDeals) {
    const url = d.sources[0]?.url || "";
    if (!url || seen.has(url)) continue;
    seen.add(url);

    const text = `${d.title} ${d.summary}`;
    // Reject grey-market / grocery / soft ads / self-promo
    if (DEAL_SOFT_AD_OR_GROCERY_RE.test(text)) continue;
    if (d.sources[0]?.name === "V2EX" && !/折|降价|优惠|免费|立减|低价|补贴|国补|\d+\s*(?:元|刀|\$|¥|￥)|促销|特价|原生\s*IP/i.test(text)) continue;

    const price = typeof d.meta.price === "string" && d.meta.price ? d.meta.price : extractPriceText(text);
    const deadline =
      typeof d.meta.deadline === "string" && d.meta.deadline ? d.meta.deadline : extractDeadlineText(text);
    if (price) d.meta.price = price;
    if (deadline) d.meta.deadline = deadline;

    const isSubsidy = /国补|消费补贴|以旧换新|政府补贴/.test(text);
    const isCloud = /云服务器|VPS|服务器|域名|GPU|算力|对象存储|CDN|阿里云|腾讯云|华为云|AWS|Cloudflare|DeepSeek/i.test(
      text,
    );
    const isDigital = DEAL_DIGITAL_RE.test(text);
    const isTipOrFreeTool =
      d.sources[0]?.name === "小众软件" ||
      (!isDigital && DEAL_TIP_PICK_RE.test(text)) ||
      /技巧|攻略|限免|省钱/.test(d.title);

    if (!d.meta.category) {
      d.meta.category = isSubsidy
        ? "国补/消费补贴"
        : isCloud
          ? "云服务促销"
          : isDigital
            ? "数码/硬件低价"
            : "省钱技巧/冷门好物";
    }

    if (isDigital || isSubsidy || isCloud) {
      d._score =
        (d._score ?? 50) +
        (isSubsidy ? 25 : 0) +
        (isCloud ? 15 : 0) +
        (price ? 10 : 0) +
        (deadline ? 12 : 0) +
        (/史低|直降|立减|折|优惠券/.test(text) ? 10 : 0);
      if (!d.detail) {
        d.detail = `适合场景：${
          isSubsidy
            ? "近期有换新刚需可优先叠加国补/以旧换新窗口"
            : isCloud
              ? "适合自建服务/测试环境低成本上云，注意核对续费原价与带宽限制"
              : "适合近期刚需数码/外设采购，下单前比对历史低价与保修渠道"
        }${deadline ? `；截止参考：${deadline}` : ""}。`;
      }
      topCandidates.push(d);
    } else if (isTipOrFreeTool) {
      d.meta.category = "省钱技巧/冷门好物";
      d.detail =
        d.detail ||
        `省钱/冷门看点：${d.summary.slice(0, 140) || d.title}。适合想低成本替代付费软件或挖掘隐藏优惠的用户。`;
      d._score = 60 + (/限免|免费|攻略|技巧/.test(text) ? 15 : 0);
      pickCandidates.push(d);
    }
  }

  topCandidates.sort((a, b) => (b._score ?? 0) - (a._score ?? 0));
  const top = topCandidates.slice(0, 10).map((it, idx) => ({ ...it, kind: "top" as const, rank: idx + 1 }));

  // If fewer than 3 picks, promote extra tip-oriented items from remaining candidates
  const topUrls = new Set(top.map((i) => i.sources[0]!.url));
  const extraPicks = topCandidates
    .filter((i) => !topUrls.has(i.sources[0]!.url) && DEAL_TIP_PICK_RE.test(i.title + " " + i.summary))
    .map((i) => ({ ...i, meta: { ...i.meta, category: "省钱技巧/冷门好物" } }));
  const picks = [...pickCandidates, ...extraPicks]
    .filter((i) => !topUrls.has(i.sources[0]!.url))
    .sort((a, b) => (b._score ?? 0) - (a._score ?? 0))
    .slice(0, 5)
    .map((it, idx) => ({ ...it, kind: "pick" as const, rank: idx + 1 }));

  return { top, picks };
}

/* ---------- Hotspot + AI Real Changes (Value-First, Multi-Source Merge) ---------- */

const AI_REAL_CHANGE_RE =
  /\b(release\w*|v\d+\.\d+|open.?source|pricing|price cut|deprecat\w*|API|SDK|CLI|MCP|Codex|Claude Code|weights|benchmark|available now|launch\w*)\b|开源|发布|上线|调价|降价|弃用|新版本|工具链|论文|实测/i;
const AI_PR_FLUFF_RE =
  /\b(vision|roadmap|rumor|talks to raise|reportedly|teases?|could|might|plans to|valuation|funding talks)\b|传闻|据悉|计划|愿景|画饼|展望|预告|或将|据称|融资传闻/i;

function classifyHotspot(text: string, src: string, preset?: string): {
  category: string;
  isAi: boolean;
  kind2?: "真实可用变更" | "官方宣传";
  baseSignal: string;
  audience: string;
} {
  if (
    preset === "游戏" ||
    src === "机核" ||
    src === "IGN中国" ||
    src === "游研社" ||
    src === "触乐" ||
    /\b(Steam|Switch|PS5|PS4|Xbox|DLC|TGA|RPG|FPS|MMO|GTA|Nintendo|Capcom|PlayStation|Epic Games)\b|电竞|游戏|任天堂|卡普空|暴雪(?:娱乐|游戏|战网|国服|嘉年华)|米哈游|腾讯游戏|索尼克|魔兽|战锤|原神|黑神话|宝可梦|艾尔登|英雄联盟|王者荣耀|单机|主机游戏|掌机/i.test(
      text,
    )
  ) {
    return {
      category: "游戏",
      isAi: false,
      baseSignal: "主机/PC/手游新作发售、版本更新与游戏行业动态",
      audience: "游戏玩家、主机/Steam 爱好者与二次元/电竞关注者",
    };
  }
  if (
    preset === "文体资讯" ||
    src === "百度体育" ||
    src === "中新网体育" ||
    src === "中新网文化" ||
    src === "豆瓣影评" ||
    /\b(NBA|CBA|FIFA|UEFA|WTA|ATP|F1)\b|电影|影评|票房|体育|足球|篮球|冬奥|奥运|斯诺克|羽毛球|乒乓球|网球|戏曲|非遗|博物馆|文化|音乐节|演唱会|文学|书展/i.test(
      text,
    )
  ) {
    return {
      category: "文体资讯",
      isAi: false,
      baseSignal: "体育赛事焦点与影视文化艺术动态",
      audience: "关注赛事、院线影视与公共文化动态的读者",
    };
  }
  if (
    preset === "科技与AI" ||
    src === "Hugging Face" ||
    src === "新浪科技" ||
    /\b(AI|LLMs?|GPT|Claude|Gemini|OpenAI|Anthropic|DeepSeek|Mistral|Llama|Qwen|Gemma|Perplexity|MCP|Agent|CLI|GitHub|Linux|Rust|Python|Node|Docker|Electron|WebAssembly|Open.?Source|Apple|NVIDIA|AMD|Intel|Android|iOS|芯片|大模型|智能体|算力|开源|编译器|数据库|安全漏洞|攻破|微信|安卓|1Password|Keycloak|CVE-)\b/i.test(
      text,
    )
  ) {
    const isAiModelTool =
      src === "Hugging Face" ||
      /\b(AI|LLMs?|GPT|Claude|Gemini|OpenAI|Anthropic|DeepSeek|Mistral|Llama|Qwen|MCP|Agent|Codex|CLI|模型|大模型|智能体|算力|论文)\b/i.test(
        text,
      );
    const kind2: "真实可用变更" | "官方宣传" | undefined = isAiModelTool
      ? AI_PR_FLUFF_RE.test(text) && !AI_REAL_CHANGE_RE.test(text)
        ? "官方宣传"
        : "真实可用变更"
      : undefined;
    return {
      category: "科技与AI",
      isAi: isAiModelTool,
      kind2,
      baseSignal: isAiModelTool ? "AI 模型与工具链真实演进" : "硬核技术、开源生态与安全进展",
      audience: "开发者、AI 工具重度用户与科技从业者",
    };
  }
  if (
    preset === "财经" ||
    src === "华尔街见闻" ||
    src === "新浪财经" ||
    /\b(IPO|earnings|stock|valuation|revenue|tariff|Fed|inflation|A股|沪指|创业板|恒生|指数|板块|跌停|涨停|汇率|美元|央行|美联储|降息|通胀|利率|融资|财报|股价|市值|并购|裁员|经济)\b/i.test(
      text,
    )
  ) {
    return {
      category: "财经",
      isAi: false,
      baseSignal: "资本市场波动、行业景气度与宏观政策预期",
      audience: "关注资产配置、行业周期与职场/商业动向的读者",
    };
  }
  if (
    preset === "国际" ||
    src === "中新网国际" ||
    src === "新浪国际" ||
    src === "Hacker News" ||
    /\b(US|EU|Europe|Canada|UK|Japan|Korea|Russia|Ukraine|Middle East|UN|NATO|Trump|Biden|Bill\s+C-\d+|中美|美国|欧盟|欧洲|日本|韩国|俄罗斯|外交|制裁|关税|国际|全球|海外)\b/i.test(
      text,
    )
  ) {
    return {
      category: "国际",
      isAi: false,
      baseSignal: "国际格局、海外立法与跨境经贸政策动态",
      audience: "关注全球宏观环境与海外监管变化的读者",
    };
  }
  if (
    preset === "社会民生" ||
    src === "中新网社会" ||
    /预警|暴雪|寒潮|高温|教育|高校|医院|医保|社保|养老|房贷|就业|外卖|快递|消费|交通|地铁|高铁|安全|食品安全|店员|民生|春运|公积金|物价|校园|民警|消防/i.test(
      text,
    )
  ) {
    return {
      category: "社会民生",
      isAi: false,
      baseSignal: "直接关系日常出行、公共服务与消费权益的民生议题",
      audience: "普通市民与关注生活切身影响的读者",
    };
  }
  return {
    category: "国内",
    isAi: false,
    baseSignal: "国内政策进展、产业动向与公共关注焦点",
    audience: "关注国内宏观与公共议题的读者",
  };
}

function inferVerifyStatus(text: string, src: string, multiSource: boolean): "已确认" | "仍在发展" | "待核实" {
  if (/传闻|据悉|爆料|网传|疑似|或将|据称|unconfirmed|rumor/i.test(text)) return "待核实";
  if (/回应|调查中|正在|转跌|走低|午后|预警|发酵|持续|推进|拟|计划/i.test(text)) return "仍在发展";
  if (
    multiSource ||
    src === "华尔街见闻" ||
    src === "Hugging Face" ||
    src === "36氪" ||
    src === "IT之家" ||
    src === "少数派" ||
    src === "机核" ||
    src === "IGN中国" ||
    src === "游研社" ||
    src === "触乐" ||
    src.startsWith("新浪") ||
    src.startsWith("中新网")
  ) {
    return "已确认";
  }
  if (src === "V2EX") return "待核实";
  return "仍在发展";
}

function eventTokens(title: string): string[] {
  const clean = title
    .replace(/（[^）]*）|\([^)]*\)/g, "")
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, " ")
    .toLowerCase();
  const zhChunks = clean.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  const bigrams: string[] = [];
  for (const c of zhChunks) {
    for (let i = 0; i <= c.length - 2; i++) bigrams.push(c.slice(i, i + 2));
  }
  const enWords = (clean.match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !["the", "and", "for", "with"].includes(w));
  return [...new Set([...bigrams, ...enWords])];
}

function titlesOverlap(a: string, b: string): boolean {
  const ta = eventTokens(a);
  const tb = new Set(eventTokens(b));
  if (ta.length < 3 || tb.size < 3) return false;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / Math.min(ta.length, tb.size) >= 0.48;
}

function mergeMultiSourceHotspots(raw: Item[]): Item[] {
  const merged: Item[] = [];
  for (const cur of raw) {
    const hit = merged.find(
      (m) => m.sources[0]!.url === cur.sources[0]!.url || titlesOverlap(m.title, cur.title),
    );
    if (hit) {
      if (!hit.sources.some((s) => s.url === cur.sources[0]!.url) && hit.sources.length < 4) {
        hit.sources.push(cur.sources[0]!);
      }
      if (!hit.summary && cur.summary) hit.summary = cur.summary;
      hit._score = (hit._score ?? 50) + 18;
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

async function curateAndEnrichHotspots(rawNews: Item[]): Promise<{ top: Item[]; picks: Item[]; newsTrend: string }> {
  const deduped = mergeMultiSourceHotspots(rawNews);

  // Score every candidate on usefulness + urgency + real change + cross-source confirmation
  for (const n of deduped) {
    const src = n.sources[0]?.name || "公开源";
    const preset = typeof n.meta.category === "string" ? n.meta.category : undefined;
    const text = `${n.title} ${n.summary}`;
    const info = classifyHotspot(text, src, preset);
    const verify = inferVerifyStatus(text, src, n.sources.length > 1);
    n.meta.category = info.category;
    n.meta.verifyStatus = verify;
    if (info.kind2) n.meta.kind2 = info.kind2;

    const points = typeof n.meta.points === "number" ? n.meta.points : 0;
    const hotVal = typeof n.meta.hotScore === "number" ? n.meta.hotScore : 0;

    let score = n._score ?? 45;
    if (info.kind2 === "真实可用变更") score += 28;
    if (info.kind2 === "官方宣传") score -= 18;
    if (/漏洞|泄露|预警|暴雪|调价|降价|弃用|新规|封禁|CVE|breach|leak/i.test(text)) score += 24;
    if (/开源|发布|上线|MCP|CLI|Agent|指数|降息|汇率|国补/i.test(text)) score += 14;
    if (n.sources.length > 1) score += 18;
    if (verify === "已确认") score += 10;
    if (verify === "待核实") score -= 10;
    if (points >= 150) score += 14;
    else if (points >= 50) score += 7;
    if (hotVal >= 15000000) score += 10;
    n._score = score;

    // Trend/discussion topics or cool community AI tools -> AI 严选 candidates
    n._pickCandidate =
      src === "V2EX" ||
      src === "Hugging Face" ||
      src === "少数派" ||
      src === "机核" ||
      /讨论|趋势|为什么|如何|新玩法|开源|论文|反思|评测|对比/i.test(text);
  }

  deduped.sort((a, b) => (b._score ?? 0) - (a._score ?? 0));

  // Target up to 10 real in-window items per category across all 7 categories (never pad with fake items!)
  const desiredCats = ["科技与AI", "游戏", "国内", "国际", "财经", "社会民生", "文体资讯"];
  const perCat = new Map<string, Item[]>();
  const usedUrls = new Set<string>();

  for (const c of desiredCats) {
    const bucket: Item[] = [];
    for (const cand of deduped) {
      if (bucket.length >= 10) break;
      const u = cand.sources[0]!.url;
      if (usedUrls.has(u)) continue;
      if (cand.meta.category !== c) continue;
      bucket.push(cand);
      usedUrls.add(u);
    }
    perCat.set(c, bucket);
  }

  // Round-robin interleave so "全部" showcases top headlines from every category first,
  // while filtering any single category preserves its exact highest-value Top 10 ordering.
  const top: Item[] = [];
  for (let round = 0; round < 10; round++) {
    for (const c of desiredCats) {
      const itemInBucket = perCat.get(c)?.[round];
      if (itemInBucket) top.push(itemInBucket);
    }
  }
  // Enrich selected items in bounded batches (mostly Chinese already -> fast!)
  const batchSize = 8;
  for (let startIdx = 0; startIdx < top.length; startIdx += batchSize) {
    const chunk = top.slice(startIdx, startIdx + batchSize);
    await Promise.all(
      chunk.map(async (n) => {
        const src = n.sources[0]?.name || "公开源";
        const origTitle = n.title;
        const rawSummary = n.summary.trim();
        const needsSumTrans = rawSummary && !/^\d+\s*点赞$/.test(rawSummary) && !hasEnoughChinese(rawSummary);

        const [zhTitle, zhSummary] = await Promise.all([
          hasEnoughChinese(origTitle) ? Promise.resolve(origTitle) : toChinese(origTitle),
          needsSumTrans ? toChinese(rawSummary.slice(0, 320)) : Promise.resolve(rawSummary),
        ]);
        if (zhTitle !== origTitle) n.title = `${zhTitle}（${origTitle}）`.slice(0, 300);

        const combined = `${origTitle} ${zhTitle} ${zhSummary}`;
        const info = classifyHotspot(combined, src, String(n.meta.category || ""));
        const points = typeof n.meta.points === "number" ? n.meta.points : 0;
        const isMulti = n.sources.length > 1;
        const nums = [
          ...new Set(
            combined.match(/(?:\d+(?:\.\d+)?(?:%|万|亿|元|美元|刀|GB|TB|B|M|K|小时|天|年|折)|v\d+\.\d+(?:\.\d+)?)/g) ?? [],
          ),
        ].slice(0, 3);

        // 1-2 sentences: what happened + impact
        const fact =
          zhSummary && !/^\d+\s*点赞$/.test(zhSummary)
            ? zhSummary.slice(0, 200)
            : `${src}热点（${points > 0 ? `${points} 赞` : "高关注"}）：${zhTitle}。`;
        const impact = /漏洞|泄露|绕过|被封|CVE|leak|breach/i.test(combined)
          ? "存在账号与数据安全风险，建议立即排查并升级修复。"
          : /预警|暴雪|寒潮|新规|政策|限制/i.test(combined)
            ? "直接影响近期出行或使用规则，建议提前做好应对。"
            : /跌|涨|指数|汇率|财报|融资/i.test(combined)
              ? "反映资金与市场预期变化，需结合后续走势理性评估。"
              : info.category === "游戏"
                ? "值得玩家关注发售节奏、更新内容或实机口碑反馈。"
                : info.kind2 === "真实可用变更"
                  ? "属于已落地的真实能力/工具更新，可直接评估是否接入现有工作流。"
                  : info.kind2 === "官方宣传"
                    ? "目前偏官方预告/宣传阶段，建议等待实际开放与实测再跟进。"
                    : `指向${info.baseSignal}，对${info.audience}有直接参考价值。`;
        n.summary = `${fact}${/[。！？]$/.test(fact) ? "" : "。"}${impact}`.slice(0, 420);
        n.detail = `分析与建议：${isMulti ? `已由 ${n.sources.map((s) => s.name).join(" / ")} 多源印证；` : ""}${nums.length ? `关键指标 ${nums.join(" / ")}；` : ""}核实状态「${n.meta.verifyStatus}」${info.kind2 ? ` · 属性「${info.kind2}」` : ""}，面向${info.audience}。`;
      }),
    );
  }

  const finalTop = top.map((it, idx) => ({ ...it, kind: "top" as const, rank: idx + 1 }));
  const finalPicks: Item[] = [];

  const catCounts = new Map<string, number>();
  let realAiChanges = 0;
  let prAiFluff = 0;
  for (const t of finalTop) {
    const c = String(t.meta.category || "国内");
    catCounts.set(c, (catCounts.get(c) ?? 0) + 1);
    if (t.meta.kind2 === "真实可用变更") realAiChanges++;
    if (t.meta.kind2 === "官方宣传") prAiFluff++;
  }
  const catSummary = desiredCats
    .map((c) => `${c} ${catCounts.get(c) ?? 0} 条`)
    .join("、");
  const lead = finalTop[0]?.title.replace(/（[^）]+）$/, "") ?? "";
  const newsTrend = `本期共收录 ${finalTop.length} 条真实热点（${catSummary}），其中 AI 真实可用变更 ${realAiChanges} 条${
    prAiFluff > 0 ? `、官方宣传 ${prAiFluff} 条` : ""
  }。首要关注「${lead.slice(0, 34)}」，已剔除纯八卦与彩票灌水。`.slice(0, 320);

  return { top: finalTop, picks: finalPicks, newsTrend };
}

/* ---------- GitHub & Show HN Enrichment ---------- */

async function enrichGithubItems(top: Item[], picks: Item[]) {
  const all = [...top, ...picks];
  await Promise.all(
    all.map(async (repo) => {
      const stars = Number(repo.meta.starsTotal);
      const forks = repo._forks;
      const openIssues = repo._openIssues ?? 0;
      const license = repo._license || "";
      const topics = (repo._topics ?? []).slice(0, 5);
      const [{ intro, commands }, zhDesc] = await Promise.all([
        fetchReadmeUsage(repo.title, repo._branch || "main"),
        toChinese(repo.summary || ""),
      ]);
      const zhIntro = intro ? await toChinese(intro) : "";
      const coreDesc = zhDesc || zhIntro || "暂未获取项目简介，请查看仓库说明";
      const extraIntro =
        zhIntro && zhIntro.length >= 16 && !coreDesc.includes(zhIntro.slice(0, 12))
          ? zhIntro
          : "";
      const topicHint = topics.length > 0 ? `核心标签涵盖 ${topics.slice(0, 4).join(" / ")}。` : "";
      repo.summary = `【项目作用】${coreDesc}${/[。！？]$/.test(coreDesc) ? "" : "。"}${extraIntro ? `${extraIntro}${/[。！？]$/.test(extraIntro) ? "" : "。"}` : ""}${topicHint}`.slice(
        0,
        900,
      );

      const usage = commands.length
        ? `【核心用法】README 命令示例：${commands.map(c => "\`" + c + "\`").join("、")}。执行前请核对所需环境和参数。`
        : `【核心用法】可先用 \`git clone ${repo.sources[0]!.url}.git\` 获取源码，再查看仓库的使用说明。`;
      const pros = [
        `累计 ${stars} Star${forks != null ? "、" + forks + " Fork" : ""}，本周期新增 ${repo.meta.starsGain} Star`,
      ];
      if (commands.length) pros.push("README 提供命令示例，方便复现");
      if (license) pros.push(`仓库标注了 ${license} 许可协议`);
      if (repo._homepage) pros.push("提供了独立项目主页");
      const cons = [
        stars >= 1000
          ? "关注度较高，接入前请检查版本兼容性和依赖变更"
          : "累计 Star 较少，建议查看近期提交、发布记录和接口稳定性后再引入",
      ];
      if (!license) cons.push("使用或分发前请核对仓库授权条款");
      const rawAllText = `${repo.title} ${repo.summary} ${intro} ${commands.join(" ")} ${topics.join(" ")}`;
      if (/\b(openai|anthropic|claude|gemini|api.?key|llm|agent|mcp)\b/i.test(rawAllText)) {
        cons.push("使用前请确认是否需要模型密钥或本地算力");
      } else if (/\b(docker|cuda|gpu|torch|pytorch)\b/i.test(rawAllText)) {
        cons.push("请核对 Docker、GPU 及运行环境要求");
      } else if (openIssues >= 15) {
        cons.push(`当前有 ${openIssues} 个待处理 Issue，使用前建议先看 Issue 区确认是否存在影响自身的已知问题`);
      }

      repo.detail = [
        usage,
        `【项目优点】${pros.slice(0, 3).map((p, idx) => `${idx + 1}. ${p}`).join("；")}。`,
        `【缺点与注意】${cons.slice(0, 3).map((c, idx) => `${idx + 1}. ${c}`).join("；")}。`,
      ]
        .join("\n")
        .slice(0, 2400);
    }),
  );
}

async function enrichShowHnItems(top: Item[], picks: Item[]) {
  const all = [...top, ...picks];
  await Promise.all(
    all.map(async (s) => {
      const isPick = picks.includes(s);
      const rawTitle = s.title.replace(/^Show HN:\s*/i, "").trim();
      const rawPitch = (s.detail || "").trim();
      const productUrl = s.sources[0]?.url || "";
      const points = typeof s.meta.points === "number" ? s.meta.points : 0;
      const comments = typeof s.meta.comments === "number" ? s.meta.comments : 0;

      const pageDesc = rawPitch.length >= 40 ? rawPitch : (await fetchPageDescription(productUrl)) || rawPitch;
      const [zhTitle, zhDesc] = await Promise.all([
        toChinese(rawTitle),
        pageDesc ? toChinese(pageDesc) : Promise.resolve(""),
      ]);

      s.title = zhTitle !== rawTitle ? `${zhTitle}（${rawTitle}）`.slice(0, 300) : rawTitle;
      s.summary = `产品介绍：${zhDesc || `独立开发者新品「${zhTitle}」。`}`.slice(0, 800);
      s.meta.category = isPick ? "脑洞小工具" : "独立产品";

      let domain = "";
      try {
        domain = new URL(productUrl).hostname.replace(/^www\./, "");
      } catch {
        /* ignore */
      }
      const highlight = isPick
        ? "创意切入点巧妙，体积轻、反馈快，适合体验或借鉴其产品微交互思路"
        : "从真实高频痛点切入，适合产品与独立开发者观察其交互路径与商业化形态";
      s.detail = `灵感看点：${highlight}。\n社区反馈：Hacker News ${points} 赞 · ${comments} 条讨论${
        domain && !domain.includes("ycombinator.com") ? ` · 主页 ${domain}` : ""
      }`.slice(0, 1800);
    }),
  );
}

/* ---------- Strict Official Benefits & User Profile Filtering ---------- */

type FreeApiBenefit = {
  name: string;
  provider: string | null;
  category: "token" | "membership" | "deal" | "cloud" | "gpu" | "other";
  sourceUrl: string | null;
  sourceName: string | null;
  requirement: string;
  amount: string;
  deadlineText: string | null;
  deadlineAt: string | null;
  difficulty: number;
  status: "available" | "pending" | "ended";
  priority: number;
  claimTip: string;
  notes: string;
  tags: string[];
  needsManual: boolean;
  eligible: boolean;
  ineligibleReason: string;
  watchlist: boolean;
};

const ALLOWED_BENEFIT_TAGS = new Set([
  "无需信用卡",
  "需绑卡",
  "自动续费",
  "地区限制",
  "学生教师专属",
  "限量",
  "长期免费",
]);
const GREY_MARKET_RE = /代充|共享账号|拼车|合租|中转站|发卡|黑卡|小号|合买|代付/;
const WATCHLIST_RE = /\b(ChatGPT|OpenAI|Google One|Google Gemini|Google AI|Claude|Anthropic|Perplexity|Copilot)\b/i;

function inferDeadline24h(text: string): { deadlineText: string | null; deadlineAt: string | null } {
  const now = new Date();
  const shanghaiDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(now);
  const hourMatches = activityHours(text);
  if (hourMatches.length > 0) {
    const shanghaiHour = Number(
      new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", hour12: false }).format(now),
    );
    const upcoming = hourMatches.find((h) => h >= shanghaiHour) ?? hourMatches[hourMatches.length - 1]!;
    const hh = String(upcoming).padStart(2, "0");
    const start = Date.parse(`${shanghaiDate}T${hh}:00:00+08:00`);
    return {
      deadlineText: `今日 ${upcoming}:00 场（24小时内到期）`,
      deadlineAt: new Date(start + 3_600_000).toISOString(),
    };
  }
  if (/今日截止|今天截止|今晚截止|今日有效|限时今日|今日免费|限免|24小时|当日有效/i.test(text)) {
    return {
      deadlineText: "今日 23:59 截止（24小时内到期）",
      deadlineAt: new Date(`${shanghaiDate}T23:59:59+08:00`).toISOString(),
    };
  }
  const isoDate = extractIsoDate(text);
  if (isoDate) {
    return {
      deadlineText: `${isoDate} 截止`,
      deadlineAt: new Date(`${isoDate}T23:59:59+08:00`).toISOString(),
    };
  }
  return { deadlineText: null, deadlineAt: null };
}

async function freeLlmApis(): Promise<FreeApiBenefit[]> {
  const md = await (
    await request("https://raw.githubusercontent.com/mnfst/awesome-free-llm-apis/main/README.md")
  ).text();
  const sections = md.split(/\n(?=### \[)/).slice(1);
  const out: FreeApiBenefit[] = [];
  for (const sec of sections) {
    const head = sec.match(/^### \[([^\]]+)\]\((https?:\/\/[^)]+)\)/);
    if (!head) continue;
    const provider = head[1]!.trim().slice(0, 100);
    const url = head[2]!.trim().slice(0, 1000);
    if (GREY_MARKET_RE.test(provider)) continue;

    const lines = sec.split("\n").slice(1);
    const descLine =
      lines
        .find(
          (l) =>
            l.trim() &&
            !l.startsWith("|") &&
            !l.startsWith("Base URL") &&
            !l.startsWith("Native") &&
            !l.startsWith("OpenAI"),
        )
        ?.trim() || "";
    const cleanDesc = descLine.replace(/\[\^\d+\]/g, "").trim();
    const baseUrl =
      sec.match(/OpenAI-compatible base URL:\s*`([^`]+)`/i)?.[1] ||
      sec.match(/Base URL:\s*`([^`]+)`/i)?.[1] ||
      "";
    const models = [...sec.matchAll(/^\|\s*`?([^|\n`]+?)`?\s*\|/gm)]
      .map((m) => m[1]!.trim())
      .filter((m) => m && !/^Model Name$/i.test(m) && !/^-+$/.test(m) && !/^\+\s*\d+/.test(m))
      .slice(0, 4);

    // Strict user profile: no overseas card, no overseas phone, not student/teacher
    const needsCard =
      /(credit card|payment card|card check|billing|verifying a .*card)/i.test(cleanDesc) &&
      !/no credit card/i.test(cleanDesc);
    const needsOverseasPhone = /(phone verification|US phone|SMS verification)/i.test(cleanDesc);
    const isStudentOnly = /(student|teacher|edu email|\.edu)/i.test(cleanDesc);
    const noCard = /no credit card/i.test(cleanDesc);
    const regionRestricted = /(region|country|EU|EEA|US only|not available)/i.test(cleanDesc);
    const autoRenew = /(auto-?renew|trial.*per month)/i.test(cleanDesc);

    const eligible = !needsCard && !needsOverseasPhone && !isStudentOnly;
    const ineligibleReason = needsCard
      ? "需海外绑卡/支付卡验证，你领不了"
      : needsOverseasPhone
        ? "需海外手机号验证，你领不了"
        : isStudentOnly
          ? "仅限学生/教师资格，你领不了"
          : "";

    const tags: string[] = ["长期免费"];
    if (noCard) tags.push("无需信用卡");
    if (needsCard) tags.push("需绑卡");
    if (autoRenew) tags.push("自动续费");
    if (regionRestricted) tags.push("地区限制");
    if (isStudentOnly) tags.push("学生教师专属");

    const quotaMatch =
      cleanDesc.match(
        /\d[\d.,]*\s*[KMB]?\s*(?:tokens?|Neurons?|requests?|API calls?|RPM|RPD|TPD)(?:\s*\/\s*(?:min|minute|day|month|30 days))?/i,
      )?.[0] || "";
    const watchlist = WATCHLIST_RE.test(provider);
    const highTier = watchlist || /Z AI|Zhipu|Cloudflare|Groq|OpenRouter|GitHub|Mistral|DeepSeek|NVIDIA/i.test(provider);
    const priority = !eligible ? 2 : watchlist ? 10 : highTier ? 9 : 6;

    const noteParts = [cleanDesc, models.length ? `免费模型：${models.join("、")}` : ""];
    if (autoRenew) noteParts.push("含自动续费，试用结束前务必在账号 Billing 页面关闭订阅。");

    out.push({
      name: `${provider} 官方免费 LLM API`.slice(0, 200),
      provider,
      category: "token",
      sourceUrl: url,
      sourceName: "Awesome Free LLM APIs",
      requirement: needsCard
        ? "需验证海外支付卡"
        : needsOverseasPhone
          ? "需海外手机号验证"
          : noCard
            ? "官方账号注册即得，无需信用卡"
            : "注册官方账号获取 API Key",
      amount: (quotaMatch || (models.length ? `含 ${models.slice(0, 2).join(" / ")} 等免费模型` : "官方永久免费层")).slice(
        0,
        300,
      ),
      deadlineText: "长期免费层",
      deadlineAt: null,
      difficulty: needsCard || needsOverseasPhone ? 4 : regionRestricted ? 3 : 2,
      status: "available",
      priority,
      claimTip: (baseUrl ? `官方接口：${baseUrl}，登录后在控制台创建 API Key。` : "前往官方控制台登录后创建免费 API Key。").slice(
        0,
        1000,
      ),
      notes: noteParts.filter(Boolean).join(" ").slice(0, 1000),
      tags: tags.filter((t) => ALLOWED_BENEFIT_TAGS.has(t)),
      needsManual: /(login|captcha|verify|手机|人脸)/i.test(cleanDesc),
      eligible,
      ineligibleReason,
      watchlist,
    });
    if (out.length >= 16) break;
  }
  return out;
}

/* ---------- Main Orchestrator ---------- */

const prose = z
  .string()
  .min(1)
  .max(300)
  .regex(/^(?![\s\S]*https?:)/i);
const digest = z.object({
  mustWatch: z.array(prose).min(1).max(3),
  githubTrend: prose,
  newsTrend: prose,
  benefitSummary: prose,
  summaries: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      text: prose,
      detail: z.string().max(600).optional(),
    }),
  ),
});

export async function collect(start: string, end: string, progress: Progress, period: Period) {
  // Strict window: daily = last 24h, weekly = last 7d, monthly = last 30d (Asia/Shanghai)
  const dayStart = Date.parse(start + "T00:00:00+08:00");
  const until = Math.min(Date.now() + 60000, Date.parse(end + "T23:59:59.999+08:00"));
  const from = start === end ? Math.min(dayStart, Date.now() - 24 * 3600 * 1000) : dayStart;

  const jobs: { group: "github" | "showhn" | "hotspot" | "deals"; run: () => Promise<Item[]>; limit: number }[] = [
    { group: "github", run: () => githubTrending(period).catch(() => githubSearch(start, period === "daily")), limit: 40 },
    // Hotspot: 科技与AI
    { group: "hotspot", run: () => hn("ai", Math.floor(from / 1000)), limit: 10 },
    { group: "hotspot", run: () => papers(), limit: 8 },
    { group: "hotspot", run: () => rss("IT之家", "https://www.ithome.com/rss/", "hotspot"), limit: 12 },
    { group: "hotspot", run: () => rss("36氪", "https://36kr.com/feed", "hotspot"), limit: 10 },
    { group: "hotspot", run: () => rss("少数派", "https://sspai.com/feed", "hotspot"), limit: 8 },
    { group: "hotspot", run: () => sinaRoll(2515, "新浪科技", "科技与AI", 16), limit: 12 },
    // Hotspot: 游戏
    { group: "hotspot", run: () => rss("机核", "https://www.gcores.com/rss", "hotspot", undefined, "游戏"), limit: 10 },
    { group: "hotspot", run: () => rss("IGN中国", "https://www.ign.com.cn/feed.xml", "hotspot", undefined, "游戏"), limit: 10 },
    { group: "hotspot", run: () => rss("游研社", "https://www.yystv.cn/rss/feed", "hotspot", undefined, "游戏"), limit: 8 },
    { group: "hotspot", run: () => rss("触乐", "http://www.chuapp.com/feed", "hotspot", undefined, "游戏"), limit: 8 },
    // Hotspot: 国内 / 国际 / 财经 / 社会民生 / 文体资讯
    { group: "hotspot", run: () => rss("中新网国内", "https://www.chinanews.com.cn/rss/china.xml", "hotspot", undefined, "国内"), limit: 14 },
    { group: "hotspot", run: () => toutiaoHot(), limit: 22 },
    { group: "hotspot", run: () => baiduBoard("realtime", "百度热搜"), limit: 22 },
    { group: "hotspot", run: () => rss("中新网国际", "https://www.chinanews.com.cn/rss/world.xml", "hotspot", undefined, "国际"), limit: 14 },
    { group: "hotspot", run: () => sinaRoll(2518, "新浪国际", "国际", 16), limit: 14 },
    { group: "hotspot", run: () => hn("hotspot", Math.floor(from / 1000)), limit: 10 },
    { group: "hotspot", run: () => wallstreetcn(), limit: 16 },
    { group: "hotspot", run: () => sinaRoll(2516, "新浪财经", "财经", 16), limit: 14 },
    { group: "hotspot", run: () => rss("中新网社会", "https://www.chinanews.com.cn/rss/society.xml", "hotspot", undefined, "社会民生"), limit: 16 },
    { group: "hotspot", run: () => v2Node("hot", "hotspot"), limit: 6 },
    { group: "hotspot", run: () => baiduBoard("sports", "百度体育", "文体资讯"), limit: 12 },
    { group: "hotspot", run: () => rss("中新网体育", "https://www.chinanews.com.cn/rss/sports.xml", "hotspot", undefined, "文体资讯"), limit: 12 },
    { group: "hotspot", run: () => rss("中新网文化", "https://www.chinanews.com.cn/rss/culture.xml", "hotspot", undefined, "文体资讯"), limit: 12 },
    // Deals
    { group: "deals", run: () => xianbaoCoupons(), limit: 12 },
    {
      group: "deals",
      run: () =>
        rss(
          "IT之家",
          "https://www.ithome.com/rss/",
          "deals",
          /国补|补贴|以旧换新|降价|直降|立减|史低|优惠|促销|特惠|限时免费|限免|到手价/,
          "数码/硬件低价",
        ),
      limit: 10,
    },
    { group: "deals", run: () => rss("值得买海淘", "https://haitao.smzdm.com/feed", "deals", undefined, "数码/硬件低价"), limit: 8 },
    { group: "deals", run: () => v2Node("promotions", "deals"), limit: 8 },
    { group: "deals", run: () => v2Node("deals", "deals"), limit: 8 },
    { group: "deals", run: () => v2Node("free", "deals"), limit: 6 },
    { group: "deals", run: () => rss("小众软件", "https://www.appinn.com/feed/", "deals", /限免|免费|优惠|折扣|开源|技巧/, "省钱技巧/冷门好物"), limit: 6 },
  ];

  let done = 0;
  const totalJobs = jobs.length + 1;
  const freeApisPromise = freeLlmApis()
    .catch(() => [] as FreeApiBenefit[])
    .finally(() => progress(`已检查 ${++done}/${totalJobs} 个数据源`));

  const batches = await Promise.all(
    jobs.map(async (job) => {
      try {
        const raw = (await job.run()).filter((i) => i.title && /^https?:\/\//i.test(i.sources[0]!.url));
        // Strict period window enforcement — no out-of-window padding!
        // Live hot-board items without an API timestamp carry publishedAt=null explicitly.
        const inWindow = raw.filter((i) => {
          if (i._liveBoard) return true;
          if (!i.publishedAt) return false;
          const ts = Date.parse(i.publishedAt);
          return ts >= from && ts <= until;
        });
        return { group: job.group, items: inWindow.slice(0, job.limit) };
      } catch {
        return { group: job.group, items: [] as Item[] };
      } finally {
        progress(`已检查 ${++done}/${totalJobs} 个数据源`);
      }
    }),
  );
  const freeApis = await freeApisPromise;

  const byGroup = (g: "github" | "showhn" | "hotspot" | "deals") =>
    batches.filter((b) => b.group === g).flatMap((b) => b.items);

  // Preserve the official ranking, including weeks with more than 15 entries.
  const ghAll = byGroup("github");
  const ghTop = (ghAll[0]?._liveBoard ? ghAll : ghAll.slice(0, 15))
    .map((it, idx) => ({ ...it, kind: "top" as const, rank: idx + 1 }));
  const ghPicks: Item[] = [];

  // 2. Show HN: Top 10
  const shAll = byGroup("showhn");
  const shTop = shAll.slice(0, 10).map((it, idx) => ({ ...it, kind: "top" as const, rank: idx + 1 }));
  const shPicks: Item[] = [];

  // 3. Hotspot + AI Real Changes + Games: up to 10 real items per category
  const rawHotspots = byGroup("hotspot");

  // 4. Deals: Strict digital/hardware/cloud/subsidy Top 10
  const rawDeals = byGroup("deals");
  const { top: dealsTop } = curateDeals(rawDeals);
  const dealsPicks: Item[] = [];

  if (!ghTop.length && !shTop.length && !rawHotspots.length && !dealsTop.length && !freeApis.length) {
    throw Error("本周期窗口内各公开源暂无有效数据，已保留原期次（不凑数）");
  }

  progress("正在按实用价值筛选、生成中文作用/用法与风向分析");
  const [, hotspotRes] = await Promise.all([
    enrichGithubItems(ghTop, ghPicks),
    curateAndEnrichHotspots(rawHotspots),
    enrichShowHnItems(shTop, shPicks),
  ]);

  // 5. Benefits: Official/legitimate channels only, strict user profile filter
  const liveBenefits: FreeApiBenefit[] = [...dealsTop, ...dealsPicks]
    .filter(
      (i) =>
        !GREY_MARKET_RE.test(i.title + " " + i.summary) &&
        /官方|云服务|GPU|API|会员|token|免费|赠送|空间|网盘|LLM|VPS|额度|限免|消费券|国补/i.test(i.title),
    )
    .slice(0, 6)
    .map((i) => {
      const text = `${i.title} ${i.summary} ${i.detail}`;
      const parsed = benefit(i.title + " " + i.sources[0]!.url);
      const dl = inferDeadline24h(text);
      const needsOverseasCard = /海外.{0,6}(?:绑卡|信用卡|支付)|境外卡|credit card/i.test(text) && !/无需信用卡/i.test(text);
      const needsOverseasPhone = /海外.{0,6}(?:手机|验证|号码)/i.test(text);
      const isStudent = /学生|教师|edu/i.test(text);
      const eligible = parsed.eligible && !needsOverseasCard && !needsOverseasPhone && !isStudent;
      const ineligibleReason = needsOverseasCard
        ? "需海外绑卡/支付方式，你领不了"
        : needsOverseasPhone
          ? "需海外手机号验证，你领不了"
          : isStudent
            ? "仅限学生/教师资格，你领不了"
            : parsed.ineligibleReason;
      const autoRenew = /自动续费|续费/i.test(text);
      const tags = [...parsed.tags, ...(autoRenew ? ["自动续费"] : []), ...(dl.deadlineAt ? ["限量"] : [])].filter((t) =>
        ALLOWED_BENEFIT_TAGS.has(t),
      );
      const watchlist = WATCHLIST_RE.test(i.title);
      return {
        name: parsed.name,
        provider: parsed.provider,
        category: parsed.category as FreeApiBenefit["category"],
        sourceUrl: parsed.sourceUrl,
        sourceName: i.sources[0]!.name,
        requirement: needsOverseasCard
          ? "需海外绑卡"
          : isStudent
            ? "学生/教师资格"
            : "按官方页面要求领取",
        amount: parsed.amount || (typeof i.meta.price === "string" ? i.meta.price : "详见活动页"),
        deadlineText: dl.deadlineText || (typeof i.meta.deadline === "string" ? i.meta.deadline : null),
        deadlineAt: dl.deadlineAt,
        difficulty: eligible ? 2 : 4,
        status: "available" as const,
        priority: !eligible ? 2 : watchlist ? 10 : dl.deadlineAt ? 9 : 8,
        claimTip: (i.detail || i.summary).slice(0, 400),
        notes: autoRenew
          ? "含自动续费条款：请核对官方续费原价，并在扣费前于订阅管理页手动取消。"
          : "仅限官方或正规渠道领取，以活动页面实时规则为准。",
        tags: [...new Set(tags)],
        needsManual: /登录|验证码|人脸|实名/.test(text),
        eligible,
        ineligibleReason,
        watchlist,
      };
    });

  const benefits = [...freeApis, ...liveBenefits];
  const eligibleBenefits = benefits.filter((b) => b.eligible);
  const ineligibleCount = benefits.length - eligibleBenefits.length;
  const urgentEligible = eligibleBenefits.filter((b) => b.deadlineAt && Date.parse(b.deadlineAt) - Date.now() <= 3 * 864e5);

  // Strict Must-Watch priority (server side: #2 eligible high-value limited benefit -> #3 top tech/hotspot; frontend prepends #1 due bills)
  const mustWatchList: string[] = [];
  for (const b of urgentEligible.sort((a, b) => b.priority - a.priority).slice(0, 2)) {
    mustWatchList.push(`限时福利：${b.name}（${b.amount}，${b.deadlineText || "限时"}）`.slice(0, 280));
  }
  const topTechOrHot = hotspotRes.top.find((h) => h.meta.kind2 !== "官方宣传") ?? hotspotRes.top[0];
  if (topTechOrHot && mustWatchList.length < 3) {
    mustWatchList.push(`重点关注：${topTechOrHot.title.replace(/（[^）]+）$/, "")}`.slice(0, 280));
  }
  if (ghTop[0] && mustWatchList.length < 3) {
    mustWatchList.push(`热门开源：${ghTop[0].title}（+${ghTop[0].meta.starsGain} Star）`.slice(0, 280));
  }
  if (!mustWatchList.length && dealsTop[0]) {
    mustWatchList.push(`刚需机会：${dealsTop[0].title}`.slice(0, 280));
  }

  // GitHub trend summary
  const langMap = new Map<string, number>();
  for (const r of ghTop) {
    if (!r.meta.language) continue;
    const l = String(r.meta.language);
    langMap.set(l, (langMap.get(l) ?? 0) + 1);
  }
  const topLangs = [...langMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([l, c]) => `${l}(${c})`)
    .join("、");
  const lead = ghTop[0];
  const githubTrend = lead
    ? [
        lead._liveBoard
          ? `本周期同步 GitHub 官方 Trending 热门榜前 ${ghTop.length} 个项目`
          : `本周期官方 Trending 暂不可用，改用 GitHub Search 收录 ${ghTop.length} 个新仓库`,
        `榜首 ${lead.title} 本期新增 ${lead.meta.starsGain} Star`,
        topLangs && `主要语言为 ${topLangs}`,
      ].filter(Boolean).join("，") + "。"
    : "本周期暂未获取 GitHub 榜单。";

  const benefitSummary = `本期共追踪 ${benefits.length} 条正规渠道福利：按你的条件可领 ${eligibleBenefits.length} 条${
    ineligibleCount > 0 ? `（另有 ${ineligibleCount} 条需海外绑卡/手机或学生资格已折叠记录）` : ""
  }${urgentEligible.length > 0 ? `，其中 ${urgentEligible.length} 条即将到期请优先领取` : "，建议优先从重点盯守与无需信用卡的官方免费层入手"}。`.slice(
    0,
    300,
  );

  const allItems = [...ghTop, ...ghPicks, ...hotspotRes.top, ...hotspotRes.picks, ...dealsTop, ...dealsPicks, ...shTop, ...shPicks];
  progress("正在整理摘要");

  const fallback = {
    mustWatch: mustWatchList.slice(0, 3).map((t) => t.replace(/https?:/gi, "")),
    githubTrend: githubTrend.replace(/https?:/gi, ""),
    newsTrend: hotspotRes.newsTrend.replace(/https?:/gi, ""),
    benefitSummary: benefitSummary.replace(/https?:/gi, ""),
    summaries: [],
  };

  const data = await complete(
    "仅依据素材写中文概览及逐条摘要与分析（严禁编造事实或包含网址）：按「对用户有没有用、会不会错过、值不值得点开」提炼；github 写中文作用与用法场景；hotspot 写事件+影响与风向分析；deals 写低价亮点与截止窗口；showhn 写中文产品介绍与灵感看点。" +
      JSON.stringify(
        allItems.slice(0, 35).map(({ title, summary, detail, module, meta }, index) => ({
          index,
          title,
          module,
          meta,
          summary: summary.slice(0, 160),
          detail: (detail || "").slice(0, 180),
        })),
      ),
    digest,
    fallback,
  );
  for (const s of data.summaries) {
    const target = allItems[s.index];
    if (!target || target.module === "github") continue;
    target.summary = s.text;
    if (s.detail) target.detail = s.detail;
  }

  // Hard anti-fabrication guard before saving:
  // 1. Every item must carry at least one real http(s) source URL.
  // 2. Every non-null publishedAt must be a valid ISO timestamp inside [from, until].
  // 3. No grey-market benefits; no ineligible benefits in mustWatch.
  const validSourceUrl = (url: string) =>
    typeof url === "string" && url.length <= 1000 && /^https?:\/\//i.test(url) && URL.canParse(url);
  const verifiedItems = allItems
    .map((i) => ({ ...i, sources: i.sources.filter((s) => validSourceUrl(s.url)) }))
    .filter((i) => {
      if (!i.title.trim()) return false;
      if (!i.sources.length) return false;
      if (i.publishedAt !== null) {
        const ts = Date.parse(i.publishedAt);
        if (Number.isNaN(ts) || ts < from || ts > until) return false;
      }
      return true;
    })
    .map(({ _score, _branch, _topics, _homepage, _license, _forks, _openIssues, _pickCandidate, _liveBoard, ...rest }) => rest);

  const verifiedBenefits = benefits.filter(
    (b) =>
      b.name.trim().length > 0 &&
      (b.sourceUrl === null || validSourceUrl(b.sourceUrl)) &&
      !GREY_MARKET_RE.test(`${b.name} ${b.provider ?? ""} ${b.notes}`),
  );

  return {
    ...data,
    githubTrend,
    benefits: verifiedBenefits,
    items: verifiedItems,
  };
}
