import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { resolve } from "node:path";

export type XianyuFilterInput = {
  categories: string[];
  keyword: string;
  excludeKeywords?: string;
  location?: string;
  priceMin: number | null;
  priceMax: number | null;
  conditions: string[];
  freeShippingOnly: boolean;
  goodCreditOnly?: boolean;
  escrowOnly?: boolean;
  sellerType: "any" | "personal" | "merchant";
  sort: "value" | "priceAsc" | "newest";
};

export type XianyuScrapedListing = {
  title: string;
  category: string;
  price: number | null;
  condition: string;
  location: string;
  publishedAt: string | null;
  url: string;
  marketRefPrice: number | null;
  marketRefSource: string;
  whyGood: string;
  riskLevel: "low" | "medium" | "high";
  riskNotes: string[];
  sellerType: "personal" | "merchant" | "unknown";
  freeShipping: boolean | null;
};

type RawCard = {
  url: string;
  title: string;
  price: number | null;
  location: string;
  condition: string;
  freeShipping: boolean | null;
  sellerType: "personal" | "merchant" | "unknown";
  sellerCredit: string;
  hasEscrow: boolean;
  publishedAt: string | null;
  rawText: string;
};

const CHROME_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PROFILE_DIR = resolve(process.cwd(), "data/xianyu-chrome-profile");
const WORKER_CDP_PORT = Number(process.env.XIANYU_CDP_PORT || 9229);

