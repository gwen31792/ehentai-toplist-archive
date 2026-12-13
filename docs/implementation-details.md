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
- 爬虫解析：Cheerio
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

类型检查和 Lint 可用 `pnpm nx run-many -t typecheck lint`。仅预演 Crawler 部署时使用以下命令，不会上传 Worker。

```sh
pnpm nx build db
pnpm --dir apps/crawler exec cf deploy --dry-run
```

## Worker 构建方式

- Web 通过 `next dev` 开发，`next build` 构建 Next.js 应用。预览和部署使用 [OpenNext](https://developers.cloudflare.com/workers/framework-guides/web-apps/opennext/) 和 Wrangler，Worker 入口和静态资源见 [wrangler.jsonc](../apps/web/wrangler.jsonc)。
- [Crawler](../apps/crawler/README.md) 使用 [Cloudflare Vite 插件 v2](https://developers.cloudflare.com/workers/vite-plugin/v2-beta/) 直接打包 `src/index.ts`，通过 [`cf`](https://developers.cloudflare.com/cf/projects/) 部署。配置见 [cloudflare.config.ts](../apps/crawler/cloudflare.config.ts)，构建结果位于 `apps/crawler/.cloudflare/output/v1/`。
