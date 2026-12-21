import { z } from "zod";
import { get, put } from "../db";
import { decodeHtml, toChinese } from "./fetcher";

const cacheKey = "ai_plans_cache_v2";
const fortnight = 14 * 86400000;
const validUrl = (s: string) => /^https?:\/\/[^\s\\]+$/i.test(s) && URL.canParse(s) &&
  !new URL(s).username && !new URL(s).password;
const url = z.string().refine(validUrl);
const price = z.number().nonnegative();
const tierSchema = z.object({
  name: z.string().min(1),
  currency: z.enum(["USD", "CNY"]),
  billingUnit: z.enum(["/月", "/人/月", "按量计费"]),
  monthlyPrice: price.nullable(),
  annualMonthlyPrice: price.nullable(),
  perMillion: z.object({ input: price, output: price, cached: price.optional() }).optional(),
  tierSummary: z.string().min(1),
  models: z.array(z.string().min(1).max(60)).max(12).default([]),
  features: z.array(z.string().min(1).max(240)).max(16).default([]),
  inheritsFrom: z.string().max(80).nullable().default(null),
  promoHighlight: z.string().nullable(),
}).refine(t => t.billingUnit === "按量计费"
  ? t.perMillion && t.monthlyPrice === null && t.annualMonthlyPrice === null
  : !t.perMillion && (t.monthlyPrice !== null || t.annualMonthlyPrice !== null));
type Tier = z.infer<typeof tierSchema>;

const infoSchema = z.object({
  id: z.string(), name: z.string(), category: z.enum(["chat", "coding", "search"]),
  domesticPay: z.boolean(), paymentNote: z.string(), pricingUrl: url, websiteUrl: url.optional(),
  positioning: z.string(), differences: z.string(), recommendation: z.string(),
});
type Info = z.infer<typeof infoSchema>;
const platformSchema = infoSchema.extend({
  priceStatus: z.enum(["verified", "link_only"]), verifiedAt: z.iso.datetime().nullable(),
  priceNote: z.string(), tiers: z.array(tierSchema), promoHighlight: z.string().nullable(),
}).refine(p => p.priceStatus === "verified"
  ? p.tiers.length > 0 && p.verifiedAt !== null
  : !p.tiers.length && p.verifiedAt === null && p.promoHighlight === null);

const promoSchema = z.object({
  title: z.string().min(1), platformHint: z.string(), summary: z.string().min(1),
  source: z.string().min(1), url, publishedAt: z.iso.datetime(),
  domesticEligible: z.boolean(), eligibilityNote: z.string(),
});
type Promo = z.infer<typeof promoSchema>;

export const aiPlansSchema = z.object({
  fetchedAt: z.iso.datetime(), usdToCny: z.number().positive().nullable(),
  platforms: z.array(platformSchema).min(1), promos: z.array(promoSchema).max(12),
});
type Board = z.infer<typeof aiPlansSchema>;

const overseas = "需海外支付方式 / 国内直付受限。";
const domestic = "支持微信/支付宝等国内方式直付，具体渠道以结算页为准。";
const catalog: Info[] = [
  {
    id: "openai", name: "ChatGPT（OpenAI）", category: "chat", domesticPay: false,
    pricingUrl: "https://openai.com/chatgpt/pricing/",
    positioning: "用 GPT 系列模型写作、分析文件、生成图片，也能辅助编程。",
    differences: "免费版可日常问答，付费档主要增加工具、上传与深度研究的用量。",
    recommendation: "偶尔改稿可先用免费版，经常分析长文档再比较付费额度。",
    paymentNote: overseas + "先确认账号地区受支持。ChatGPT 会员与 API 账单分开。",
  },
  {
    id: "claude", name: "Claude（Anthropic）", category: "chat", domesticPay: false,
    pricingUrl: "https://claude.com/pricing",
    positioning: "Claude 系列适合长文梳理、写作和使用 Claude Code 修改代码。",
    differences: "免费版有用量上限。付费档扩充额度和模型选择，团队档提供成员管理。",
    recommendation: "日常文档可先试免费版。频繁用完额度时，再比较个人档和团队席位。",
    paymentNote: overseas + "税费和可用功能受账单地区影响，团队按席位计费。",
  },
  {
    id: "google", name: "Google AI / Gemini（Google One）", category: "chat", domesticPay: false,
    pricingUrl: "https://one.google.com/about/google-ai-plans/",
    positioning: "Gemini 多模态助手与 Gmail、文档和 Google 云端存储协同使用。",
    differences: "免费版提供基础对话，付费计划增加模型用量、存储和办公应用功能。",
    recommendation: "常用 Google 办公套件或需要扩容时，合并比较存储与 AI 的成本。",
    paymentNote: overseas + "不同地区的价格和组合权益有差异，学生优惠需另核资格。",
  },
  {
    id: "cursor", name: "Cursor 编程助手", category: "coding", domesticPay: false,
    pricingUrl: "https://cursor.com/pricing",
    positioning: "在代码编辑器内借助多种模型补全代码、理解仓库并执行跨文件修改。",
    differences: "免费体验有用量限制，付费版本主要扩展智能体和模型用量。",
    recommendation: "经常让智能体处理整个项目时，重点比较用量限制和超额成本。",
    paymentNote: overseas + "确认落地页仍提供 Cursor 产品，并核对额外用量开关。",
  },
  {
    id: "github", name: "GitHub Copilot 编程助手", category: "coding", domesticPay: false,
    pricingUrl: "https://github.com/features/copilot/plans",
    positioning: "将多模型代码补全、对话、智能体和代码审查接入开发工具与 GitHub。",
    differences: "免费版限制补全和对话次数，付费版增加可用模型、智能体和使用额度。",
    recommendation: "只需偶尔补全可先用免费版。高频审查代码时关注每档包含的额度。",
    paymentNote: overseas + "学校或组织可能已提供权益，学生计划需通过资格验证。",
  },
  {
    id: "perplexity", name: "Perplexity 智能搜索", category: "search", domesticPay: false,
    pricingUrl: "https://www.perplexity.ai/pro",
    positioning: "通过联网检索和多模型问答汇总资料，答案附来源便于核对。",
    differences: "免费版适合日常搜索，付费版通常提高深度检索和文件分析额度。",
    recommendation: "经常做行业研究或比对多个出处时更实用，引用前仍应核对原文。",
    paymentNote: overseas + "核对订阅地区、试用到期时间和自动续费设置。",
  },
  {
    id: "trae", name: "Trae 国际版", category: "coding", domesticPay: false,
    pricingUrl: "https://www.trae.ai/pricing",
    positioning: "面向海外的多模型编程环境，支持自动补全和智能体执行开发任务。",
    differences: "免费档限制模型和用量，付费档主要增加可用额度与并行任务数。",
    recommendation: "需要海外模型或云端开发时，可先用小项目评估额度消耗。",
    paymentNote: overseas + "国际版与国内版分别核价，实际支付渠道取决于账号地区。",
  },
  {
    id: "traecn", name: "Trae 国内版（字节跳动）", category: "coding", domesticPay: true,
    pricingUrl: "https://www.trae.cn/pricing",
    positioning: "使用豆包、DeepSeek 等模型辅助开发，支持中文指令和云端任务。",
    differences: "免费版提供基础积分，会员增加积分、任务并发和高峰期优先级。",
    recommendation: "按每月实际使用的积分选档，长期使用应比较续费价。",
    paymentNote: domestic + "首月和低至价有适用条件，续费前核对实际扣款。",
  },
  {
    id: "deepseek", name: "DeepSeek（深度求索）", category: "chat", domesticPay: true,
    pricingUrl: "https://api-docs.deepseek.com/quick_start/pricing",
    positioning: "DeepSeek 系列支持中文推理、数学、写作和代码生成。",
    differences: "网页与 App 免费对话，API 按 Token 计费，输入、输出和缓存命中分别计价。",
    recommendation: "日常问答直接使用网页或 App。接入程序时按实际输入输出量估算开销。",
    paymentNote: domestic + "API 充值用于接口调用，表中价格按官网原币种展示。",
  },
  {
    id: "kimi", name: "Kimi（月之暗面）", category: "chat", domesticPay: true,
    pricingUrl: "https://platform.moonshot.cn/docs/pricing/chat", websiteUrl: "https://www.kimi.com/",
    positioning: "Kimi 系列适合长文档阅读、资料汇总和多步骤任务。",
    differences: "对话端免费额度和会员权益以官网为准。开放平台按模型和 Token 另行收费。",
    recommendation: "偶尔阅读报告可先用对话端。批量处理文件时比较 API 与缓存成本。",
    paymentNote: domestic + "下列接口费用与 Kimi 会员、编程套餐分开结算。",
  },
  {
    id: "qwen", name: "通义千问 / 阿里云百炼", category: "chat", domesticPay: true,
    pricingUrl: "https://help.aliyun.com/zh/model-studio/billing-for-model-studio",
    positioning: "千问系列覆盖对话、多模态和编程，可通过阿里云百炼接入应用。",
    differences: "对话端可免费体验，百炼 API 根据模型、部署区域和上下文长度计费。",
    recommendation: "原型阶段先用小规模请求对比效果，再按实际输入长度选择模型。",
    paymentNote: domestic + "云账号的免费额度受地域和有效期限制，建议设置预算提醒。",
  },
  {
    id: "bigmodel", name: "智谱清言 / BigModel", category: "chat", domesticPay: true,
    pricingUrl: "https://open.bigmodel.cn/pricing",
    positioning: "智谱 GLM 系列提供中文对话、推理、编程和多模态能力。",
    differences: "清言的免费体验和会员权益面向个人，开放平台另有模型调用计费规则。",
    recommendation: "日常问答先用清言，自建应用再对比各模型的输入和输出成本。",
    paymentNote: domestic + "确认购买的是清言会员、编程套餐还是开放平台额度。",
  },
  {
    id: "doubao", name: "豆包 / 火山方舟", category: "chat", domesticPay: true,
    pricingUrl: "https://www.volcengine.com/docs/82379/1544106",
    positioning: "豆包系列覆盖对话、文案和多媒体生成，火山方舟提供开发接口。",
    differences: "豆包客户端可免费体验，方舟按模型和用量收费，音视频有独立规则。",
    recommendation: "日常创作用客户端，批量接入前用典型样本测算每次生成的成本。",
    paymentNote: domestic + "方舟的在线推理价格与客户端会员权益分开计算。",
  },
];