const EXTRACT_JS = `(() => {
  const href = location.href || "";
  const bodyText = (document.body && document.body.innerText) ? document.body.innerText : "";
  const hasLoginIframe = !!document.querySelector('iframe[src*="passport.goofish.com"], iframe[src*="mini_login"]');
  const hasVerifyGate = /baxia|punish|verify|sec/i.test(href) || /(拖动下方滑块|安全验证|人机验证)/.test(bodyText);
  const guessEl = Array.from(document.querySelectorAll("div, h2, h3, span, p")).find(
    el => el.children.length === 0 && /^(猜你喜欢|为你推荐|相关推荐)$/.test((el.textContent || "").trim())
  );
  const anchors = Array.from(document.querySelectorAll('a[href*="item?id="], a[href*="/item?"]'));
  const seen = new Set();
  const items = [];
  const cityRe = /(北京|上海|天津|重庆|广东|深圳|广州|杭州|浙江|江苏|南京|苏州|四川|成都|湖北|武汉|陕西|西安|福建|厦门|福州|山东|青岛|济南|湖南|长沙|河南|郑州|辽宁|沈阳|大连|安徽|合肥|河北|山西|吉林|黑龙江|云南|昆明|贵州|江西|广西|海南|甘肃|宁夏|青海|新疆|内蒙古|西藏)/;
  const condRe = /(全新未拆封|全新|几乎全新|99新|98新|95新|9成新|8成新|轻微使用|明显使用)/;
  const timeRe = /(刚刚|\\d+分钟前|\\d+小时前|\\d+天前|\\d{4}-\\d{2}-\\d{2})/;
  for (const a of anchors) {
    if (guessEl && (guessEl.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    const rawHref = a.getAttribute("href") || a.href || "";
    const idMatch = rawHref.match(/[?&]id=(\\d+)/);
    if (!idMatch) continue;
    const id = idMatch[1];
    if (seen.has(id)) continue;
    seen.add(id);
    const fullUrl = "https://www.goofish.com/item?id=" + id;
    const text = (a.innerText || "").trim();
    const lines = text.split(/\\n+/).map(s => s.trim()).filter(Boolean);
    let price = null;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^[¥￥]\\s*(\\d+(?:\\.\\d+)?)$/);
      if (m) { price = Number(m[1]); break; }
      if (/^[¥￥]$/.test(lines[i]) && lines[i + 1] && /^\\d+(?:\\.\\d+)?$/.test(lines[i + 1])) {
        price = Number(lines[i + 1]); break;
      }
      const m2 = lines[i].match(/[¥￥]\\s*(\\d+(?:\\.\\d+)?)/);
      if (m2) { price = Number(m2[1]); break; }
    }
    const imgAlt = (a.querySelector("img")?.getAttribute("alt") || "").trim();
    const titleCandidates = lines.filter(l =>
      l.length >= 4 &&
      !/^[¥￥]?\\d+(?:\\.\\d+)?$/.test(l) &&
      !/^\\d+人想要$/.test(l) &&
      !/^(包邮|验货宝|信用极好|信用优秀|鱼小铺|验货担保|芝麻信用|闲鱼严选|同城|自提)$/.test(l) &&
      !(l.length <= 4 && cityRe.test(l))
    );
    const title = (titleCandidates.sort((x, y) => y.length - x.length)[0] || imgAlt || "").slice(0, 300);
    if (!title) continue;
    const locLine = lines.find(l => l.length <= 12 && cityRe.test(l)) || "";
    const location = (locLine.match(cityRe)?.[1] || "").slice(0, 40);
    const condMatch = text.match(condRe)?.[1] || "";
    const condition = condMatch === "全新未拆封" || condMatch === "全新"
      ? "全新"
      : /^(几乎全新|99新|98新)$/.test(condMatch)
        ? "几乎全新"
        : /^(95新|9成新|轻微使用)$/.test(condMatch)
          ? "轻微使用"
          : condMatch ? "明显使用" : "";
    const freeShipping = /包邮/.test(text) ? true : null;
    const sellerType = /(鱼小铺|商家|企业|官方|工作室|严选|自营|专营)/.test(text) ? "merchant" : "personal";
    const creditMatch = text.match(/(?:卖家)?(信用极好|信用优秀|信用良好|信用一般|信用较差|未授权芝麻信用)/);
    const sellerCredit = creditMatch ? creditMatch[1] : "";
    const hasEscrow = /(验货宝|验货担保|描述不符包邮退|闲鱼严选)/.test(text);
    const publishedAt = text.match(timeRe)?.[1] || null;
    items.push({ url: fullUrl, title, price, location, condition, freeShipping, sellerType, sellerCredit, hasEscrow, publishedAt, rawText: text.slice(0, 400) });
    if (items.length >= 25) break;
  }
  const needsLogin = items.length === 0 && (hasLoginIframe || /login|passport/i.test(href));
  const blocked = items.length === 0 && hasVerifyGate;
  const noResults = items.length === 0 && !needsLogin && !blocked && /小闲鱼没有找到你想要的宝贝|没有找到相关宝贝/.test(bodyText);
  return JSON.stringify({ href, needsLogin, blocked, noResults, count: items.length, items });
})()`;

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

type CdpTarget = { id: string; type: string; url: string; webSocketDebuggerUrl?: string };

async function listCdpPages(port: number): Promise<CdpTarget[] | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    const all = (await res.json()) as CdpTarget[];
    return all.filter((t) => t.type === "page" && !!t.webSocketDebuggerUrl);
  } catch {
    return null;
  }
}

async function openWs(wsUrl: string): Promise<WebSocket> {
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((ok, err) => {
    const t = setTimeout(() => err(new Error("连接后台页面超时")), 5000);
    ws.addEventListener("open", () => {
      clearTimeout(t);
      ok();
    });
    ws.addEventListener("error", () => {
      clearTimeout(t);
      err(new Error("连接后台页面失败"));
    });
  });
  return ws;
}

