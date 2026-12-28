# 技术栈

本项目使用 React 19 + Next.js 16，运行和部署在 Cloudflare Workers 上。

- Monorepo：pnpm + Nx
- 前端样式：shadcn/ui + Tailwind CSS
- UI 基础组件：Radix UI
- 表格：TanStack Table + TanStack Virtual
- ORM 框架：Drizzle ORM
- 数据校验：Zod
- 语言：TypeScript
- 数据库：Cloudflare D1
- 国际化：next-intl
- 榜单 HTML 解析：parse5
- Web 部署使用 OpenNext for Cloudflare 和 Wrangler
- Crawler 开发和部署使用 Cloudflare CLI（`cf`）、Vite 和 `@cloudflare/vite-plugin` v2
- Cloudflare 服务：D1、KV、Queues、Durable Objects、Cron Triggers

## 本地开发和构建

从仓库根目录执行 `pnpm install --frozen-lockfile`。当前锁定的 `cf` 支持 Node.js `^22.23.0 || ^24.22.0 || ^26.12.0`。首次开发前执行 `pnpm nx build db` 构建共享的 db 包。

| 操作 | Web | Crawler |
| --- | --- | --- |
| 本地开发 | `pnpm nx dev web` | `pnpm nx dev crawler --mode=offline` |
| 构建 | `pnpm nx build web` | `pnpm nx build crawler` |
| 构建预览 | `pnpm nx preview web` | `pnpm nx preview crawler --mode=offline` |
| 生成类型 | `pnpm nx cf-typegen web` | `pnpm nx cf-typegen crawler` |
| 实际部署 | `pnpm nx deploy web` | `pnpm nx deploy crawler` |

**两个项目都保留了原有的远程 D1 开发绑定。** `--mode=offline` 仅适用于 Crawler，关闭 Vite 的远程绑定后仍需避免触发真实抓取任务。

### 代码检查与格式化

- `pnpm nx run-many -t lint typecheck` 运行 [Oxlint 原生规则](../.oxlintrc.json)和 TypeScript 类型检查。React 和 Next.js 规则仅应用于 Web。
- `pnpm nx format:check --all` 检查格式，`pnpm nx format:write --all` 按 [Oxfmt 配置](../.oxfmtrc.json)格式化 JS/TS 源码、分组导入并排序 Tailwind 类名。两种工具都跳过 shadcn/ui 和生成文件。
- `pnpm --dir apps/web run lint:fix` 自动修复并格式化 Web 的 `src`。VS Code 使用 `oxc.oxc-vscode` 扩展。

检查导入时需同时运行类型检查。单独运行 Oxlint 可能漏掉无效路径和错误的 TypeScript 命名导入。Oxfmt 排序时不会检查 Tailwind 类名是否存在或相互冲突。

### Crawler 部署预演

以下命令不会上传 Worker。

```sh
pnpm nx build db
pnpm --dir apps/crawler exec cf deploy --dry-run
```

## Worker 构建方式

- Web 通过 `next dev` 开发，`next build` 构建 Next.js 应用。预览和部署使用 [OpenNext](https://developers.cloudflare.com/workers/framework-guides/web-apps/opennext/) 和 Wrangler，Worker 入口和静态资源见 [wrangler.jsonc](../apps/web/wrangler.jsonc)。
- [Crawler](../apps/crawler/README.md) 使用 [Cloudflare Vite 插件 v2](https://developers.cloudflare.com/workers/vite-plugin/v2-beta/) 直接打包 `src/index.ts`，通过 [`cf`](https://developers.cloudflare.com/cf/projects/) 部署。配置见 [cloudflare.config.ts](../apps/crawler/cloudflare.config.ts)，构建结果位于 `apps/crawler/.cloudflare/output/v1/`。

## 榜单访问

首页、Markdown 和 JSON API 共用 [`queryToplistItems`](../apps/web/src/lib/toplist-data.ts)。非空历史榜单按归档日和周期缓存 6 小时，空榜和错误不缓存。各入口的日期、筛选和分页差异见[历史榜单访问规则](toplist-operations.md#历史榜单访问规则)。

### 榜单 API

- 两个 JSON 接口的字段和响应示例以 [OpenAPI YAML](toplist.openapi.yaml) 为准。Web 开发、测试和构建时由 [Redocly](../apps/web/scripts/openapi.mjs) 校验并生成 `apps/web/public/openapi.json`，生成文件不提交。
- [Worker 入口](../apps/web/custom-worker.ts)保留 OpenNext 改写前的查询串。解析 `tag` 和 `gallery_type` 时，先按裸逗号分项，再逐项解码一次。Markdown 语言跳转和纠错链接也要保留分隔符与值内 `%2C` 的区别。

### Markdown 与服务发现

- [`robots.txt`](../apps/web/src/app/robots.ts) 允许所有爬虫访问，与榜单 HTML、Markdown 和 JSON 共用 [`Content-Signal`](../apps/web/src/lib/site.ts) 的 `search=yes, ai-input=yes, ai-train=yes`。[站点地图](../apps/web/src/app/sitemap.ts)收录中英文关于页和全部非空历史榜单，包含缺页的榜单。
- 从首页的 [`Link` 响应头](../apps/web/src/lib/toplist-links.ts)可找到 [`/llms.txt`](../apps/web/public/llms.txt)、[API 目录 `/.well-known/api-catalog`](../apps/web/src/app/.well-known/api-catalog/route.ts) 和 `/openapi.json`。榜单网页还提供同榜规范地址、中英文链接、JSON 和 Markdown 的第一页及筛选选项。
- `/index.md` 复用[首页语言选择](../apps/web/src/proxy.ts)，以 307 跳转至 `/zh/index.md` 或 `/en/index.md`。[直链](../apps/web/src/app/%5Blocale%5D/index.md/route.ts)始终返回对应语言的 Markdown。翻页链接固定归档日和周期，跨 UTC 零点仍指向同一榜。
- `/zh` 和 `/en` 的 GET、HEAD 请求由 Worker [协商格式](../apps/web/src/lib/toplist-negotiation.ts)，跳过服务端组件导航和预取。优先返回权重较高的格式。正权重相等时，明确列出 `text/markdown` 才优先返回 Markdown。省略 `Accept` 或仅用通配符时默认 HTML。两种格式都被排除时返回 406。协商响应保留 `Vary: Accept`，Markdown 返回 `Cache-Control: no-store`。
- [Markdown 正文](../apps/web/src/lib/toplist-markdown.ts)只使用 `date`、`period_type` 和 `page`，重复字段取首值。参数未完全生效时，标题下方提示相关字段和实际榜单、页码。误传的 API 条件通过[接口校验](../apps/web/src/lib/toplist-query.ts)后才提供纠错链接。页尾和响应头里的 JSON 链接始终对应实际展示的这一页。

### 验证榜单访问

- `pnpm nx test web` 使用模拟 D1，覆盖[服务发现](../apps/web/test/toplist-discovery.test.mjs)和 [Markdown](../apps/web/test/toplist-markdown.test.mjs)。[接口测试](../apps/web/test/toplist-openapi.test.mjs)用 Ajv 对照展开后的 OpenAPI 规范检查路由响应。
- `pnpm nx dev web` 可检查直链。验证 Worker 的内容协商和原始查询串需用 `pnpm nx preview web`。默认绑定远程 D1，只做读取。写入模拟数据时使用独立配置和隔离的本地 D1。