function visible(html: string) {
  return html.replace(/<(script|style|svg|noscript)\b[^>]*>[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, " ")
    .replace(/[\u200b\ufeff]/g, "");
}

function distinct(values: string[], count: number, length: number) {
  return [...new Set(values.map(v => v.trim()).filter(v => v && v.length <= length))].slice(0, count);
}

function modelNames(lines: string[]) {
  const names: string[] = [];
  for (const line of lines) {
    if (/\b(?:not|unavailable|except|excludes?|without|no access|coming soon|compared to)\b|不支持|不含|不可用/i.test(line)) continue;
    // Product names such as Claude Code, Gemini in Gmail and Copilot Fusion are not model names.
    const models = /\b(?:GPT[- ]?\d+(?:\.\d+)*o?(?:[- ](?:mini|nano|pro|codex|instant|thinking))*|o[134](?:-mini|-pro)?|(?:Claude )?(?:Opus|Sonnet|Haiku|Fable)(?: \d+(?:\.\d+)*)?|Gemini (?:Helium|Neon|Carbon|Omni(?: Flash)?|\d+(?:\.\d+)*(?: (?:Pro|Flash(?:-Lite)?|Ultra))?)|(?:Veo|Lyria|Nano Banana|Grok)(?:[- ]\d+(?:\.\d+)*)?(?: Fast)?|(?:DeepSeek|Qwen|Seed)[- ][\w.]+(?:-[\w.]+)*)\b/gi;
    names.push(...line.match(models) ?? []);
    if (/\b(?:models? (?:like|including|such as)|access to)\b/i.test(line))
      names.push(...line.match(/\b(?:Claude|Gemini)(?= models?\b|[,/]| and |$)/gi) ?? []);
  }
  return distinct(names, 12, 60);
}

const inheritance = /\b(?:Everything in |All (?:features of )?)([\w+ -]{1,60}?)(?: plan)?(?: features)?,? (?:plus|and)(?:\s*:|$)/i;

// Keep subheadings like "Everything in Free and:" inside a card. Stop at the next
// heading, card wrapper or comparison section, even when this card has no list.
function* planCards(page: string, names: RegExp) {
  const headings = [...page.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)]
    .map(h => ({ start: h.index, end: h.index + h[0].length, name: decodeHtml(h[2]!) }))
    .filter(h => !inheritance.test(h.name) && !/^(?:What's included|Features|Includes)\s*:?$/i.test(h.name));
  for (const [i, h] of headings.entries()) {
    if (!names.test(h.name)) continue;
    const body = page.slice(h.end, headings[i + 1]?.start)
      .split(/<\/(?:article|section|main|g1-plans-cards-ai)>|<(?:footer|table|article)\b|<div\b[^>]*?(?:data-plan-card\b|data-testid="PricingOptions__item"|__card\b|class="(?:pricing-|plan-)?card[" ])/i, 1)[0]!;
    yield { name: h.name, body };
  }
}

function cardDetails(body: string) {
  const intro = decodeHtml(body.split(/<ul\b/i, 1)[0]!);
  const list = body.match(/<ul\b[^>]*(?:planFeaturesList|__features\b|__feature-list\b)[^>]*>([\s\S]*?)<\/ul>/i)?.[1]
    ?? body.match(/<ul\b[^>]*>([\s\S]*?)<\/ul>/i)?.[1] ?? body;
  const items = Array.from(list.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi), m =>
    decodeHtml(m[1]!.replace(/<sup\b[^>]*>\d+<\/sup>|<span\b[^>]*__featureChip[^>]*>New<\/span>/gi, ""))
      .replace(/\s+,/g, ",").replace(/\s*\*+$/, ""));
  const parent = (decodeHtml(body).match(inheritance) ?? intro.match(inheritance) ?? items[0]?.match(inheritance))?.[1]?.trim();
  const features = distinct(items.map(v => v.replace(inheritance, ""))
    .filter(v => !/^(?:Get (?:started|Plus|Pro|Ultra)|Sign up|Learn more|Compare plans)$/i.test(v)), 16, 240);
  const lines = /\b(?:access to|includes?|with|models?[: ])\b/i.test(intro) ? [intro, ...features] : features;
  return { features, models: modelNames(lines), inheritsFrom: parent || null };
}

function monthly(name: string, monthlyPrice: number | null, tierSummary: string,
  extra: Partial<Tier> = {}): Tier {
  return { name, tierSummary, monthlyPrice, annualMonthlyPrice: null, currency: "USD",
    billingUnit: "/月", promoHighlight: null, models: [], features: [], inheritsFrom: null, ...extra };
}