async function cdpSend(ws: WebSocket, id: number, method: string, params: Record<string, unknown> = {}) {
  return new Promise<Record<string, unknown>>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      ws.removeEventListener("message", onMsg);
      rejectPromise(new Error(`CDP ${method} 超时`));
    }, 10000);
    const onMsg = (ev: MessageEvent) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          result?: Record<string, unknown>;
          error?: { message?: string };
        };
        if (msg.id !== id) return;
        clearTimeout(timer);
        ws.removeEventListener("message", onMsg);
        if (msg.error) rejectPromise(new Error(msg.error.message || "CDP 执行失败"));
        else resolvePromise(msg.result ?? {});
      } catch {
        /* ignore */
      }
    };
    ws.addEventListener("message", onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

function killStaleWorker() {
  try {
    execFileSync("pkill", ["-f", "xianyu-chrome-profile"], { stdio: "ignore" });
  } catch {
    /* ignore if none running */
  }
}

async function ensurePersistentWorker(minimized: boolean): Promise<CdpTarget> {
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  const existing = await listCdpPages(WORKER_CDP_PORT);
  if (existing && existing.length > 0) {
    return existing[0]!;
  }
  if (!fs.existsSync(CHROME_BIN)) throw new Error("未找到 Google Chrome，请先安装后再使用闲鱼检索。");
  // If Chrome is running on the profile with 0 open windows/pages, cleanly restart it
  if (existing && existing.length === 0) {
    killStaleWorker();
    await sleep(300);
  }
  const args = [
    `--remote-debugging-port=${WORKER_CDP_PORT}`,
    `--user-data-dir=${PROFILE_DIR}`,
    "--no-first-run",
    "--no-default-browser-check",
    ...(minimized ? ["--window-position=-2400,-2400", "--window-size=1280,900"] : ["--window-size=1100,820"]),
    minimized ? "about:blank" : "https://www.goofish.com/",
  ];
  const child = spawn(CHROME_BIN, args, { detached: true, stdio: "ignore" });
  await new Promise<void>((resolve, reject) => {
    child.on("error", (err) => reject(new Error(`启动闲鱼 Chrome 失败：${err.message}`)));
    child.once("spawn", resolve);
  });
  child.unref();

  for (let i = 0; i < 40; i++) {
    const pages = await listCdpPages(WORKER_CDP_PORT);
    if (pages && pages.length > 0) {
      const target = pages[0]!;
      if (minimized && target.webSocketDebuggerUrl) {
        try {
          const ws = await openWs(target.webSocketDebuggerUrl);
          try {
            const win = (await cdpSend(ws, 1, "Browser.getWindowForTarget")) as { windowId?: number };
            if (win.windowId) {
              await cdpSend(ws, 2, "Browser.setWindowBounds", {
                windowId: win.windowId,
                bounds: { windowState: "minimized" },
              });
            }
          } finally {
            ws.close();
          }
        } catch {
          /* ignore minimize failure */
        }
      }
      return target;
    }
    await sleep(200);
  }
  throw new Error("启动本机闲鱼后台 Chrome 失败，请确认已安装 Google Chrome。");
}

export async function openXianyuLoginWindow(): Promise<{ ok: boolean; message: string }> {
  if (process.platform !== "darwin") {
    return { ok: false, message: "一键登录窗口仅支持 macOS。" };
  }
  const target = await ensurePersistentWorker(false);
  if (target.webSocketDebuggerUrl) {
    const ws = await openWs(target.webSocketDebuggerUrl);
    try {
      const win = (await cdpSend(ws, 1, "Browser.getWindowForTarget").catch(() => ({}))) as { windowId?: number };
      if (win.windowId) {
        await cdpSend(ws, 2, "Browser.setWindowBounds", {
          windowId: win.windowId,
          bounds: { windowState: "normal", left: 120, top: 80, width: 1100, height: 820 },
        }).catch(() => {});
      }
      await cdpSend(ws, 3, "Page.navigate", { url: "https://www.goofish.com/" }).catch(() => {});
    } finally {
      ws.close();
    }
  }
  return {
    ok: true,
    message: "已打开闲鱼登录窗口，扫码登录后可最小化该窗口（不用关闭）；以后每次点检索都会在后台静默复用、不再弹窗。",
  };
}

type ScrapeOutcome = {
  needsLogin: boolean;
  blocked: boolean;
  noResults: boolean;
  items: RawCard[];
};

async function scrapeInPlace(target: CdpTarget, url: string): Promise<ScrapeOutcome> {
  if (!target.webSocketDebuggerUrl) throw new Error("未找到可用的后台页面目标");
  const ws = await openWs(target.webSocketDebuggerUrl);
  let seq = 1;
  try {
    // Keep worker window minimized so navigating NEVER pops up in front of the user
    const win = (await cdpSend(ws, seq++, "Browser.getWindowForTarget").catch(() => ({}))) as {
      windowId?: number;
    };
    if (win.windowId) {
      await cdpSend(ws, seq++, "Browser.setWindowBounds", {
        windowId: win.windowId,
        bounds: { windowState: "minimized" },
      }).catch(() => {});
    }
    await cdpSend(ws, seq++, "Page.enable");
    await cdpSend(ws, seq++, "Page.navigate", { url });
    await sleep(2800);
    for (let attempt = 0; attempt < 9; attempt++) {
      const res = (await cdpSend(ws, seq++, "Runtime.evaluate", {
        expression: EXTRACT_JS,
        returnByValue: true,
      })) as { result?: { value?: string } };
      const rawVal = res.result?.value;
      if (rawVal) {
        const parsed = JSON.parse(rawVal) as ScrapeOutcome;
        if (parsed.items.length >= 8 || (parsed.items.length > 0 && attempt >= 4)) {
          return parsed;
        }
        if ((parsed.needsLogin || parsed.blocked || parsed.noResults) && attempt >= 2) {
          return parsed;
        }
      }
      await sleep(1100);
    }
    return { needsLogin: false, blocked: false, noResults: false, items: [] };
  } finally {
    ws.close();
  }
}

function median(nums: number[]): number | null {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : Math.round(((s[mid - 1]! + s[mid]!) / 2) * 100) / 100;
}

function assessRisk(item: RawCard, refPrice: number | null): {
  riskLevel: "low" | "medium" | "high";
  riskNotes: string[];
  whyGood: string;
} {
  const text = `${item.title} ${item.rawText}`;
  const notes: string[] = [];
  let level: "low" | "medium" | "high" = "low";
  const bump = (next: "medium" | "high") => {
    if (next === "high" || level === "low") level = next;
  };

  // Seller reputation risk evaluation (strictly factual based on live card signals)
  if (/信用较差|信用一般|未授权芝麻信用|差评|纠纷|新号|未实名/.test(`${item.sellerCredit} ${text}`)) {
    notes.push(`【卖家信誉：高风险】检测到「${item.sellerCredit || "低信誉/异常账号"}」信号，交易风险高，建议跳过或强制走验货宝`);
    bump("high");
  } else if (item.sellerType === "merchant") {
    const creditTag = item.sellerCredit ? `（页面标「${item.sellerCredit}」）` : "（未展示信用等级）";
    notes.push(`【卖家信誉：中风险】疑似商家/鱼小铺账号${creditTag}，需留意批量翻新、改机与退换规则${item.hasEscrow ? "，支持验货宝/担保" : ""}`);
    bump("medium");
  } else if (item.sellerCredit === "信用极好" || item.sellerCredit === "信用优秀") {
    notes.push(`【卖家信誉：低风险】页面标注「${item.sellerCredit}」${item.hasEscrow ? "且支持验货宝/退换保障" : ""}，基础信誉较好；下单前仍建议查看主页近期评价`);
  } else if (item.sellerCredit === "信用良好") {
    notes.push("【卖家信誉：中风险】页面标注「信用良好」（非极好/优秀），建议点进主页核查注册时长、历史成交数与差评记录");
    bump("medium");
  } else {
    notes.push("【卖家信誉：待核查】搜索卡片未展示芝麻信用等级，点进详情页务必核对芝麻信用（优先「信用极好」）、实人认证与近期评价，警惕新号/零成交账号");
    bump("medium");
  }

  if (/(加微信|加v|加V|vx|威信|企鹅|站外|私下交易|先款|定金|不走平台|拒走平台|拒验货)/i.test(text)) {
    notes.push("出现站外引流/先款/拒走平台担保词，存在较高交易风险");
    bump("high");
  }
  if (/(扩容|黑解|有锁|ID锁|隐藏ID|找回|无面容|炸机|主板修过|进水|烧屏|碎屏|配件机|尸体|不退不换|屏幕有线|屏线)/i.test(text)) {
    notes.push("商品描述包含暗病/屏线/拆修/锁机或配件机关键词，务必核实机况");
    bump("high");
  }
  if (/(换过屏|换过电池|换过.*玻璃|更换后壳|后壳有裂|屏幕.*老化|透图|轻微划痕|磕碰|瑕疵|无箱说|无原装|成色一般|二修|壳大花|屏大花|边框有伤)/i.test(text)) {
    notes.push("提及外观瑕疵、屏幕老化/透图或维修更换记录，购买前请核对实拍细节");
    bump("medium");
  }

  let discountPct: number | null = null;
  if (item.price !== null && refPrice && refPrice > 0) {
    discountPct = Math.round(((refPrice - item.price) / refPrice) * 100);
    if (discountPct >= 35) {
      notes.push(`标价低于同批中位价约 ${discountPct}%，异常低价需严防引流或暗病`);
      bump("high");
    } else if (discountPct >= 20) {
      notes.push(`标价低于同批中位价约 ${discountPct}%，性价比突出但建议走验货宝/核实实拍`);
      bump("medium");
    }
  }

  const reasons: string[] = [];
  if (discountPct !== null && discountPct > 0 && refPrice) {
    reasons.push(`低于同批中位价 ¥${refPrice}（约省 ${discountPct}%）`);
  } else if (item.price !== null) {
    reasons.push(`标价 ¥${item.price}`);
  }
  if (item.sellerCredit) reasons.push(item.sellerCredit);
  if (item.hasEscrow) reasons.push("验货宝/保障");
  if (item.condition) reasons.push(item.condition);
  if (item.freeShipping) reasons.push("包邮");
  if (item.sellerType === "personal") reasons.push("个人卖家");
  const whyGood = reasons.join(" · ") || "实时在售商品";

  return { riskLevel: level, riskNotes: notes, whyGood };
}

function splitMultiTerms(raw: string): string[] {
  return [...new Set(raw.split(/[,，、+＋/／;；|\n]+/).map((s) => s.trim()).filter(Boolean))];
}

export async function searchXianyuViaChrome(
  filter: XianyuFilterInput,
  today: string,
): Promise<{ ok: true; listings: XianyuScrapedListing[]; note: string } | { ok: false; note: string }> {
  if (process.platform !== "darwin") {
    return { ok: false, note: "自动后台检索仅支持 macOS；其他系统请使用 JSON 导入。" };
  }

  const kwTerms = splitMultiTerms(filter.keyword).slice(0, 5);
  const catTerms = filter.categories.slice(0, 4).map((c) => (c === "其他" ? "数码" : c));
  // Support combining multi-keywords (e.g. 小米 + 华为) and optional selected categories
  const queries: { query: string; label: string }[] =
    kwTerms.length > 0
      ? kwTerms.map((k) => ({
          query: catTerms.length === 1 && !k.includes(catTerms[0]!) ? `${k} ${catTerms[0]}` : k,
          label: k,
        }))
      : catTerms.map((c) => ({ query: c, label: c }));

  if (queries.length === 0) {
    return { ok: false, note: "请先选择至少一个数码类别或填写关键词（支持用顿号/逗号/+添加多个设备）。" };
  }

  let target: CdpTarget;
  try {
    target = await ensurePersistentWorker(true);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, note: msg };
  }

  const excludeTerms = splitMultiTerms(filter.excludeKeywords ?? "").map((s) => s.toLowerCase());
  const locFilter = (filter.location ?? "").trim();

  const perQueryScored: { listing: XianyuScrapedListing; discountPct: number; riskRank: number }[][] = [];
  let totalRaw = 0;
  const medianNotes: string[] = [];

  for (const { query, label } of queries) {
    const url = "https://www.goofish.com/search?q=" + encodeURIComponent(query);
    let result: ScrapeOutcome;
    try {
      result = await scrapeInPlace(target, url);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, note: `后台检索闲鱼失败：${msg.slice(0, 160)}` };
    }

    if (result.needsLogin) {
      return {
        ok: false,
        note: "闲鱼要求先登录账号才能返回真实搜索结果（未抓取「猜你喜欢」凑数）。请点上方「登录闲鱼账号（仅需一次）」扫码登录一次，登录态会自动保存。",
      };
    }
    if (result.blocked) {
      return {
        ok: false,
        note: "闲鱼触发了人机安全验证，未强行绕过。请点「登录闲鱼账号（仅需一次）」在闲鱼窗口手动通过验证后，再回本页点击检索。",
      };
    }

    totalRaw += result.items.length;
    const filtered = result.items.filter((item) => {
      if (filter.priceMin !== null && (item.price === null || item.price < filter.priceMin)) return false;
      if (filter.priceMax !== null && (item.price === null || item.price > filter.priceMax)) return false;
      if (filter.freeShippingOnly && item.freeShipping !== true) return false;
      if (filter.goodCreditOnly && item.sellerCredit !== "信用极好" && item.sellerCredit !== "信用优秀") return false;
      if (filter.escrowOnly && !item.hasEscrow) return false;
      if (filter.sellerType !== "any" && item.sellerType !== filter.sellerType) return false;
      if (filter.conditions.length > 0 && (!item.condition || !filter.conditions.includes(item.condition))) return false;
      if (locFilter && !`${item.location} ${item.rawText}`.includes(locFilter)) return false;
      if (excludeTerms.length > 0) {
        const lower = `${item.title} ${item.rawText}`.toLowerCase();
        if (excludeTerms.some((ex) => lower.includes(ex))) return false;
      }
      return true;
    });

    if (filtered.length === 0) continue;

    // Compute per-device/per-query median independently so 小米 and 华为 never distort each other's ref price
    const prices = filtered.map((i) => i.price).filter((p): p is number => p !== null && p > 0);
    const refPrice = median(prices);
    if (refPrice) medianNotes.push(`${label}中位 ¥${refPrice}`);
    const refSource = refPrice
      ? `${today} 闲鱼「${label}」在售 ${prices.length} 条价格中位数（后台静默检索）`
      : "";

    const scored = filtered.map((item) => {
      const risk = assessRisk(item, refPrice);
      const discountPct =
        item.price !== null && refPrice && refPrice > 0 ? ((refPrice - item.price) / refPrice) * 100 : -999;
      return {
        listing: {
          title: item.title,
          category: label,
          price: item.price,
          condition: item.condition,
          location: item.location,
          publishedAt: item.publishedAt,
          url: item.url,
          marketRefPrice: refPrice,
          marketRefSource: refSource,
          whyGood: risk.whyGood,
          riskLevel: risk.riskLevel,
          riskNotes: risk.riskNotes,
          sellerType: item.sellerType,
          freeShipping: item.freeShipping,
        } satisfies XianyuScrapedListing,
        discountPct,
        riskRank: risk.riskLevel === "low" ? 0 : risk.riskLevel === "medium" ? 1 : 2,
      };
    });

    scored.sort((a, b) => {
      if (filter.sort === "priceAsc") return (a.listing.price ?? Infinity) - (b.listing.price ?? Infinity);
      if (filter.sort === "newest") return (b.listing.publishedAt ?? "").localeCompare(a.listing.publishedAt ?? "");
      if (a.riskRank !== b.riskRank) return a.riskRank - b.riskRank;
      return b.discountPct - a.discountPct;
    });

    perQueryScored.push(scored);
  }

  if (totalRaw === 0) {
    return {
      ok: false,
      note: `后台已搜索「${queries.map((q) => q.label).join(" + ")}」但未找到匹配商品（或闲鱼登录已过期），已保留原批次。`,
    };
  }

  // Fairly interleave top listings from every searched keyword/device (up to 24 total)
  const perCap = Math.max(5, Math.floor(24 / Math.max(1, perQueryScored.length)));
  const seenUrl = new Set<string>();
  const top: XianyuScrapedListing[] = [];
  for (let round = 0; round < perCap && top.length < 24; round++) {
    for (const bucket of perQueryScored) {
      const entry = bucket[round];
      if (!entry || seenUrl.has(entry.listing.url)) continue;
      seenUrl.add(entry.listing.url);
      top.push(entry.listing);
      if (top.length >= 24) break;
    }
  }

  if (top.length === 0) {
    return {
      ok: false,
      note: `后台共抓到 ${totalRaw} 条闲鱼商品，但按当前价格/地区/排除词/信誉/包邮等筛选条件过滤后无匹配条目，已保留原批次；可适当放宽条件重试。`,
    };
  }

  const note = `${today} 后台静默检索「${queries.map((q) => q.label).join(" + ")}」，共获取 ${top.length} 条在售商品${
    medianNotes.length ? `（${medianNotes.join("，")}）` : ""
  }。`;

  return { ok: true, listings: top, note };
}

