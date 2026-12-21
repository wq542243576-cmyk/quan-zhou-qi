# 全周期掌控台

Node.js 26.13.1 + SQLite 的单用户响应式网页。以下命令均在项目根目录执行。

```sh
pnpm install
pnpm dev
```

开发页为 http://localhost:5173 ，Vite 将 /api 转发给 3001 端口。生产模式使用同一服务托管页面和接口。

```sh
pnpm run typecheck
pnpm build && pnpm start
```

生产页默认为 http://localhost:3000 。部署时保留 package.json、生产依赖、drizzle/、client/dist 和 server/dist。启动时自动建表并启用 WAL。历史 schedules 目录不参与运行。

## 可选配置

根目录 .env 支持以下变量。进程环境变量优先于文件，网页保存的设置优先于环境默认值。

| 变量 | 默认值或用途 |
| --- | --- |
| PORT | 生产端口 3000 |
| DB_PATH | data/app.db |
| LLM_API_KEY | 留空时使用本地规则 |
| LLM_BASE_URL | https://api.openai.com/v1 |
| LLM_MODEL | gpt-4o-mini |
| GITHUB_TOKEN | GitHub 搜索的可选授权 |
| ENABLE_SCHEDULER | true 或 1 启用，默认关闭 |

接口没有内置登录，适用于受信任网络。公开部署需在反向代理层为整站配置访问控制和 HTTPS。网页输入的密钥保存在 SQLite 中，设置接口仅显示掩码。留空保留密钥，清除会覆盖环境默认值。配置 AI 后，粘贴的文案和公开情报会发送到所选服务，调用失败时回退到本地规则。

## 功能

- 立即刷新按上海日期采集当天、近 7 天或近 30 天的 GitHub、Hacker News、V2EX、Hugging Face 每日论文和 RSS 内容。单源失败跳过，无有效结果保留旧期次。启用定时刷新后，运行中的服务于上海时间每日 08:00、周一 08:30、每月 1 日 09:00 分别生成日报、周报、月报。
- 设置城市后查询 Open-Meteo，缓存一小时。支持手动账单与日程、福利解析、收藏、闲鱼文案风险分析和参考价对比。
- 闲鱼支持粘贴 JSON 数组或包含 listings 的对象，每批最多 30 条。非空批次替换上一批，空批次默认保留。页面提交检索只会排队，外部脚本可调用 claimXianyuPending 领取后回传。服务不内置闲鱼登录或抓取。
- GET /api/health 检查服务。POST /api/actions 接受 JSON 对象，action 指定动作，args 传入参数。以下示例读取看板。

```sh
curl -H 'Content-Type: application/json' -d '{"action":"getDashboard","args":{"period":"daily"}}' http://localhost:3000/api/actions
```

外部脚本回传闲鱼批次的请求体格式如下。

```json
{"action":"saveXianyuListings","args":{"listings":[{"title":"商品标题","url":"https://example.org/item","price":100}],"note":"本地导入"}}
```