function claudeTiers(html: string) {
  const page = visible(html);
  const tiers: Tier[] = [];
  const tables = Array.from(page.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi), m => tableRows(m[1]!));
  const notes = decodeHtml(page);
  for (const { name, body } of planCards(page, /^(Free|Pro|Max|Ultra|Team|Enterprise)$/)) {
    const text = name + " " + decodeHtml(body);
    const details = cardDetails(body);
    // Use only the named column. The annual Enterprise price is for self-serve seats.
    function benefits(seat?: string, usage?: string) {
      const features = [...details.features];
      const models = [...details.models];
      if (usage) features.unshift(usage.replace(/\*$/, ""));
      for (const [header, ...rows] of tables) {
        if (header?.[0] !== "Features") continue;
        const col = header.findIndex(v => v === name || (name === "Enterprise" && v === "Enterprise (self-serve)"));
        if (col < 1) continue;
        for (const row of rows) {
          const label = row[0]?.replace(/ More information$/, "");
          const value = row[col];
          if (!label || !value || row.length !== header.length) continue;
          if (/^(?:Fable|Opus|Sonnet|Haiku)(?: [\d.]+)?$/.test(label)) {
            if (value === "Yes" || value === "Usage credits" || /^\d+% of weekly limits\*?$/.test(value)) models.push(label);
            const premium = value.match(/^(\d+)% of weekly limits\*? on premium seats$/);
            if (seat === "Premium" && premium) {
              models.push(label);
              features.splice(1, 0, label + " 最多可用每周额度的 " + premium[1] + "%");
            }
            if (!details.models.includes(label) && /^(\d+)% of weekly limits\*?$/.test(value))
              features.push(label + " 最多可用每周额度的 " + parseInt(value, 10) + "%");
          } else if (label === "Context window") {
            const size = value.match(/^Up to ([\d.]+[KM]) varies by model$/);
            if (size) features.push("上下文最长 " + size[1] + "，因模型而异");
          } else if (value === "Yes" && /^(Research|Extended thinking|Claude Code)$/.test(label)
              && !features.some(f => f.includes(label))) features.push(label);
        }
      }
      const qualified = features.map(f => {
        if (f === "No 5-hour limit ‡" && notes.includes("No 5-hour limit for verified accounts"))
          return "已验证账号无 5 小时用量限制";
        if (f.endsWith("§") && notes.includes("Claude Duet availability depends on your billing country"))
          return f.slice(0, -1).trim() + "（Claude Duet 的可用性取决于账单国家或地区）";
        return f.replace(/\s*†$/, "");
      });
      return { ...details, features: distinct(qualified, 16, 240), models: distinct(models, 12, 60) };
    }
    if (/^Free Try Claude \$0 Free for everyone/.test(text)) tiers.push(monthly(name, 0, "基础对话与文件处理", benefits()));
    const pro = text.match(/^Pro For [^$]{1,65}\$([\d.]+) Per month with annual subscription discount \( *\$([\d.]+) billed up front\). *\$([\d.]+) if billed monthly/i);
    if (pro) tiers.push(monthly(name, Number(pro[3]), "日常写作、研究与编程", {
      ...benefits(), annualMonthlyPrice: Number(pro[1]), promoHighlight: "年付一次支付 $" + pro[2],
    }));
    const price = text.match(/^(?:Pro|Max|Ultra) For [^$]{1,65}\$([\d.]+) Per month Try Claude/);
    if (price) tiers.push(monthly(name, Number(price[1]), name === "Ultra" ? "长时间连续任务" : "高频对话与开发", benefits()));
    if (name === "Team") {
      for (const [, seat, usage, annual, fee] of text.matchAll(/(Standard|Premium) seat ([^$]{1,90}?) \$([\d.]+) Per seat \/ month if billed annually\. \$([\d.]+) if billed monthly/g)) {
        tiers.push(monthly(seat === "Standard" ? "团队标准席位" : "团队高级席位", Number(fee),
          "按团队成员计费", { ...benefits(seat, usage), billingUnit: "/人/月", annualMonthlyPrice: Number(annual) }));
      }
    }
    const ent = name === "Enterprise" && text.match(/Seat price \+ usage at API rates US\$([\d.]+)\/seat\/month \+ tax, billed annually, (\d+) seat minimum/);
    if (ent) tiers.push(monthly("企业版", null, ent[2] + " 个席位起，另计税费及 API 用量", {
      ...benefits(), annualMonthlyPrice: Number(ent[1]), billingUnit: "/人/月",
    }));
  }
  return tiers;
}

// Plus has a localized price placeholder, but no savings calculator. Discover the
// current feed from the page's price component without executing third-party JS.
async function googlePrices(html: string) {
  const scripts = [...html.matchAll(/<script\b[^>]*src="(\/about\/assets\/d\/[\w-]+\.min\.js)"/g)].slice(0, 8);
  for (let i = 0; i < scripts.length; i += 4) {
    const sources = await Promise.all(scripts.slice(i, i + 4).map(m =>
      read("https://one.google.com" + m[1], 1500).catch(() => "")));
    const file = sources.find(s => s.includes("g1-localized-price"))?.match(/pricing_\d{4}_\d{2}_\d{2}\.json/)?.[0];
    if (!file) continue;
    const data = JSON.parse(await read("https://one.google.com/intl/ALL_us/about/feeds/" + file, 2000));
    if (data.COUNTRY_CODE === "US" && data.CURRENCY_CODE === "USD") return z.record(z.string(), z.unknown()).parse(data);
  }
}

