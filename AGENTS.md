# AGENTS.md

本文件为 AI 编程助手在本仓库中工作提供指引。

## 项目概述

E-Hentai Toplist 历史数据展示网站。Next.js 16 + React 19，Nx monorepo，部署到 Cloudflare Workers，D1 数据库。

## 开发命令

所有命令在根目录执行，Nx 命令统一使用 `pnpm nx`，格式 `pnpm nx <target> <project>`（也可以写成 `pnpm nx run web:build`）：

```bash
# Web 应用
pnpm nx dev web              # 开发服务器（Turbopack）
pnpm nx build web            # 生产构建
pnpm nx lint web             # Lint 检查
pnpm nx typecheck web        # 类型检查
pnpm nx test web             # 页面、API、Markdown、服务发现、榜单缓存和主题测试，使用模拟 D1

# 全仓检查和格式化
pnpm nx run-many -t lint typecheck
pnpm nx format:check --all   # Oxfmt 检查
pnpm nx format:write --all   # Oxfmt 写入

# Crawler
pnpm nx dev crawler --mode=offline   # Vite + 本地绑定
pnpm nx build crawler        # 构建纯后端 Worker
pnpm nx preview crawler --mode=offline
pnpm nx deploy crawler       # 部署到 Cloudflare
pnpm nx cf-typegen crawler   # 生成 Workers 类型（typecheck 会先自动执行）

# 数据库包（修改 schema 后必须执行）
pnpm nx build db

# Crawler 部署预演（先构建 db）
pnpm --dir apps/crawler exec cf deploy --dry-run

# Web 特定命令（apps/web 目录下）
cd apps/web
pnpm cf-typegen              # 生成 Cloudflare 环境类型
pnpm preview                 # 预览构建
pnpm run deploy              # 部署
```

两个项目的 D1 开发绑定都启用了远程访问。`--mode=offline` 仅适用于 Crawler 的 Vite 开发和预览，关闭远程绑定后仍需避免触发真实抓取任务。

## 项目架构

```
apps/web/        → Next.js 前端（Edge Runtime）
apps/crawler/    → Cloudflare Worker 爬虫
packages/db/     → 共享数据库 schema、类型、Zod 验证
```

技术栈：React 19 + Next.js 16 | Tailwind + shadcn/ui | Drizzle ORM + D1 | next-intl | @opennextjs/cloudflare

## 数据库

### 生产数据库维护窗口

