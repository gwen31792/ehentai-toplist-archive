# AI Coding Agent Instructions (Repo-Specific)

## Big picture
- Nx monorepo: `apps/web` (Next.js App Router on Cloudflare Workers), `apps/crawler` (scheduled/queue Worker), `packages/db` (Drizzle schema + shared Zod/types).
- Data flow: the homepage and `GET /api/v1/toplist` use the same server-side query. The TanStack table uses full rows and the API returns a filtered page of compact items.

## Cloudflare runtime guardrails
- Workers runtime only (web + crawler): avoid Node.js APIs; prefer Web Platform APIs.
- Never cache cross-request bindings/clients: in the crawler always build DB/DO stubs from the current `env` (see `apps/crawler/src/utils.ts`).

## Database access patterns
- Web (API routes): reuse `queryToplistItems` from `apps/web/src/lib/toplist-data.ts`, which calls `createDbClient(getCloudflareContext().env)`.
- Crawler: use `getDbClient(env)` (wraps `createDbClient(env)`), and keep writes batched to reduce D1 timeouts.
- Year partitions: resolve with `getToplistItemsTableByYear(list_date)`; inputs are date strings like `YYYY-MM-DD`.

## Crawler networking + scheduling
- External requests MUST go through the Durable Object proxy (`FETCH_DO`) for APAC egress: use `cfFetch`/`ehentaiFetch` in `apps/crawler/src/utils.ts`.
- Scheduler enqueues queue messages; consumers run handlers (see `apps/crawler/src/index.ts`).
- Toplist crawl runs 16 URLs (4 pages × 4 periods) with 5s gaps; temporary ban triggers a delayed retry (see `apps/crawler/src/crawl-toplist.ts`).

## Web app conventions
- Locale entrypoint: root redirects by `NEXT_LOCALE` cookie → `Accept-Language` (see `apps/web/src/app/page.tsx`).
- Next 15: `[locale]/layout.tsx` must `await params` and calls `setRequestLocale` (see `apps/web/src/app/[locale]/layout.tsx`).
- OpenNext on Workers: config in `apps/web/open-next.config.ts`, dev wiring via `initOpenNextCloudflareForDev()` in `apps/web/next.config.ts`.
- i18n strings live in `apps/web/messages/en.json` + `apps/web/messages/zh.json`.
- Remote images are restricted to `https://ehgt.org/**` (see `apps/web/next.config.ts`).
- `apps/web/src/components/ui/**` is shadcn vendor code—wrap it instead of editing directly.

## Validation & types

Web 页面与 API 共用 `apps/web/src/lib/url-params.ts` 中的日期和周期校验函数，不引入 Zod。页面只回退缺失或无效的字段。`GET /api/v1/toplist` 参数无效时在查询 D1 前返回 400，合法空榜返回 200 和含空 `items` 的对象。规范维护在 `docs/toplist.openapi.yaml`。

**Crawler**：使用 Zod 验证外部 HTML 解析结果（`apps/crawler/src/schemas.ts`），解析失败抛出明确错误。

添加新年份需要更新：
- `packages/db/src/schema/toplist-items.ts`（`SUPPORTED_TOPLIST_YEARS` + `toplistItemsTables`）
- 然后运行 `pnpm nx build db`

## Dev workflows
- Use `pnpm nx dev web` for Next.js and `pnpm nx dev crawler --mode=offline` for the Vite Worker with local bindings. Both projects configure remote D1 by default. Do not trigger live crawler jobs.
- Run `pnpm nx build <project>`, `pnpm nx lint <project>` and `pnpm nx typecheck <project>` from the root. The `cf-typegen` target runs `wrangler types` for Web and `cf workers types` for Crawler.