function googleExtras(html: string, variant: string, details: ReturnType<typeof cardDetails>) {
  const { features, models } = details;
  // Match the exact localized variant, since the comparison has two Ultra columns.
  const table = html.match(/<g1-plans-table\b[^>]*>[\s\S]*?<table\b[^>]*>([\s\S]*?)<\/table>/i)?.[1];
  if (!table) return;
  const headers = table.match(/<thead\b[^>]*>([\s\S]*?)<\/thead>/i)?.[1] ?? "";
  const col = [...headers.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)]
    .findIndex(h => h[1]!.includes('variant="' + variant + '"'));
  if (col < 1) return;
  const [header, ...rows] = tableRows(visible(table.replace(/<svg\b[^>]*class="iconAvailable_[^"]*"[^>]*>[\s\S]*?<\/svg>/gi, "Yes")));
  let group = "";
  for (const row of rows) {
    const label = row[0] ?? "";
    if (row.length === 1) group = label;
    const value = row[col];
    if (!value || row.length !== header?.length) continue;
    if (group === "Gemini") {
      if (label === "Higher Usage Limits") {
        const multiple = value.match(/^([\d.]+)x \(Pro plan\)$/);
        const limits: Record<string, string> = { "Two times (non-AI plans)": "非 AI 方案的 2 倍",
          "Four times (non-AI plans)": "非 AI 方案的 4 倍" };
        const limit = multiple ? "Pro 方案的 " + multiple[1] + " 倍" : limits[value];
        const i = features.findIndex(f => /^(?:(?:More|Expanded) access to Gemini|Higher usage limits in Gemini than Pro plan)$/.test(f));
        if (limit && i >= 0) features[i] = "Gemini 使用额度为" + limit;
      }
      if (value === "Yes" && /^Access to Gemini /.test(label)) models.push(label.slice(10));
      if (value === "Yes" && label === "Deep Research") features.push("支持深度研究（Deep Research）");
      if (value === "Yes" && label.startsWith("Image generation and editing with ")) {
        const model = label.slice("Image generation and editing with ".length);
        models.push(model);
        features.push(model + " 图片生成与编辑");
      }
      if (/^(Video|Music) generation model access$/.test(label) && !/^(Yes|No|Unavailable)$/.test(value)) {
        models.push(value);
        features.push((label.startsWith("Video") ? "视频" : "音乐") + "生成模型：" + value);
      }
      if (label === "Expanded token context window" && /^\d+ million$/.test(value))
        features.push("上下文窗口扩展至 " + parseInt(value, 10) * 100 + " 万 Token");
    }
    if (/^(Gemini Notebook|NotebookLM)$/.test(group) && label === "Usage limits") {
      const levels: Record<string, string> = { More: "更多", Expanded: "扩展", Higher: "更高", Highest: "最高" };
      if (levels[value]) features.push(group + "：" + levels[value] + "使用额度");
    }
    if (/^Google Flow(?: Music)? Credits$/.test(label) && /^[\d,]+\/mo$/.test(value))
      features.push(label.replace(" Credits", "") + " 每月 " + value.split("/")[0] + " 积分");
  }
}

async function googleTiers(html: string) {
  const tiers: Tier[] = [];
  const page = visible(html);
  const prices = /<g1-localized-price\b[^>]*country="US"/.test(page) ? await googlePrices(html).catch(() => undefined) : undefined;
  const bundles = new Map<string, { monthly: number; annual: number }>();
  for (const [tag] of page.matchAll(/<g1-savings-calculator\b[^>]*>/gi)) {
    const name = tag.match(/&quot;tabLabel&quot;:&quot;(Google AI (?:Plus|Pro|Ultra))&quot;/)?.[1];
    const amount = tag.match(/data-bundle-monthly="(\d+(?:\.\d+)?)"/)?.[1];
    const annual = Number(tag.match(/data-bundle-annual="(\d+(?:\.\d+)?)"/)?.[1]);
    if (name && amount && tag.includes('data-currency="USD"')) bundles.set(name, { monthly: Number(amount), annual });
  }
  const cards = new Map(Array.from(planCards(page, /^Google AI (Plus|Pro|Ultra)$/), c => [c.name, c.body]));
  for (const name of new Set([...cards.keys(), ...bundles.keys()])) {
    const body = cards.get(name) ?? "";
    const variant = body.match(/<g1-localized-price variant="(PRICE_GEN_AI_[A-Z_\d]+_MONTHLY)" country="US"/)?.[1];
    const bundle = bundles.get(name);
    const amount = (variant && prices?.[variant]) ?? bundle?.monthly;
    if (typeof amount !== "number" || amount <= 0) continue;
    const annual = bundle?.monthly === amount ? bundle.annual : 0;
    const details = cardDetails(body);
    if (variant) googleExtras(html, variant, details);
    const models = distinct(details.models, 12, 60);
    const disclaimer = decodeHtml(body).match(/(YouTube Premium(?: Lite)? (?:individual|family) plan) is available in select countries/i);
    if (disclaimer) {
      const i = details.features.findIndex(f => f.toLowerCase() === disclaimer[1]!.toLowerCase() + " included");
      if (i >= 0) details.features[i] = localPhrase(details.features[i]!) + "（限部分国家或地区）";
    }
    tiers.push(monthly(name, amount, "官网组合方案 · 美元区参考价", {
      inheritsFrom: details.inheritsFrom, features: distinct(details.features, 16, 240),
      models: models.filter(m => m !== "Gemini" || !models.some(v => v.startsWith("Gemini "))),
      annualMonthlyPrice: annual > 0 ? Number((annual / 12).toFixed(2)) : null,
      promoHighlight: annual > 0 && annual < amount * 12 ? "年付合计 $" + annual : null,
    }));
  }
  return tiers;
}

const cardNames: Record<string, RegExp> = {
  openai: /^(Free|Go|Plus|Pro|Business)$/,
  cursor: /^(Hobby|Pro|Pro\+|Ultra|Teams)$/,
  github: /^(Free|Pro|Pro\+|Max|Business|Enterprise)$/,
  perplexity: /^(?:Perplexity )?(Free|Pro|Max)$/,
};
function cardTiers(id: string, html: string) {
  const tiers: Tier[] = [];
  const names = cardNames[id];
  if (!names) return tiers;
  for (const { name, body } of planCards(visible(html), names)) {
    if (tiers.some(t => t.name === name)) continue;
    const text = decodeHtml(body.slice(0, 8000)).slice(0, 260);
    const match = id === "github"
      ? text.match(/^[^$]{0,100}\$ *(\d+(?:\.\d+)?) USD(?: (per user) \/ month|(?= Get started))/)
      : text.match(/^[^$]{0,100}\$ *(\d+(?:\.\d+)?) *(?:USD *)?(?:(per user|per seat) *)?(?:\/ *mo(?:nth)?|per month)\b/i);
    const free = /^(?:Perplexity )?(?:Free|Hobby)$/.test(name);
    if (!match || free !== (Number(match[1]) === 0)) continue;
    if (id === "github" && !match[2] && name !== "Free") continue;
    if (/first month|then \$|first \d+ months/i.test(text)) continue;
    const annual = /billed annually|annual billing/i.test(text);
    const trial = text.match(/(\d+)[ -]day free trial/i);
    tiers.push(monthly(name, annual ? null : Number(match[1]), free ? "免费基础功能"
      : /Teams|Business|Enterprise/.test(name) ? "团队协作与管理" : "个人付费方案", {
      ...cardDetails(body), billingUnit: match[2] ? "/人/月" : "/月", annualMonthlyPrice: annual ? Number(match[1]) : null,
      promoHighlight: trial ? "免费试用 " + trial[1] + " 天，资格以官网为准" : null,
    }));
  }
  return tiers;
}

const traeBenefit = z.object({
  cardText: z.string().optional(), cardEnabledText: z.string().optional(),
  cardTemplate: z.string().optional(), freeCardTemplate: z.string().optional(),
  cardTemplates: z.record(z.string(), z.string()).optional(), cardTooltip: z.string().optional(),
  cardSummary: z.object({ text: z.string(), tooltip: z.string().optional() }).optional(),
  values: z.record(z.string(), z.unknown()).optional(),
  rows: z.array(z.object({ label: z.string(), values: z.record(z.string(), z.unknown()) })).optional(),
});

function traeBenefitText(benefit: z.infer<typeof traeBenefit>, id: string) {
  const value = benefit.values?.[id];
  if (value === false || value === null) return "";
  if (value === true) return benefit.cardEnabledText ?? "";
  if (benefit.cardText) return benefit.cardText;
  const amount = typeof value === "object" && "amount" in value ? value.amount : value;
  const template = benefit.cardTemplates?.[id] ?? (id === "free" ? benefit.freeCardTemplate : undefined)
    ?? benefit.cardTemplates?.default ?? benefit.cardTemplate;
  if (!template || typeof amount !== "number" || amount < 0) return "";
  return template.replace("{value}", String(amount)) + (benefit.cardTooltip ? "（" + benefit.cardTooltip + "）" : "");
}

function traeTiers(html: string, china: boolean) {
  // Read only JSON from the public pricing route. Never execute the page's scripts.
  const raw = china ? html.match(/_ROUTER_DATA\s*=\s*(\{"loaderData":[^\n]*?\});\s*(?:function|<\/script>)/)?.[1]
    : html.match(/<script[^>]*id="__MODERN_ROUTER_DATA__"[^>]*>([\s\S]+?)<\/script>/)?.[1];
  if (!raw) return [];
  const data = JSON.parse(raw).loaderData;
  const tiers: Tier[] = [];
  if (china) {
    const config = data["pricing/page"].creditsPricingConfig;
    const benefits = z.record(z.string(), traeBenefit.catch({})).catch({}).parse(config.benefits);
    const plans = z.array(z.object({
      id: z.string(), featureIntro: z.string().max(80).nullish(), cardFeatureOrder: z.array(z.string()).catch([]),
      title: z.string(), price: z.string(), originalPrice: z.string().optional(),
      tag: z.string().optional(), priceSuffix: z.string().optional(), pricePrefix: z.string().optional(),
    })).parse(config.plans);
    for (const plan of plans) {
      const offered = plan.price.match(/^[¥￥](\d+(?:\.\d+)?)$/)?.[1];
      const list = plan.originalPrice?.match(/^[¥￥](\d+(?:\.\d+)?)$/)?.[1];
      if (!offered || (plan.priceSuffix !== "/月" && !/^免费/.test(plan.title))) continue;
      if ((plan.tag || plan.pricePrefix) && !list) continue;
      const promo = list && Number(list) > Number(offered)
        ? (plan.tag || "官网标价") + (plan.pricePrefix || "") + " ¥" + offered + "/月" : null;
      const discounts = benefits.modelDiscounts;
      const models = (discounts?.rows ?? []).filter(row => {
        const value = row.values[plan.id];
        return [value].flat().some(v => v && typeof v === "object" && "discount" in v && v.discount != null);
      }).map(row => row.label);
      const features = plan.cardFeatureOrder.map(key => {
        if (key === "modelDiscountSummary" && discounts?.cardSummary) {
          const { text, tooltip } = discounts.cardSummary;
          return text + (tooltip ? "（" + tooltip + "）" : "");
        }
        return benefits[key] ? traeBenefitText(benefits[key], plan.id) : "";
      });
      tiers.push(monthly(plan.title, Number(list ?? offered), list ? "会员标价，含额外积分" : "基础积分与云端任务", {
        currency: "CNY", promoHighlight: promo, inheritsFrom: plan.featureIntro ?? null,
        models: distinct(models, 12, 60), features: distinct(features, 16, 240),
      }));
    }
  } else {
    const page = data["__header-footer-layout/pricing/page"];
    if (page.isProductListFallback !== false) return [];
    const cards = new Map(Array.from(planCards(visible(html), /^(Free|Lite|Pro|Pro\+|Ultra)$/), c => [c.name, c.body]));
    const products = z.array(z.object({
      name: z.string(), display_price: z.string().regex(/^\$\d+(?:\.\d+)?$/),
      display_original_price: z.string().optional(), discount: z.string().optional(),
      features: z.array(z.string()).catch([]), models: z.array(z.string()).catch([]),
      product_extra: z.object({ subscription_extra: z.object({
        period_type: z.number(), quota: z.record(z.string(), z.unknown()).catch({}),
      }) }),
    })).parse(page.productList.products);
    for (const p of products.filter(p => p.product_extra.subscription_extra.period_type === 0)) {
      const list = p.display_original_price ?? p.display_price;
      if (!/^\$\d+(?:\.\d+)?$/.test(list)) continue;
      const annual = products.find(a => a.name === p.name && a.product_extra.subscription_extra.period_type === 1
        && a.display_original_price === list && a.discount?.match(/^-\d+%$/));
      const card = cardDetails(cards.get(p.name) ?? "");
      const features = [...card.features, ...p.features];
      const quota = p.product_extra.subscription_extra.quota;
      const limits = { auto_completion_limit: "自动补全次数", advanced_model_request_limit: "高级模型请求次数",
        premium_model_fast_request_limit: "Premium 模型快速请求次数", premium_model_slow_request_limit: "Premium 模型慢速请求次数",
        basic_usage_limit: "基础用量额度", bonus_usage_limit: "赠送用量额度", solo_agent_parallel_limit: "SOLO Agent 并发数" };
      for (const [key, label] of Object.entries(limits)) {
        const value = quota[key];
        if (typeof value === "number" && value > 0 && (key !== "solo_agent_parallel_limit" || quota.enable_solo_agent === true))
          features.push(label + "：" + value);
      }
      for (const tool of ["agent", "builder", "coder", "lite", "web"]) {
        if (quota["enable_solo_" + tool] === true) features.push("支持 SOLO " + tool[0]!.toUpperCase() + tool.slice(1));
      }
      tiers.push(monthly(p.name, Number(list.slice(1)), "国际版个人方案", {
        models: distinct([...p.models, ...modelNames(features)], 12, 60), features: distinct(features, 16, 240),
        inheritsFrom: card.inheritsFrom,
        annualMonthlyPrice: annual ? Number(annual.display_price.slice(1)) : null,
      }));
    }
  }
  return tiers;
}

function metered(name: string, tierSummary: string, currency: Tier["currency"],
  perMillion: NonNullable<Tier["perMillion"]>, features: string[], promoHighlight: string | null = null): Tier {
  if (perMillion.cached !== undefined)
    features.push("缓存命中：" + (currency === "USD" ? "$" : "¥") + perMillion.cached + " / 百万输入 Token");
  return { name, tierSummary, currency, billingUnit: "按量计费", monthlyPrice: null,
    annualMonthlyPrice: null, perMillion, promoHighlight, inheritsFrom: null, models: [name],
    features: distinct(features, 16, 240) };
}

function tableRows(table: string, expandLast = false) {
  return Array.from(table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), row =>
    Array.from(row[1]!.matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)).flatMap((cell, i, cells) => {
      const span = expandLast && i === cells.length - 1 ? Number(cell[1]!.match(/colspan="(\d+)"/i)?.[1]) : 1;
      return Array<string>(span > 1 && span <= 12 ? span : 1).fill(decodeHtml(cell[2]!));
    }));
}

