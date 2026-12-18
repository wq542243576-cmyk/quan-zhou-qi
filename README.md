# 全周期掌控台 — 源码包

Muse 个人空间（TypeScript Web Artifact）的完整源码导出。按「每日 / 每周 / 每月」
三档切换的个人仪表盘：顶部总览（日期、城市天气、本周期必须关注）+ 保底线
（账单/续费/DDL）、赛博鸡蛋（AI 福利）、刚需好价、闲鱼好价（筛选检索 + 风险分析）、
热点风向、GitHub 热门、AI 动态、产品灵感、收藏。外部情报默认 Top 10
（前 3 高亮、4–10 折叠）+ 3–5 个 AI 严选，带来源链接与日期，可已读/忽略/收藏。

## 目录结构

```
quan-zhou-qi-zhang-kong-tai/
├── README.md                  # 本文件
├── space.json                 # 空间元数据（名称/slug/入口/运行时）
├── package.json / bun.lock    # 依赖与脚本（bun）
├── bunfig.toml / tsconfig.base.json
├── AGENTS.md                  # 本空间的构建约定说明
├── client/
│   ├── index.html
│   ├── build.mjs              # 前端构建脚本
│   ├── tsconfig.json
│   └── src/
│       ├── App.tsx            # 全部页面与模块组件（总览/账单/福利/情报/闲鱼/收藏）
│       ├── api.ts             # 类型化 RPC 客户端（类型来自 server/src/actions.ts）
│       ├── main.tsx           # 入口
│       ├── theme.css          # 主题变量（明/暗）+ Tailwind
│       └── globals.d.ts
├── server/
│   ├── tsconfig.json
│   └── src/
│       ├── actions.ts         # 全部后端动作（见下）
│       └── schema.ts          # Drizzle 表结构（见下）
├── drizzle/                   # SQL 迁移（0001 初始 / 0002 仪表盘 / 0003 闲鱼表）
└── schedules/                 # 定时与检索任务逻辑（空间外部配置的副本，已脱敏）
    ├── quan-zhou-qi-zhang-kong-tai-daily__daily@08:00:00.md
    ├── quan-zhou-qi-zhang-kong-tai-weekly__weekly@Mon-08:30:00.md
    ├── quan-zhou-qi-zhang-kong-tai-monthly__monthly@1-09:00:00.md
    ├── quan-zhou-qi-zhang-kong-tai-xianyu-mac-chrome__daily@08:10:00.md
    ├── xianyu-executor-hook.sh          # 点击检索执行器轮询脚本
    └── xianyu-executor-hook-prompt.md   # 执行器唤醒后的 agent 指令
```

## 主要模块

- **总览**：周期切换、日期、城市设置与天气（`getWeather`，缓存 1 小时）、
  最多 3 条「本周期必须关注」（临近账单 + 本期情报 mustWatch）。
- **保底线**：手动账单/续费/DDL 的增删改、完成标记，按周期窗口提醒。
- **赛博鸡蛋**：福利条目（门槛/额度/截止/难度/状态/标签/重点盯守/资格过滤/
  已领标记/手动添加/粘贴链接解析/去重/过期归档）。
- **情报模块**（刚需好价/热点/GitHub/AI 动态/产品灵感）：按期次存储，
  Top 10 + AI 严选，趋势小结、连续上榜、核实状态、多来源、往期翻看。
- **闲鱼好价**：筛选（类别多选/型号关键词/价格/成色/包邮/卖家/排序，持久保存）；
  点「保存并立即检索闲鱼」提交请求（pending），自动执行器约 1 分钟内领取
  （claimXianyuPending → running），经用户 Mac 的 Chrome 登录状态检索闲鱼在售
  商品并写回（saveXianyuListings，前 10 条、价格中位数作市场参考价、逐条风险
  等级与好价理由）；失败/0 条绝不清空已有成功批次，状态条明确报错。
  另有粘贴链接/分享文案的风险分析（analyzeXianyuLink，规则 + 模型解析）。
- **收藏**：情报与福利的收藏汇总。

## 数据表（server/src/schema.ts，SQLite + Drizzle）

| 表 | 用途 |
|---|---|
| settings | 键值设置（城市、闲鱼筛选、闲鱼检索状态/最近成功记录等） |
| editions | 每期情报（周期/范围/必须关注/趋势小结/福利汇总） |
| intel_items | 情报条目（模块/Top 或严选/排名/标题/摘要/meta/来源/发布日期/连续上榜） |
| benefits | 福利条目（字段/标签/资格/盯守/已领标记/归档/去重键） |
| bills | 手动账单/续费/DDL |
| marks | 情报已读/忽略/收藏标记（按来源 URL） |
| weather_cache | 天气缓存 |
| xianyu_listings | 闲鱼在售商品批次（价格/成色/所在地/链接/参考价/风险） |
| xianyu_analyses | 闲鱼链接风险分析报告 |

## 后端动作（server/src/actions.ts）

- 仪表盘：`getDashboard`、`refreshPeriod`（派 agent 任务真实检索本期情报）、
  `saveEdition`（检索任务回调保存期次 + 福利去重入库）
- 天气/城市：`setCity`、`getWeather`
- 账单：`upsertBill`、`deleteBill`、`toggleBillDone`
- 标记：`markItem`
- 福利：`upsertBenefit`、`parseBenefit`、`markBenefit`、`archiveBenefit`、`deleteBenefit`
- 闲鱼：`getXianyu`、`saveXianyuFilter`、`refreshXianyu`（提交检索请求）、
  `claimXianyuPending`（执行器领取）、`saveXianyuListings`（写回，防覆盖）、
  `analyzeXianyuLink`、`deleteXianyuAnalysis`

## 定时任务与检索逻辑（schedules/）

- 每日 08:00 / 每周一 08:30 / 每月 1 号 09:00（Asia/Shanghai）：
  分别调用 `refreshPeriod(daily|weekly|monthly)` 刷新对应视图。
  注意：周期刷新不包含闲鱼（云端无闲鱼登录态），绝不触碰闲鱼批次。
- 每日 08:10：agent 任务经用户 Mac 的 Chrome 登录状态按保存筛选检索闲鱼并写回。
- 点击检索执行器（hook）：每分钟轮询空间数据库的检索状态，出现 pending 请求时
  唤醒 agent 执行同样的 Mac Chrome 检索；无请求时静默、不耗模型额度。

## 本地运行 / 部署说明

这是 Muse 平台的 TypeScript Space，不是独立网站：运行时由平台提供
（`@hatch/space-sdk`，见 package.json 中指向平台本地包的 file: 依赖，
该 SDK 本体不在本包内），数据库为空间自带的 SQLite（app.db，未包含在本包中），
`ctx.agent.spawnTask` / `ctx.inference` / `ctx.tool.weather` 等能力也由平台注入。
因此本包主要用于阅读、备份与迁移到同类 Muse Space 环境；在该环境中
`bun run typecheck` 可做类型检查，`bun run build` 构建前后端
（产物 client/dist、server/dist，未包含在本包中）。
闲鱼检索依赖用户 Mac 上已登录闲鱼的 Chrome（Muse for Chrome 扩展）；
云浏览器没有闲鱼登录态，搜不到商品。

## 本包不包含

- 用户个人数据：数据库内容（城市、筛选关键词、商品记录、账单、福利、
  收藏/已读标记、情报期次等）一律未打包；
- 任何密钥/令牌/登录凭据（源码中本就没有硬编码凭据）；
- node_modules、构建产物（client/dist、server/dist、.space-build 等）、
  缓存与审计截图、空间图标。
