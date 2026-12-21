import { z } from "zod";
import { get, put } from "../db";
import { decodeHtml, toChinese } from "./fetcher";

const key = "social_hot_cache_v2";
const validUrl = (s: string) => /^https?:\/\/[^\s]+$/i.test(s) && URL.canParse(s);
const platform = z.enum(["weibo", "x", "ins"]);
const entry = z.object({
  platform,
  title: z.string().trim().min(1),
  url: z.string().refine(validUrl),
  summary: z.string().max(400).default(""),
  relatedUrl: z.string().refine(validUrl).nullable().default(null),
  relatedSource: z.string().max(80).default(""),
  source: z.string().trim().min(1),
  label: z.string(),
  num: z.number().nonnegative().nullable(),
  publishedAt: z.iso.datetime().nullable(),
});
type Entry = z.infer<typeof entry>;
export const socialHotSchema = z.object({
  fetchedAt: z.iso.datetime(),
  weibo: z.array(entry).max(15),
  x: z.array(entry).max(15),
  ins: z.array(entry).max(12),
  stale: z.array(platform),
});
type Board = z.infer<typeof socialHotSchema>;

async function read(url: string, headers: Record<string, string> = {}, timeout = 5000) {
  if (!validUrl(url)) throw Error("社媒来源地址无效");
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; PeriodDashboard/1.0)", ...headers },
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok || !validUrl(res.url)) throw Error("社媒来源暂不可用");
  return res.text();
}