function deepseekTiers(html: string) {
  const page = visible(html);
  const table = page.match(/<table\b[^>]*>([\s\S]*?)<\/table>/i)?.[1];
  if (!table) return [];
  const [header, ...rows] = tableRows(table, true);
  if (header?.[0] !== "MODEL") return [];
  const models = header.slice(1).map(model => model.replace(/ *\(\d+\)$/, ""));
  const peak = decodeHtml(page).match(/Peak hours are ([\d: -]+) and ([\d: -]+) UTC, Monday through Friday, excluding Chinese public holidays\. All other hours are off-peak/);
  const support: Record<string, string> = {
    "Json Output": "JSON 输出", "Tool Calls": "工具调用", "Responses API": "Responses API",
    "Anthropic API": "Anthropic API", "Chat Prefix Completion（Beta）": "对话前缀续写（测试版）",
    "FIM Completion（Beta）": "FIM 补全（测试版）", Vision: "视觉理解",
  };
  const capabilities = models.map((_, i) => {
    const features: string[] = [];
    for (const row of rows) {
      const label = row.at(-models.length - 1)?.replace(/ *\(\d+\)$/, "");
      const value = row.at(i - models.length);
      if (!label || !value) continue;
      if (label === "MODEL VERSION") features.push("模型版本：" + value);
      if (label === "CONTEXT LENGTH") features.push("上下文长度：" + value);
      if (label === "MAX OUTPUT") features.push("最大输出：" + value.replace(/^MAXIMUM: */, ""));
      if (label === "Concurrency Limit") features.push("并发上限：" + value);
      if (label === "THINKING MODE" && value.startsWith("Supports both non-thinking and thinking (default) modes"))
        features.push("支持非思考模式和思考模式，默认开启思考");
      if (support[label] && value === "✓") features.push("支持 " + support[label]);
      if (support[label] && value === "Non-thinking mode only") features.push(support[label] + "仅限非思考模式");
    }
    return features;
  });
  const tiers: Tier[] = [];
  // OFF-PEAK and PEAK can occupy separate rows under one merged unit label.
  for (const period of ["OFF-PEAK", "PEAK", ""]) {
    function rates(label: string) {
      const i = rows.findIndex(row => row.includes(label));
      if (i === -1) return [];
      const row = rows[i + Number(period === "PEAK")];
      if (!row || (period ? !row.includes(period) : row.includes("OFF-PEAK"))) return [];
      const values = row.slice(row.indexOf(period || label) + 1);
      return values.length === models.length && values.every(v => /^\$\d+(?:\.\d+)?$/.test(v))
        ? values.map(v => Number(v.slice(1))) : [];
    }
    const cached = rates("1M INPUT TOKENS (CACHE HIT)");
    const input = rates("1M INPUT TOKENS (CACHE MISS)");
    const output = rates("1M OUTPUT TOKENS");
    if (!cached.length || !input.length || !output.length) continue;
    models.forEach((name, i) => {
      const label = period === "PEAK" ? "高峰时段" : period ? "空闲时段" : "标准调用";
      const time = period && peak ? "周一至周五 " + peak[1] + " 和 " + peak[2] + "（UTC，中国法定节假日除外）" : "";
      const scope = !time ? label : period === "PEAK" ? label + "：" + time : "空闲时段：" + time + "以外的时间";
      if (/^deepseek-[\w.-]+$/i.test(name)) tiers.push(metered(name, label, "USD",
        { input: input[i]!, output: output[i]!, cached: cached[i]! }, [scope, ...capabilities[i]!]));
    });
  }
  return tiers;
}