export type XianyuValuePick = XianyuScrapedListing & {
  discountPct: number | null;
  valueScore: number;
  sellerCredit: string;
};

const VALUE_SWEEP_POOL: { category: string; query: string; minPrice: number }[] = [
  { category: "手机", query: "个人闲置 手机 几乎全新", minPrice: 300 },
  { category: "笔记本电脑", query: "个人闲置 笔记本电脑 轻薄本", minPrice: 800 },
  { category: "平板", query: "个人闲置 iPad 平板 几乎全新", minPrice: 400 },
  { category: "耳机/音响", query: "个人闲置 AirPods 降噪耳机 几乎全新", minPrice: 120 },
  { category: "相机/镜头", query: "个人闲置 微单 相机 镜头 几乎全新", minPrice: 600 },
  { category: "游戏机/掌机", query: "个人闲置 Switch PS5 掌机", minPrice: 400 },
  { category: "显卡/硬件", query: "个人闲置 显卡 RTX SSD 内存", minPrice: 200 },
  { category: "显示器", query: "个人闲置 显示器 4K 高刷 几乎全新", minPrice: 300 },
  { category: "键鼠外设", query: "个人闲置 机械键盘 罗技鼠标 几乎全新", minPrice: 100 },
  { category: "智能手表", query: "个人闲置 Apple Watch 华为手表 几乎全新", minPrice: 250 },
];

