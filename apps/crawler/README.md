# E-Hentai Toplist Crawler

[Worker 入口](src/index.ts) 只通过定时任务和队列处理抓取。普通 HTTP 请求统一返回 `403 Forbidden`，可据此检查本地服务是否启动。Vite 和 Cloudflare 插件 v2 直接处理 TypeScript 入口。

## 本地验证

从仓库根目录运行以下命令。开发和预览分别启动常驻服务。

```sh
pnpm install --frozen-lockfile
pnpm nx test crawler
pnpm nx typecheck crawler
pnpm nx lint crawler
pnpm nx dev crawler --mode=offline
pnpm nx build crawler
pnpm nx preview crawler --mode=offline
pnpm --dir apps/crawler exec cf deploy --dry-run
```

`pnpm nx test crawler` 使用 Node.js 内置的 SQLite 内存数据库和模拟网络响应，不访问远程 D1 或原站。

`--mode=offline` 关闭 Vite 的远程绑定。省略后会使用原有的远程 D1。即使在本地模拟环境中，任务仍可发送外部请求。验证定时分发时应模拟 D1、KV、FetchProxy、`QUEUE.send` 和 `TOPLIST_QUEUE.send`，避免触发抓取和写入。

[Cloudflare 配置](cloudflare.config.ts) 仅声明密钥名称。本地按需使用未纳入 Git 的 `.dev.vars` 或 `.dev.vars.<mode>`。执行 `pnpm nx cf-typegen crawler` 可单独生成类型。

## 定时任务

`scheduled()` 为榜单建立当日计划并向独立队列投递首条消息。其他三个任务沿用 `ehentai-toplist-archive` 队列。修改时间时同步更新 `cloudflare.config.ts` 的 `triggers.scheduled` 和 `src/index.ts` 的 `controller.cron` 分支。

| UTC cron | 消息 | 用途 |
| --- | --- | --- |
| `0 1 * * *` | `TOPLIST_QUEUE` 单页消息 | 01:07 起每 5 分钟轮流抓日、月、年、总榜，默认 20 轮，末页 07:42 |
| `0 13 * * 1` | `crawl-tags-translation` | 更新标签翻译 |
| `15 * * * *` | `update-gallery` | [画廊详情抓取与回填](../../docs/gallery-detail-backfill.md) |
| `0 */3 * * *` | `sync-preview-assets` | 每 3 小时整点补齐预览图尺寸 |

详情和预览图任务从每小时第 25 分钟起停止启动新批次，留出 5 分钟收尾。变更生产 D1 时尽量选择[生产数据库维护窗口](../../docs/toplist-operations.md#生产数据库维护窗口)。

榜单 `plan_id` 的前四项依次是日、月、年、总榜页数。旧计划只有这四项，仍按 01:05 起每 15 分钟执行。新计划追加首个时刻距 UTC 零点的分钟数和页间隔分钟数，默认 `20,20,20,20,67,5`。发布时保留当日已建计划。回滚前确认目标版本能读取正在执行的计划。

榜单由 Cloudflare Queues 在原消息上延迟重试。D1 的 `toplist_crawl_runs` 每个 UTC 归档日只保存一条调度记录，已有排名和积分用于核对实际缺口。旧队列中的 `crawl-toplists` 仅兼容同日启动或恢复。详见[四榜采集与归档规则](../../docs/toplist-operations.md)。

`FETCH_DO` 继续绑定到 `FetchProxy`。原迁移 `0001_add_fetch_proxy` 使用 `new_classes` 创建命名空间，按 [Cloudflare 迁移规则](https://developers.cloudflare.com/cf/wrangler/reference/#convert-durable-object-migrations) 在 `worker.exports` 中声明 `legacy-kv`，沿用该命名空间。

## 标签翻译同步

[翻译任务](src/crawl-tags-translation.ts)匿名下载 GitHub 最新的 `db.text.json`，请求和读取正文共用 30 秒超时。校验通过后排除 `rows`，跳过缩写后译文冲突的键，只向 KV 写入新增或变化的译文。

网络中断、超时、HTTP 429 或 5xx 时，[队列入口](src/index.ts)只重试当前消息一次。至少等待 5 分钟，遵守更长的 `Retry-After`。等待时间超过 24 小时、文件损坏、校验失败或 KV 读写出错时，记录原因并等下次定时任务。榜单采集的重试和冷却规则独立执行。