function kimiTiers(html: string) {
  const tiers: Tier[] = [];
  // The documentation embeds the table as literal cells in its inline MDX.
  for (const match of html.matchAll(/groups:\[\{title:\x60基础 tokens\x60,span:2\}(.{1,800}?)rows:\[(.{1,5000}?)\]\]/g)) {
    const [, fields, rows] = match;
    if (!/title:\x60输入\x60.{1,40}title:\x60输出\x60.{1,160}children:\x60缓存命中\x60/.test(fields!)) continue;
    const intro = html.slice(Math.max(0, match.index - 1200), match.index).split("_jsx(Heading,").at(-1)!;
    const context = intro.match(/(K\d+) 系列模型均支持 ([\d,]+) tokens 上下文窗口/);
    const note = html.slice(match.index + match[0].length, match.index + match[0].length + 1200).split("_jsx(Heading,", 1)[0]!;
    const batch = note.match(/批量推理（Batch API）(.{1,300}?)\x60 支持批量推理，([^\x60]+)\x60/);
    for (const [, name, input, output, cached, short, long] of rows!.matchAll(/\x60(kimi-[\w.-]+)\x60(?:\}\))?,\x60¥([\d.]+) \/ MTok\x60,\x60¥([\d.]+) \/ MTok\x60,\x60¥([\d.]+) \/ MTok\x60(?:,\x60¥([\d.]+) \/ MTok\x60,\x60¥([\d.]+) \/ MTok\x60)?/g)) {
      const features: string[] = [];
      if (context && name!.startsWith("kimi-" + context[1]!.toLowerCase()))
        features.push("上下文窗口：" + context[2] + " Token");
      if (short && long && /缓存写入（5min）.{1,180}缓存写入（1h）/.test(fields!))
        features.push("缓存写入（每百万 Token）：5 分钟 ¥" + short + "，1 小时 ¥" + long);
      if (batch && batch[1]!.includes("\x60" + name + "\x60")) features.push("支持批量推理，" + batch[2]);
      const notice = intro.match(/(K\d+) 系列模型将于[^；\x60]+；[^，\x60]+/);
      if (notice && name!.startsWith("kimi-" + notice[1]!.toLowerCase())) features.push(notice[0]);
      tiers.push(metered(name!, "基础推理，开放范围以官网为准", "CNY",
        { input: Number(input), output: Number(output), cached: Number(cached) }, features));
    }
  }
  return tiers;
}

function cloudTiers(html: string, qwen: boolean) {
  const tiers: Tier[] = [];
  const page = visible(html);
  const families = new Set<string>();
  for (const match of page.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    // Select a representative current model per family and show the exact request size bracket.
    if (qwen && !/华北 2（北京）$/.test(decodeHtml(page.slice(Math.max(0, match.index - 600), match.index)))) continue;
    const [header, ...rows] = tableRows(match[1]!);
    if (!header) continue;
    if (qwen) {
      const i = header.indexOf("输入单价（每百万 Token）");
      if (i < 2 || !header[i + 1]?.startsWith("输出单价（每百万 Token）")) continue;
      const row = rows.find(r => /^qwen[\d.]+-(max|flash|plus)\b/.test(r[0] ?? ""));
      if (!row) continue;
      const [name, family] = row[0]!.match(/^qwen[\d.]+-(max|flash|plus)(?= |$)/) ?? [];
      if (!name || !family || families.has(family) || !/^0<Token≤\d+[KM]$/.test(row[i - 1] ?? "")) continue;
      const unit = /^(?:原价 )?(\d+(?:\.\d+)?) 元(?: （限时 [\d.]+ 折）)?$/;
      const input = row[i]?.match(unit)?.[1];
      const output = row[i + 1]?.match(unit)?.[1];
      if (!input || !output || (header.length !== row.length && row[i + 1] !== row[i + 2])) continue;
      families.add(family);
      const batch = row[0]!.includes("Batch 调用 半价") ? "批量调用半价" : null;
      const features = ["华北 2（北京）单次请求输入范围：" + row[i - 1]];
      if (header[1] === "模式" && row[1]) features.push(row[1]);
      if (batch) features.push(batch);
      if (row[0]!.includes("上下文缓存 享有折扣")) features.push("上下文缓存享有折扣");
      const quota = row.at(-1);
      if (header.at(-1)?.startsWith("免费额度") && quota?.match(/^[\d.]+ 万 Token$/))
        features.push("免费额度：" + quota + "，" + header.at(-1)!.replace(/^免费额度 *（注） */, ""));
      tiers.push(metered(name, "北京区原价 · " + row[i - 1], "CNY",
        { input: Number(input), output: Number(output) }, features, batch));
      if (families.size === 3) break;
    } else {
      if (header[1] !== "条件 K token" || header[2] !== "输入 非音频 元/M token" ||
          header[6] !== "输出 元/M token" || header[4] !== "缓存命中 非音频 元/M token") continue;
      for (const [name, range, input, audio, cached, audioCache, output, storage] of rows) {
        if (!name?.startsWith("Doubao-Seed-") || !range?.match(/^输入长度 \[0, \d+\]$/) ||
            ![input, output, cached].every(v => /^\d+(?:\.\d+)?$/.test(v ?? ""))) continue;
        const features = ["常规在线推理：" + range + " 千 Token"];
        if (header[7] === "缓存存储 元/M token/小时" && storage?.match(/^\d+(?:\.\d+)?$/))
          features.push("缓存存储：¥" + storage + " / 百万 Token / 小时");
        if (header[3] === "输入 音频 元/M token" && header[5] === "缓存命中 音频 元/M token" &&
            [audio, audioCache].every(v => /^\d+(?:\.\d+)?$/.test(v ?? "")))
          features.push("音频（每百万 Token）：输入 ¥" + audio + "，缓存命中 ¥" + audioCache);
        tiers.push(metered(name, "常规非音频 · " + range + " 千 Token", "CNY",
          { input: Number(input), output: Number(output), cached: Number(cached) }, features));
      }
      if (tiers.length) break;
    }
  }
  return tiers;
}

// Only follow same-site redirects or a known official migration. An unrelated landing page
// can also return HTTP 200 and contain perfectly valid prices for a different product.
const migrations: Record<string, string> = {
  "openai.com": "chatgpt.com", "platform.moonshot.cn": "platform.kimi.com",
  "www.volcengine.com": "docs.volcengine.com",
};
async function read(source: string, timeout = 7000) {
  if (!validUrl(source)) throw Error("来源地址无效");
  const signal = AbortSignal.timeout(timeout);
  const host = new URL(source).hostname;
  let target = source;
  for (let count = 0; count < 5; count++) {
    const res = await fetch(target, {
      signal, redirect: "manual",
      headers: { "User-Agent": "Mozilla/5.0 (compatible; PeriodDashboard/1.0)", "Accept-Language": "en-US,en;q=0.8,zh-CN;q=0.7" },
    });
    if (res.ok) return res.text();
    await res.body?.cancel();
    const next = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !next || !URL.canParse(next, target)) break;
    const parsed = new URL(next, target);
    if (parsed.protocol !== "https:" || !validUrl(parsed.href) ||
        (parsed.host !== host && parsed.host !== migrations[host])) throw Error("定价页已跳转至其他站点");
    target = parsed.href;
  }
  throw Error("暂时无法读取公开页面");
}

async function exchangeRate() {
  const data = JSON.parse(await read("https://open.er-api.com/v6/latest/USD", 6000));
  const result = z.object({ result: z.literal("success"), base_code: z.literal("USD"),
    rates: z.object({ CNY: z.number().positive() }) }).safeParse(data);
  return result.success ? result.data.rates.CNY : null;
}

async function parseTiers(id: string, html: string): Promise<Tier[]> {
  switch (id) {
    case "claude": return claudeTiers(html);
    case "google": return googleTiers(html);
    case "trae":
    case "traecn": return traeTiers(html, id === "traecn");
    case "deepseek": return deepseekTiers(html);
    case "kimi": return kimiTiers(html);
    case "qwen":
    case "doubao": return cloudTiers(html, id === "qwen");
    default: return cardTiers(id, html);
  }
}