let sweepRotation = 0;

export async function sweepXianyuValuePicks(
  today: string,
): Promise<{ ok: true; items: XianyuValuePick[]; categories: string[]; note: string } | { ok: false; note: string }> {
  if (process.platform !== "darwin") {
    return { ok: false, note: "自动巡检全平台闲鱼性价比好物仅支持 macOS。" };
  }

  let target: CdpTarget;
  try {
    target = await ensurePersistentWorker(true);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, note: msg };
  }

  // Scan 8 diverse categories per sweep (rotating across all 10 categories)
  const batch: typeof VALUE_SWEEP_POOL = [];
  for (let i = 0; i < 8; i++) {
    batch.push(VALUE_SWEEP_POOL[(sweepRotation + i) % VALUE_SWEEP_POOL.length]!);
  }
  sweepRotation = (sweepRotation + 2) % VALUE_SWEEP_POOL.length;

  const pickedAll: XianyuValuePick[] = [];
  const scannedCats: string[] = [];
  let sawNeedsLogin = false;
  let sawBlocked = false;

  for (const slot of batch) {
    const url = "https://www.goofish.com/search?q=" + encodeURIComponent(slot.query);
    let result: ScrapeOutcome;
    try {
      result = await scrapeInPlace(target, url);
    } catch {
      continue;
    }
    if (result.needsLogin) {
      sawNeedsLogin = true;
      break;
    }
    if (result.blocked) {
      sawBlocked = true;
      break;
    }
    if (result.items.length === 0) continue;
    scannedCats.push(slot.category);

    const validPriceItems = result.items.filter((i) => i.price !== null && i.price >= slot.minPrice);
    const prices = validPriceItems.map((i) => i.price!);
    const refPrice = median(prices);
    if (!refPrice) continue;
    const refSource = `${today} 闲鱼「${slot.category}」在售 ${prices.length} 条价格中位数`;

    const scoredCat: XianyuValuePick[] = [];
    for (const item of validPriceItems) {
      const risk = assessRisk(item, refPrice);
      const discountPct = Math.round(((refPrice - item.price!) / refPrice) * 100);
      if (risk.riskLevel === "high" || discountPct > 50 || discountPct < -10) continue;

      // Score based on discount, seller credit, condition and escrow
      let valueScore = 46;
      if (discountPct >= 15 && discountPct <= 35) valueScore += 22;
      else if (discountPct >= 8 && discountPct < 15) valueScore += 15;
      else if (discountPct > 35 && discountPct <= 50) valueScore += 12;
      else if (discountPct >= 0) valueScore += 8;
      else if (discountPct < -5) valueScore -= 8;

      if (item.sellerCredit === "信用极好") valueScore += 14;
      else if (item.sellerCredit === "信用优秀") valueScore += 10;
      if (item.sellerType === "personal") valueScore += 6;
      if (item.hasEscrow) valueScore += 5;
      if (item.freeShipping) valueScore += 3;
      if (item.condition === "全新" || item.condition === "几乎全新") valueScore += 5;
      if (risk.riskLevel === "low") valueScore += 5;

      const reasonParts: string[] = [];
      if (discountPct > 0) reasonParts.push(`低于同品类中位价 ¥${refPrice} 约 ${discountPct}%`);
      else if (discountPct >= -5) reasonParts.push(`接近同品类参考价 ¥${refPrice}`);
      else reasonParts.push(`高于同品类中位价 ¥${refPrice} 约 ${-discountPct}%`);
      if (item.sellerCredit) reasonParts.push(item.sellerCredit);
      if (item.condition) reasonParts.push(item.condition);
      if (item.freeShipping) reasonParts.push("包邮");
      if (item.sellerType === "personal") reasonParts.push("个人闲置");

      scoredCat.push({
        title: item.title,
        category: slot.category,
        price: item.price,
        condition: item.condition,
        location: item.location,
        publishedAt: item.publishedAt,
        url: item.url,
        marketRefPrice: refPrice,
        marketRefSource: refSource,
        whyGood: `高性价比推荐：${reasonParts.join(" · ")}`,
        riskLevel: risk.riskLevel,
        riskNotes: risk.riskNotes,
        sellerType: item.sellerType,
        sellerCredit: item.sellerCredit,
        freeShipping: item.freeShipping,
        discountPct,
        valueScore: Math.min(98, valueScore),
      });
    }

    scoredCat.sort((a, b) => b.valueScore - a.valueScore);
    pickedAll.push(...scoredCat.slice(0, 4));
  }

  if (sawNeedsLogin) {
    return {
      ok: false,
      note: "闲鱼登录态未就绪，请先切换到「筛选检索」点「登录闲鱼账号（仅需一次）」扫码登录，再回来巡检性价比好物。",
    };
  }
  if (sawBlocked) {
    return {
      ok: false,
      note: "闲鱼触发了人机安全验证（未强行绕过），请稍后再试；已保留上一批好物推荐。",
    };
  }

  const dedup = new Map<string, XianyuValuePick>();
  for (const it of pickedAll) {
    if (!dedup.has(it.url)) dedup.set(it.url, it);
  }
  const finalItems = [...dedup.values()].sort((a, b) => b.valueScore - a.valueScore).slice(0, 30);

  if (finalItems.length === 0) {
    return {
      ok: false,
      note: "本轮全平台巡检未筛出符合安全与性价比门槛的在售商品（高风险与疑似引流帖已自动剔除），已保留上一批推荐。",
    };
  }

  const note = `${today} 自动巡检全平台 ${scannedCats.length} 大品类（${scannedCats.join(" / ")}），剔除高风险与低价引流后精选 ${finalItems.length} 件高性价比好物。`;
  return { ok: true, items: finalItems, categories: scannedCats, note };
}