修改生产 D1 时，尽量安排在北京时间榜单采集结束后至次日 09:00 前的每小时后半段（半点至下一整点），优先选择晚间，例如 20:30–21:00。变更前先核对线上排期、实际采集进度、重试和在途写入，给操作和验收留足时间。详见[生产数据库维护窗口](docs/toplist-operations.md#生产数据库维护窗口)。

### 表结构
- `galleries`: 画廊信息
- `toplist_items_YYYY`: 按年分区的排行榜数据（2023、2024、2025...）

### 数据访问
```typescript
import { createDbClient } from '@ehentai-toplist-archive/db'
const db = createDbClient(getCloudflareContext().env)
```

### 添加新年份分区
1. `packages/db/src/schema/toplist-items.ts` 扩展 `SUPPORTED_TOPLIST_YEARS`
2. `toplistItemsTables` 添加新年份映射
3. `pnpm nx build db` 重新构建

## 数据验证

### Zod 使用场景

Web 和 Crawler 从 `@ehentai-toplist-archive/db` 导入数据库表、类型和周期常量。周期值统一定义在 `packages/db/src/period-type.ts`。运行 `pnpm nx test db` 可验证主入口不加载 Zod，且校验入口复用同一份周期值。

只有 Crawler 从 `@ehentai-toplist-archive/db/zod` 导入以下基础规则，用于解析外部数据。抓取相关的业务校验定义在 `apps/crawler/src/schemas.ts`。
- `dateStringSchema` - 日期字符串验证（YYYY-MM-DD 格式）
- `periodTypeSchema` - 周期类型验证
- `galleryInsertSchema` - Gallery 插入数据验证（drizzle-zod 生成）

### Web 页面和 API 参数校验

日期和周期规则简单，页面与 API 共用 `apps/web/src/lib/url-params.ts` 中的 `isValidListDate` 和 `isPeriodType`，不引入 Zod。日期必须是 `YYYY-MM-DD` 格式的真实日期。页面、日历和 API 共用 `apps/web/src/lib/toplist-date.ts` 的归档范围，从 2023-11-15 到 UTC 昨天，含首尾两天。

- 页面只回退缺失或无效的字段。`date` 默认取 UTC 昨天，`period_type` 默认取 `day`。四个周期均按归档日期开放，空榜不自动回退，不展示采集进度。
- `GET /api/v1/toplist` 要求 `list_date` 和 `period_type` 均有效。先按原始名次闭区间限定范围，再筛选，按匹配结果用 `page` 和 `limit` 翻页。参数无效返回 400，不查询 D1。空榜返回 200，保留榜单信息，`items` 为空数组、`next` 为 `null`。

### Crawler：Zod 适合解析外部数据

Crawler 使用 parse5 解析榜单 HTML，再用 Zod 校验提取的字段。
- 外部数据格式可能变化，需要严格验证
- 解析失败应该抛出明确错误，便于调试

## 开发约定

### 代码注释
- 对较长函数、非显而易见的生命周期/状态同步/持久化逻辑，至少在函数入口或关键代码块前保留一行说明性注释，说明这段代码解决什么问题或为什么需要这样做
- 函数内部如果出现类似较长或复杂的分支、异步守卫、跨环境兼容逻辑，也应添加一行说明；避免只复述代码字面行为的空注释

### 组件
- 不要修改 `src/components/ui/` 下的 shadcn/ui 组件，需要自定义时创建包装组件
- 表格使用 `@tanstack/react-table`，`TableHeaderControls` 提供 OR/AND tag 过滤
- 列设置持久化在 localStorage

### 前端 UI
- 默认不要新增 ARIA 相关属性或文案，例如 `aria-label`、`aria-describedby`；除非用户明确要求，否则保持界面实现中不包含 ARIA 相关内容

### 面向 LLM 的访问
- 本站公开内容向所有 LLM、AI 助手和爬虫开放，允许任意用途，包括批量下载、索引、检索、生成回答、商业使用、训练和微调。无需注册、密钥、付费、另行许可、指定 User-Agent、署名或回链，不设 LLM 专属配额或频率限制。外链目标遵循各自的规则，本站爬虫仍遵守[采集与重试规则](docs/toplist-operations.md#缺页与中断)。
- 通过独立文件、HTTP 响应头和数据接口提供[机器可读内容](docs/implementation-details.md#markdown-与服务发现)。保持中英文网页的浏览器标题、文案、布局、控件和交互不变，不在页面中插入可见或隐藏的助手专用内容。

### API
- 首页、Markdown 和 JSON API 共用 `apps/web/src/lib/toplist-data.ts` 的 `queryToplistItems`，客户端组件不直接访问数据库
- `GET /api/v1/toplist` 默认返回五个精简字段，`view=full` 返回 18 个字段。`GET /api/v1/toplist/options` 从未筛选整榜提取候选，日期和周期分别默认 UTC 昨天和 `day`，仅对标签分页。详见[榜单查询规则](docs/toplist-operations.md#markdown-与-json-查询)。
- `tag` 和 `gallery_type` 按原始查询串的裸逗号分项，再逐项解码一次。OpenNext 会改写查询串，保留 `custom-worker.ts` 传递的原串。页面与 API 共用 `gallery-tags.ts` 解析完整标签。
- 只维护 [OpenAPI YAML](docs/toplist.openapi.yaml)。Web 开发、测试、构建时生成 `apps/web/public/openapi.json`，生成文件不提交。修改接口时同步检查 `llms.txt`、API 目录、HTTP 发现链接和测试。
- 日期和周期切换走 Next.js 路由导航，`experimental.staleTimes.dynamic` 允许客户端在 5 分钟内复用动态页面，包含空榜页面
- Cloudflare Cache API 按日期和周期缓存非空历史榜单 6 小时。UTC 当天、空结果和错误不写入服务端缓存。只缓存查询结果，避免共享带用户偏好的页面

### URL 参数
- 路由: `/[locale]?date=YYYY-MM-DD&period_type=day|month|year|all`
- `useSearchParams` 必须包裹在 Suspense 边界中（Next.js 15）
- 默认值：`date` = UTC 昨天，`period_type` = `'day'`
- 日期范围：2023-11-15 至 UTC 昨天，详见[历史榜单访问规则](docs/toplist-operations.md#历史榜单访问规则)

### i18n
- 翻译文件：`apps/web/messages/{en,zh}.json`
- Locale 导航使用 `lib/navigation` 的 `Link`
- `LanguageSelector` 同步 `NEXT_LOCALE` cookie 和 localStorage

### 类型安全
- 修改 `packages/db` 后必须 `pnpm nx build db`
- Web 用 `wrangler types` 生成 `apps/web/cloudflare-env.d.ts`，Crawler 用 `cf workers types` 或 Cloudflare Vite 插件生成 `apps/crawler/.cloudflare/types/index.d.ts`。生成文件不提交到 Git。
- `typecheck` 依赖 `cf-typegen`，绑定、兼容日期或 CLI 版本变化后直接跑 typecheck 即可
- 远程图片只允许 `ehgt.org`（配置在 `next.config.ts` 的 `remotePatterns`）

### Next.js 注意
- `page.tsx` 使用 async `cookies()`/`headers()`
- `[locale]/layout.tsx` 必须 await `params`（现在是 Promise）
- OpenNext 配置在 `apps/web/open-next.config.ts`

## Crawler 工作原理

- 入口：`apps/crawler/src/index.ts`，通过 Cloudflare Queue 触发
- `scheduled()` 按 cron 向队列投递消息，由 `queue()` 消费执行。现有任务包括 toplist 抓取、gallery 详情更新、tags 翻译抓取和预览图尺寸同步。
- 审查详情解析、校验或 `galleries.updated_at` 的改动时，先读[画廊详情抓取与回填](docs/gallery-detail-backfill.md)。下架后要保留历史资料，避免每小时重复抓取。首次抓取失败时还要检查后续榜单能否补写。
- 修改 `apps/crawler/cloudflare.config.ts` 的 `triggers.scheduled` 时，必须同步修改 `apps/crawler/src/index.ts` 中基于 `controller.cron` 的分发分支，否则对应任务不会入队。
- 外部请求通过 `FetchProxy` Durable Object 代理，位置偏好为 APAC
- 榜单 HTTP 错误和 HTTP 200 明确拒绝页共用单页重试，耗尽后记失败并继续下一页。429 和明确临时封禁每次至少冷却一小时，遵守更长的 `Retry-After`，跳页也不跳过冷却。仅 `gdata` 详情任务在 451 + GB trace 时抛出 `AbortCrawlError` 停止本轮
- 使用 parse5 解析榜单 HTML，分别校验排名和画廊资料，批量 upsert 到 D1

## 运行时约束

- Cloudflare Workers Edge Runtime：禁止 Node.js API（fs, crypto 回调等）
- 数据库绑定名称 `DB`，配置在 `apps/web/wrangler.jsonc` 和 `apps/crawler/cloudflare.config.ts`
- 始终用 `createDbClient(getCloudflareContext().env)` 创建数据库客户端

## 常见问题

- **数据为空**: 检查年份是否有对应分区表，确认 `period_type` 拼写
- **TypeScript 报错**: `pnpm nx cf-typegen <project>` 重新生成 Cloudflare 类型
- **db 包修改后未生效**: `pnpm nx build db`
- **代码检查与格式化**：Oxlint 只使用 `.oxlintrc.json` 中的原生规则。Oxfmt 根据 `.oxfmtrc.json` 处理排版、导入分组和 Tailwind 类名排序。

## 关键文件

- Web API: `apps/web/src/app/api/v1/toplist/route.ts` 和同目录的 `options/route.ts`
- Web 参数验证和响应: `apps/web/src/lib/{url-params,toplist-query,toplist-api}.ts`
- 数据表格: `apps/web/src/components/data-table.tsx`
- i18n: `apps/web/src/i18n/*`, `apps/web/messages/`
- 数据库 schema: `packages/db/src/schema/*`
- Zod 验证（仅 Crawler 使用）: `packages/db/src/zod/*`
- 爬虫: `apps/crawler/src/{index,crawl-toplist,update-gallery}.ts`

## Git 约定

- 修改代码时不要把进行中的修改自动加入 Git 暂存区；除非用户明确要求执行 Git 相关命令，否则不要运行 `git add`。

### Commit Message 规范
- 优先使用 Conventional Commits 格式：`type(scope): summary`
- 默认使用仓库里已经在用的类型：`feat`、`fix`、`refactor`、`chore`、`docs`；仅在明确是性能优化时使用 `perf`
- 当改动明确只涉及某个项目或模块时，建议加上 scope。仓库里常见的 scope 包括 `crawler`、`web`、`db`、`nx`、`date-picker`
- `summary` 尽量使用简体中文，产品名、库名、框架名和技术关键词保留原文
- `summary` 保持单行，描述要具体、直接、偏动作导向，通常不加句号
- 一个 commit 只表达一个主要意图；如果包含几处相关改动，优先概括最核心的用户可见变化或架构变化
- 如果需要补充上下文，可以在标题下空一行，再用简短正文说明原因、影响范围或后续注意事项
- 推荐使用具体表达，例如 `feat(crawler): 增加 gallery 详细信息解析`、`fix(web): 修复表格列设置切换无效及状态不同步问题`、`chore: 升级 Next.js 至 16.0.7`

<!-- nx configuration start-->
<!-- Leave the start & end comments to automatically receive updates. -->

## General Guidelines for working with Nx

- For navigating/exploring the workspace, invoke the `nx-workspace` skill first - it has patterns for querying projects, targets, and dependencies
- When running tasks (for example build, lint, test, e2e, etc.), always prefer running the task through `nx` (i.e. `nx run`, `nx run-many`, `nx affected`) instead of using the underlying tooling directly
- Prefix nx commands with the workspace's package manager (e.g., `pnpm nx build`, `npm exec nx test`) - avoids using globally installed CLI
- You have access to the Nx MCP server and its tools, use them to help the user
- For Nx plugin best practices, check `node_modules/@nx/<plugin>/PLUGIN.md`. Not all plugins have this file - proceed without it if unavailable.
- NEVER guess CLI flags - always check nx_docs or `--help` first when unsure

## Scaffolding & Generators

- For scaffolding tasks (creating apps, libs, project structure, setup), ALWAYS invoke the `nx-generate` skill FIRST before exploring or calling MCP tools

## When to use nx_docs

- USE for: advanced config options, unfamiliar flags, migration guides, plugin configuration, edge cases
- DON'T USE for: basic generator syntax (`nx g @nx/react:app`), standard commands, things you already know
- The `nx-generate` skill handles generator discovery internally - don't call nx_docs just to look up generator syntax


<!-- nx configuration end-->