async function verify(info: Info): Promise<z.infer<typeof platformSchema>> {
  let reason = "该官网为动态渲染页，暂未自动抓取到实时标价，请点击下方链接直达官网核对最新价格。";
  try {
    const html = await read(info.pricingUrl);
    if (/<title[^>]*>[^<]*(?:just a moment|captcha|verify you are human|sign in|登录|安全验证)/i.test(html))
      throw Error("页面要求登录或验证");
    if (info.id === "trae" && /"isProductListFallback":\s*true/.test(html))
      reason = "官网仅返回备用价格数据，未能核验实时标价，请直达官网核对。";
    const tiers = (await parseTiers(info.id, html)).filter(t => tierSchema.safeParse(t).success);
    if (tiers.length) {
      const sale = info.id === "github" && decodeHtml(visible(html))
        .match(/(\d+)% off Copilot Fusion usage until ([A-Z][a-z]{2}) (\d{1,2})\./);
      const month = sale && new Date(sale[2] + " 1, 2000 UTC").getUTCMonth() + 1;
      const promoHighlight = sale && month ? "Copilot Fusion 用量减免 " + sale[1] + "%，至 " + month + " 月 " + sale[3] + " 日" : null;
      return { ...info, tiers, priceStatus: "verified", verifiedAt: new Date().toISOString(), promoHighlight,
        priceNote: tiers[0]?.perMillion ? "部分模型的 API 单价，按每百万 Token 计费，非会员月费。" : "" };
    }
  } catch (error) {
    reason = error instanceof Error && error.message === "定价页已跳转至其他站点"
      ? "定价页已跳转至其他站点，未采用其他产品的标价。请核对官网当前提供的服务。"
      : "暂未能从官网公开页面核验标价，请点击下方链接直达官网核对最新价格。";
  }
  return { ...info, priceNote: reason, priceStatus: "link_only", verifiedAt: null, promoHighlight: null, tiers: [] };
}

const keywords: Record<string, RegExp> = {
  openai: /ChatGPT|OpenAI/i, claude: /Claude|Anthropic/i, google: /Gemini|Google AI/i,
  github: /GitHub Copilot/i, cursor: /Cursor/i, perplexity: /Perplexity/i,
  trae: /Trae\s*(?:国际|海外)/i, traecn: /Trae\s*(?:中国|国内)/i, deepseek: /DeepSeek|深度求索/i,
  kimi: /Kimi|月之暗面/i, qwen: /千问|百炼|Qwen/i, bigmodel: /智谱|BigModel/i, doubao: /豆包|火山方舟/i,
};
const blocked = /代充|代购|拼车|合租|共享账号|账号共享|发卡|中转站|闲鱼|聚合站|优惠码|代付|卡密|破解|绕过|VPN/i;
const event = /降价|调价|涨价|提价|降费|半价|\d(?:\.\d+)?\s*折|免费试用|限时优惠|闲时优惠|学生优惠|首月|(?:调整|下调|上调).{0,12}(?:价格|订阅|月费|会员)|(?:价格|订阅|月费|会员).{0,8}(?:调整|下调|上调)|(?:赠送|发放|免费送|免费领).{0,16}(?:会员|订阅)/;

async function news(platforms: string) {
  const q = "(" + platforms + ") (会员 OR 订阅 OR 优惠 OR 降价 OR 免费试用 OR 订阅调整 OR 调价) when:14d";
  const xml = await read("https://news.google.com/rss/search?q=" + encodeURIComponent(q) + "&hl=zh-CN&gl=CN&ceid=CN:zh-Hans");
  const rows: Promo[] = [];
  const now = Date.now();
  for (const [, body] of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const field = (key: string) => decodeHtml((body!.match(new RegExp("<" + key + "\\b[^>]*>([\\s\\S]*?)</" + key + ">", "i"))?.[1] ?? "")
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"));
    const link = field("link");
    const source = field("source");
    const published = field("pubDate");
    const date = new Date(published);
    if (!source || !validUrl(link) || new URL(link).hostname !== "news.google.com" ||
        date.toUTCString() !== published || !Number.isFinite(+date) || +date > now || now - +date > fortnight) continue;
    const raw = field("title");
    const headline = raw.endsWith(" - " + source) ? raw.slice(0, -source.length - 3).trim() : raw;
    const title = headline.split(/[；|｜]/).find(part => event.test(part) &&
      Object.values(keywords).some(keyword => keyword.test(part)))?.trim();
    if (!title) continue;
    const description = decodeHtml(field("description"));
    const content = (headline + source + description).normalize("NFKC").replace(/[\s\p{P}\u200b]+/gu, "");
    if (blocked.test(content) ||
        /教程|指南|攻略|退订|失效|手机|信用卡优惠|MiniMax|CSDN|实测|谁真正|省钱|避坑/i.test(title + source)) continue;
    const info = catalog.filter(p => keywords[p.id]?.test(title))
      .sort((a, b) => title.search(keywords[a.id]!) - title.search(keywords[b.id]!))[0];
    if (!info) continue;
    // Google News often repeats the headline in a link and supplies no article abstract.
    const detail = description.replace(headline, "").replace(source, "").trim();
    const excerpt = title.split(/[：，]/).find(part => event.test(part) && part.length >= 8);
    const summary = !body!.includes("&lt;li") && /[\u4e00-\u9fff]{4}/.test(detail)
      ? detail.slice(0, 260) : excerpt ?? title;
    const text = title + summary;
    const qualification = /学生|学籍/.test(text) ? "需学生资格" : /教师/.test(text) ? "需教师资格" : "";
    const abroad = !info.domesticPay || /海外卡|境外卡|限海外|仅限美国/.test(text);
    rows.push({ title, source, url: link, summary, platformHint: info.name, publishedAt: date.toISOString(),
      domesticEligible: !abroad && !qualification,
      eligibilityNote: [abroad ? "需核对海外卡与地区限制" : "国内渠道", qualification || "以官方规则为准"].join(" · ") });
  }
  return rows;
}

async function promos() {
  const groups = await Promise.all([
    'ChatGPT OR Gemini OR Claude OR "Google AI" OR Perplexity OR "GitHub Copilot" OR Cursor OR Trae',
    "豆包 OR DeepSeek OR 千问 OR 智谱 OR Kimi OR 百炼 OR 火山方舟 OR Trae",
  ].map(group => news(group).catch(() => [])));
  const seen = new Set<string>();
  return groups.flat().sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).filter(row => {
    const key = row.platformHint + (/教师/.test(row.title) ? "教师会员" : row.title.replace(/[\s\p{P}]/gu, ""));
    if (seen.has(key) || seen.has(row.url)) return false;
    seen.add(key);
    seen.add(row.url);
    return true;
  }).slice(0, 12);
}