function unique(rows: z.input<typeof entry>[], limit: number) {
  const seen = new Set<string>();
  const result: Entry[] = [];
  for (const row of rows) {
    const parsed = entry.safeParse(row);
    if (!parsed.success) continue;
    const title = row.title.normalize("NFKC").toLowerCase().replace(/[\s#]+/g, "");
    if (!title || seen.has(row.url) || seen.has(title)) continue;
    seen.add(row.url);
    seen.add(title);
    result.push(parsed.data);
    if (result.length === limit) break;
  }
  return result;
}

async function weiboHot(): Promise<Entry[]> {
  const raw = await read("https://weibo.com/ajax/side/hotSearch", {
    Referer: "https://weibo.com/hot/search",
    Accept: "application/json, text/plain, */*",
  });
  const { data } = JSON.parse(raw) as { data: { realtime: {
    word?: string; num?: number; flag_desc?: string; label_name?: string; icon_desc?: string; small_icon_desc?: string;
    is_ad?: number | boolean; promotion?: unknown;
  }[] } };
  const rows: z.input<typeof entry>[] = [];
  for (const r of data.realtime) {
    const title = r.word?.trim();
    const label = r.label_name || r.icon_desc || r.small_icon_desc || "";
    if (!title || r.is_ad || r.promotion || /广告|推广/.test(label)) continue;
    if (/绯闻|恋情|狗仔|桃色|八卦|出轨|粉丝互撕|私生饭|塌房|艳照|床照|撕番|爆料私生活|戏外|公开结婚日期|官宣结婚|岁开始喜欢|疑似恋爱|疑似分手|网红吵架/.test(title)) continue;
    const num = typeof r.num === "number" && Number.isFinite(r.num) && r.num >= 0 ? r.num : null;
    const flag = typeof r.flag_desc === "string" ? r.flag_desc.trim().slice(0, 80) : "";
    const info = [num !== null ? `热度 ${+(num / 10000).toFixed(2)} 万` : "", flag].filter(Boolean).join(" · ");
    rows.push({
      platform: "weibo", title, source: "微博热搜", label,
      url: "https://s.weibo.com/weibo?q=" + encodeURIComponent(title),
      num, publishedAt: null,
      summary: `微博实时热搜${info ? `（${info}）` : ""}，暂未检索到关联媒体报道，点击直达微博查看实时热议。`,
    });
  }
  return unique(rows, 15);
}

async function xTrends(): Promise<Entry[]> {
  for (const site of ["trends24.in", "getdaytrends.com"]) {
    try {
      const html = await read(`https://${site}/`, {}, 3500);
      const primary = site === "trends24.in";
      // Only the newest time slice of the worldwide board is current.
      const block = primary
        ? html.match(/<ol\b[^>]*trend-card__list[^>]*>([\s\S]*?)<\/ol>/i)?.[1]
        : html.match(/<table\b[^>]*\branking\b[^>]*>([\s\S]*?)<\/table>/i)?.[1];
      if (!block) continue;
      const rows: z.input<typeof entry>[] = [];
      const rowPattern = primary ? /<li\b[^>]*>([\s\S]*?)<\/li>/gi : /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
      for (const [, row] of block.matchAll(rowPattern)) {
        const link = row?.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
        if (!link?.[1] || !link[2]) continue;
        const path = link[1];
        if (primary ? !/^https?:\/\/(?:twitter|x)\.com\/search\?/i.test(path) || !validUrl(path)
          : !/^\/trend\/[^/]+\/?$/.test(path)) continue;
        const title = decodeHtml(link[2]);
        const count = row?.match(/\bdata-count=["']?(\d+)/)?.[1];
        const num = count ? Number(count) : null;
        rows.push({
          platform: "x", title, label: "全球热搜", source: site,
          url: "https://x.com/search?q=" + encodeURIComponent(title),
          num, publishedAt: null,
          summary: `X 全球实时热搜词（${num ? `约 ${num.toLocaleString("zh-CN")} 条讨论，` : ""}点击直达 X 查看实时讨论）。`,
        });
      }
      const trends = unique(rows, 15);
      if (trends.length) return trends;
    } catch {
      // Try the other public board. Login and challenge pages are never processed.
    }
  }
  return [];
}

const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");

// Shorter stop words are covered by the four-character rule.
const stopWords = new Set((
  "about above after again against among another around because before being below between could doing during " +
  "every further having herself himself itself might myself other ought ourselves should since still their " +
  "theirs themselves there these those through under until where which while would yours yourself yourselves"
).split(" "));

function requiresContext(word: string) {
  const token = word.normalize("NFKC").trim().replace(/^#/, "").toLowerCase();
  return /^[a-z0-9]{1,4}$/.test(token) || stopWords.has(token);
}

function matches(word: string, title: string) {
  const term = normalize(word);
  if (!term) return false;
  // Latin keywords must match whole words, not substrings of unrelated names.
  if (/^[a-z0-9]+$/.test(term)) {
    const words = title.normalize("NFKC").toLowerCase().split(/[^a-z0-9]+/);
    if (requiresContext(word)) return words.includes(term);
    return words.some((_, index) => {
      let phrase = "";
      for (let i = index; i < words.length && phrase.length < term.length; i++) phrase += words[i];
      return phrase === term;
    });
  }
  const text = normalize(title);
  const numbers: string[] = text.match(/\d+/g) ?? [];
  if (term.match(/\d+/g)?.some(n => !numbers.includes(n))) return false;
  // Check ASCII edges before punctuation and spaces are stripped from the headline.
  const left = /^[a-z0-9]/.test(term) ? "(?<![a-z0-9])" : "";
  const right = /[a-z0-9]$/.test(term) ? "(?![a-z0-9])" : "";
  const contains = (part: string, before: string, after: string) => {
    if (!text.includes(part)) return false;
    if (!before && !after) return true;
    const pattern = [...part].join("[^\\p{L}\\p{M}\\p{N}]*");
    return new RegExp(before + pattern + after, "u").test(title.normalize("NFKC").toLowerCase());
  };
  if (contains(term, left, right)) return true;
  // Allow insertions in long headlines only when both ends still match.
  if (term.length < 8 || !contains(term.slice(0, 4), left, "") || !contains(term.slice(-4), "", right)) return false;
  let hits = 0;
  for (let i = 1; i < term.length; i++) if (text.includes(term.slice(i - 1, i + 1))) hits++;
  return hits >= (term.length - 1) * 0.8;
}

async function baiduDescriptions() {
  type Topic = { word?: string; desc?: string; content?: Topic[] };
  const raw = await read("https://top.baidu.com/api/board?platform=wise&tab=realtime");
  const { data } = JSON.parse(raw) as { data: { cards: Topic[] } };
  return data.cards.flatMap(card => card.content ?? []).flatMap(group => group.content ?? [group])
    .flatMap(t => t.word && t.desc?.trim() ? [{ word: t.word, desc: decodeHtml(t.desc) }] : []);
}

type Report = { title: string; source: string; url: string; publishedAt: string; description: string };

async function reports(query: string, english: boolean, days: number, timeout = 5000) {
  const locale = english ? "hl=en-US&gl=US&ceid=US:en" : "hl=zh-CN&gl=CN&ceid=CN:zh-Hans";
  const xml = await read(`https://news.google.com/rss/search?q=${query}&${locale}`, {}, timeout);
  const rows: Report[] = [];
  const now = Date.now();
  for (const [, body] of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const field = (name: string) => {
      const value = body?.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i"))?.[1] ?? "";
      const raw = value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
      return name === "description" ? raw : decodeHtml(raw);
    };
    const url = field("link");
    const source = field("source");
    const ts = Date.parse(field("pubDate"));
    if (!source || !validUrl(url) || !Number.isFinite(ts) || ts > now || now - ts > days * 86400000) continue;
    const raw = field("title");
    const title = raw.endsWith(" - " + source) ? raw.slice(0, -source.length - 3).trim() : raw;
    if (title) rows.push({ title, source, url, publishedAt: new Date(ts).toISOString(), description: field("description") });
  }
  return rows.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

function relatedReport(report: Report) {
  // Preserve the HTML structure until individual links and their publishers have been paired.
  const html = report.description.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"');
  for (const [, li] of html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const link = li?.match(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!link?.[1] || !link[2]) continue;
    const url = decodeHtml(link[1]);
    const title = decodeHtml(link[2]);
    const source = decodeHtml(li?.match(/<font\b[^>]*>([\s\S]*?)<\/font>/i)?.[1] ?? li?.split(/<\/a>/i)[1] ?? "");
    if (source && title && validUrl(url) && url !== report.url && normalize(title) !== normalize(report.title))
      return { relatedUrl: url, relatedSource: source.slice(0, 80), summary: title.slice(0, 400) };
  }
  if (/<li\b/i.test(html)) return;
  const detail = decodeHtml(html.replace(/<(a|font)\b[^>]*>[\s\S]*?<\/\1>/gi, ""));
  if (detail && normalize(detail).length >= 8 && !normalize(report.title + report.source).includes(normalize(detail)))
    return { summary: detail.slice(0, 400) };
}

async function news(site: "ins" | "x", english = false): Promise<Entry[]> {
  const query = site === "x" ? "(X平台+OR+推特+OR+Twitter)+when:3d"
    : english ? "Instagram+trending+OR+viral+when:7d" : "Instagram+OR+INS+when:7d";
  const relevant = site === "x" ? /推特|Twitter|X\s*平台|社交平台\s*X/i : /Instagram|\bINS\b/i;
  const articles = await reports(query, english, site === "x" ? 3 : 7);
  return unique(articles.filter(r => relevant.test(r.title)).map(r => ({
    platform: site, title: r.title, source: r.source, url: r.url, label: "新闻",
    num: null, publishedAt: r.publishedAt, ...relatedReport(r),
  })), 15);
}

function cached(): Board | undefined {
  try {
    return socialHotSchema.parse(JSON.parse(get(key) ?? "null"));
  } catch {
    return undefined;
  }
}

async function inBatches(rows: Entry[], task: (row: Entry) => Promise<void>) {
  for (let i = 0; i < rows.length; i += 5) {
    await Promise.all(rows.slice(i, i + 5).map(task));
  }
}

async function translate(title: string, deadline: number) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return title;
  // toChinese uses its own 4.5s timeout. Don't wait beyond the board's deadline.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      toChinese(title).catch(() => title),
      new Promise<string>(resolve => { timer = setTimeout(() => resolve(title), remaining); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Ignore trailing search tags when matching and quoting headlines.
function headline(text: string) {
  return text.replace(/\s*\|.*$/, "").replace(/\u200b/g, "").trim() || text;
}

async function describeNews(row: Entry, deadline: number) {
  row.title = await translate(row.title, deadline);
  if (row.summary) {
    row.summary = `${row.relatedSource || row.source}：${await translate(row.summary, deadline)}`.slice(0, 400);
  } else {
    const date = new Date(row.publishedAt!).toLocaleDateString("zh-CN", {
      month: "long", day: "numeric", timeZone: "Asia/Shanghai",
    });
    const text = headline(row.title);
    row.summary = (text.length < 8
      ? `${row.source} ${date}仅列出标题「${text}」，新闻源未提供更多背景。`
      : `${row.source} ${date}的报道标题提到「${text}」。`).slice(0, 400);
  }
}

async function describeTrend(row: Entry, deadline: number, trends: Entry[]) {
  const timeout = Math.min(4000, deadline - Date.now());
  if (timeout <= 0) return;
  const english = row.platform === "x" && !/\p{Script=Han}/u.test(row.title);
  const query = encodeURIComponent(row.title + " when:3d");
  const articles = await reports(query, english, 3, timeout).catch(() => []);
  const candidates = articles.filter(r => !/^#[^#]+#/.test(r.title) && matches(row.title, headline(r.title)));
  // Ambiguous tokens need a second trend in the same headline.
  const ambiguous = requiresContext(row.title);
  const contextual = row.platform === "x" && (ambiguous || /^[a-z]{5,6}$/i.test(row.title))
    ? candidates.filter(r => trends.some(other => other !== row && other.title.length >= 3 &&
        matches(other.title, headline(r.title))))
    : [];
  if (ambiguous && !contextual.length) return;
  // Google News also indexes trading listings. They aren't coverage of the event.
  const hit = (contextual.length ? contextual : candidates).find(r => !/\bPrediction Markets?\s*$/i.test(r.title));
  if (!hit) return;
  const text = headline(hit.title);
  const title = row.platform === "x" ? await translate(text, deadline) : text;
  const prefix = row.platform === "x" ? "含该词的报道 · " : "";
  row.summary = `${prefix}${hit.source}：${title}`.slice(0, 400);
  row.relatedUrl = hit.url;
  row.relatedSource = hit.source.slice(0, 80);
}

async function collectSocial(): Promise<Board> {
  const deadline = Date.now() + 14200;
  const unavailable = (): Entry[] => [];
  const [weibo, baidu, topics, xNews, chinese, english] = await Promise.all([
    weiboHot().catch(unavailable), baiduDescriptions().catch(() => []), xTrends(), news("x").catch(unavailable),
    news("ins").catch(unavailable), news("ins", true).catch(unavailable),
  ]);
  const x = unique([...topics.slice(0, 10), ...xNews, ...topics.slice(10)], 15);
  const ins = unique([...chinese.slice(0, 6), ...english, ...chinese.slice(6)], 12);
  const pending = weibo.filter(row => {
    // Baidu supplies no second trend to disambiguate a short keyword.
    if (requiresContext(row.title)) return false;
    const hit = baidu.find(t => t.desc && matches(row.title, t.word));
    if (!hit) return true;
    row.summary = `百度热搜：${hit.desc}`.slice(0, 400);
    row.relatedSource = "百度热搜";
    return false;
  });
  const trends = x.filter(row => !row.publishedAt).slice(0, 10);
  // Share the five search slots across platforms, keeping the most popular terms first.
  const searches = [...pending.slice(0, 5), ...trends.slice(0, 5), ...pending.slice(5, 10), ...trends.slice(5), ...pending.slice(10)];
  await Promise.all([
    inBatches(searches, row => describeTrend(row, deadline, trends)),
    inBatches([...x.filter(row => row.publishedAt), ...ins], row => describeNews(row, deadline)),
  ]);
  const previous = cached();
  const board: Board = { fetchedAt: new Date().toISOString(), weibo, x: unique(x, 15), ins: unique(ins, 12), stale: [] };
  for (const site of platform.options) {
    if (board[site].length) continue;
    board.stale.push(site);
    board[site] = previous?.[site] ?? [];
  }
  if (board.stale.length === 3) {
    if (!previous) throw Error("社媒来源暂不可用，请稍后重试");
    board.fetchedAt = previous.fetchedAt;
  }
  put(key, JSON.stringify(socialHotSchema.parse(board)));
  return board;
}

let refreshing: Promise<Board> | undefined;
export function refreshSocialHot() {
  return refreshing ??= collectSocial().finally(() => { refreshing = undefined; });
}

export function getSocialHot() {
  if (refreshing) return refreshing;
  const board = cached();
  return board && platform.options.some(site => board[site].length) ? board : refreshSocialHot();
}