// Translate exact source phrases only. Machine translation often changes "5x"
// into five requests, and treats Fable, Artifacts or Claude Code as common nouns.
const phrases: Record<string, string> = {
  "Chat on web, desktop, and mobile": "可在网页、桌面和移动端对话",
  "Search the web, create files, and run code": "搜索网页、创建文件和运行代码",
  "Memory across conversations": "跨对话记忆",
  "Connect your apps and tools": "连接应用和工具",
  "Create Artifacts": "创建 Artifacts 作品",
  "Claude Design, Slides, Docs, Sheets and Whiteboards": "Claude 设计、幻灯片、文档、表格和白板工具",
  "Fable, paid with usage credits": "可用 Fable，需消耗使用积分",
  "Fable included, up to half your weekly limit": "含 Fable，最多可用每周额度的一半",
  "Hand off and schedule tasks": "委派任务和定时执行",
  "Projects": "项目管理", "Research": "深度研究（Research）", "Extended thinking": "扩展思考",
  "More Claude models": "可使用更多 Claude 模型",
  "Early access to advanced Claude features": "抢先体验 Claude 高级功能",
  "Priority access at high traffic times": "高峰时段优先使用",
  "All Claude features, plus more usage than Pro": "包含 Claude 全部功能，用量高于 Pro",
  "Claude Design, Slides, Docs, Sheets, Whiteboards, Motion, and Data": "Claude 设计、幻灯片、文档、表格、白板、动画和数据工具",
  "Microsoft 365, Claude Tag, and more": "支持 Microsoft 365、Claude Tag 等",
  "Enterprise search across your organization": "在组织内进行企业搜索",
  "Central billing and administration": "统一结算和管理",
  "Single sign-on (SSO)": "单点登录（SSO）",
  "Admin controls for remote and local connectors": "管理员可管理远程和本地连接器",
  "Enterprise deployment for the Claude desktop app": "支持企业部署 Claude 桌面客户端",
  "No model training on your content by default": "默认不使用你的内容训练模型",
  "Mix and match seat types": "可混用不同类型的席位",
  "Admins set user and org spend limits": "管理员可设置个人和组织支出上限",
  "Role-based access with fine grained permissioning": "按角色精细设置访问权限",
  "System for Cross-domain Identity Management (SCIM)": "跨域身份管理（SCIM）",
  "Audit logs": "审计日志",
  "Compliance API for observability and monitoring": "用于观测和监控的合规 API",
  "Custom data retention controls": "自定义数据保留规则",
  "Network-level access control": "网络级访问控制", "IP allowlisting": "IP 允许名单",
  "HIPAA-ready offering available": "可选面向 HIPAA 合规需求的方案",
  "Claude Security (beta)": "Claude Security（测试版）",
  "More access to Gemini": "增加 Gemini 使用额度",
  "Expanded access to Gemini": "扩大 Gemini 使用额度",
  "Higher usage limits in Gemini than Pro plan": "Gemini 使用上限高于 Pro",
  "Gemini in Gmail": "在 Gmail 中使用 Gemini",
  "Gemini in Docs, Sheets, Drive, Slides, and more": "在 Google 文档、表格、云端硬盘、幻灯片等应用中使用 Gemini",
  "Expanded rate limits in Google Antigravity": "提高 Google Antigravity 请求频率上限",
  "Higher rate limits in Google Antigravity": "享有更高的 Google Antigravity 请求频率上限",
  "Connect to third-party agents (pilot)": "可连接第三方智能体（试点）",
  "Early access to innovations like Project Genie": "抢先体验 Project Genie 等新功能",
  "YouTube Premium Lite individual plan included": "含 YouTube Premium Lite 个人方案",
  "YouTube Premium family plan included": "含 YouTube Premium 家庭方案",
  "Community Support": "社区支持", "Model selection": "可选择模型",
  "Access to Copilot in the cloud and code review": "可使用云端 Copilot 和代码审查",
  "Unlimited code completion and next edit suggestions": "不限次数的代码补全和下一步编辑建议",
  "Access to 3rd party agents (Claude Code and Codex)": "可使用第三方智能体（Claude Code 和 Codex）",
  "Priority access to new models and features": "优先使用新模型和功能",
};

function localPhrase(raw: string) {
  if (Object.hasOwn(phrases, raw)) return phrases[raw]!;
  return raw
    .replace(/^Limited usage every (\d+) hours and every week$/, "每 $1 小时及每周均有用量限制")
    .replace(/^More usage than Free, every (\d+) hours and every week$/, "每 $1 小时及每周的用量上限均高于免费版")
    .replace(/^([\d.]+)x Pro usage every (\d+) hours and every week$/, "每 $2 小时及每周的可用额度均为 Pro 的 $1 倍")
    .replace(/^([\d.]+)x Pro usage every week$/, "每周可用额度为 Pro 的 $1 倍")
    .replace(/^([\d.]+)x more usage than standard seats$/, "可用额度为标准席位的 $1 倍")
    .replace(/^(\$[\d,.]+) a month in API credits to build on the Claude Platform$/, "每月含 $1 Claude 平台 API 积分")
    .replace(/^(\$[\d,.]+) a month in API credits, up from (\$[\d,.]+) on Max$/, "每月 API 积分从 Max 的 $2 增至 $1")
    .replace(/^Up to (\$[\d,.]+) per month in pooled API credits$/, "每月最多 $1 共享 API 积分")
    .replace(/^Claude in Chrome and Microsoft 365$/, "可在 Chrome 和 Microsoft 365 中使用 Claude")
    .replace(/^Claude Code and Claude Duet/, "Claude Code 和 Claude Duet")
    .replace(/^Claude Duet \(private beta, on request\)/, "Claude Duet（需申请内测）")
    .replace(/^(Claude (?:Code|Data|Science|Duet))$/, "可使用 $1")
    .replace(/^(Gemini [\w. ]+) for everyday help$/, "使用 $1 处理日常任务")
    .replace(/^(Gemini [\w. ]+) for deeper analysis$/, "使用 $1 进行深入分析")
    .replace(/^(Gemini [\w. ]+) for coding & complex work$/, "使用 $1 编程和处理复杂任务")
    .replace(/^([\d,.]+ [GT]B) of cloud storage$/, "$1 云端存储空间")
    .replace(/^([\d,]+) completions per month$/, "每月 $1 次代码补全")
    .replace(/^(\$[\d,.]+) monthly total credits for ([\w+]+)$/, "$2 每月共含 $1 积分")
    .replace(/^([\d.]+)x\+ included usage than ([\w+]+)$/, "内含用量为 $2 的 $1 倍以上")
    .replace(/^Access to premium models, including ([\w. ]+)$/, "可使用包括 $1 在内的高级模型")
    .replace(/^Access to ([\w.,+ -]+), and more$/, (_, names: string) => "可使用 " + names.replaceAll(", ", "、") + " 等")
    .replace(/^Access to (Copilot Fusion [\w, ]+)$/, (_, modes: string) => "可使用 " + modes.replace(", and ", " 和 ").replaceAll(", ", "、"));
}

async function translateFeatures(tiers: Tier[]) {
  const translated = new Map<string, string>();
  for (const tier of tiers) {
    for (const raw of tier.features) translated.set(raw, localPhrase(raw));
  }
  const pending = [...translated].filter(([, text]) => /[a-z]/i.test(text) && !/\p{Script=Han}/u.test(text));
  // One deadline for the whole queue, including slow or failed translations.
  const deadline = Date.now() + 3500;
  async function worker() {
    while (pending.length && Date.now() < deadline) {
      const [raw] = pending.shift()!;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const zh = await Promise.race([
          toChinese(raw).catch(() => raw),
          new Promise<string>(resolve => { timer = setTimeout(() => resolve(raw), deadline - Date.now()); }),
        ]);
        const numbers = (s: string) => s.match(/\d+(?:\.\d+)?/g)?.join("|");
        if (zh && zh.length <= 240 && numbers(zh) === numbers(raw)) translated.set(raw, zh);
      } finally {
        clearTimeout(timer);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, pending.length) }, worker));
  for (const tier of tiers) tier.features = distinct(tier.features.map(f => translated.get(f) ?? f), 16, 240);
}

async function collect(): Promise<Board> {
  const [platforms, usdToCny, updates] = await Promise.all([
    Promise.all(catalog.map(verify)), exchangeRate().catch(() => null), promos(),
  ]);
  await translateFeatures(platforms.flatMap(p => p.tiers));
  const board = aiPlansSchema.parse({ fetchedAt: new Date().toISOString(), usdToCny, platforms, promos: updates });
  put(cacheKey, JSON.stringify(board));
  return board;
}

let refreshing: Promise<Board> | undefined;
export function refreshAiPlans() {
  if (refreshing) return refreshing;
  refreshing = collect().finally(() => { refreshing = undefined; });
  return refreshing;
}

export function getAiPlans() {
  if (refreshing) return refreshing;
  try {
    const board = aiPlansSchema.parse(JSON.parse(get(cacheKey) ?? "null"));
    const now = Date.now();
    if (now - Date.parse(board.fetchedAt) >= 86400000) return refreshAiPlans();
    board.promos = board.promos.filter(p => now - Date.parse(p.publishedAt) <= fortnight && Date.parse(p.publishedAt) <= now);
    return board;
  } catch {
    return refreshAiPlans();
  }
}
