# 四榜迁移、上线和故障恢复

本地实现对应[采集方案](toplist-crawl-expansion.md)。这里只说明上线操作，线上迁移、资源创建和发布需要另行授权。

## 本地迁移

[迁移工具](../packages/db/sql/migrate-toplist.mjs)只接受已有的本地 SQLite 文件。先在副本上运行。工具发现所有四位年份分区，逐表检查复合主键和已有积分列，补充可空的 `points INTEGER`、联合索引以及[每日调度表](../packages/db/sql/create-toplist-crawl-runs.sql)。已有表缺少 `toplist_crawl_runs.claim_id` 或 `galleries.created_at` 时也会补列。任何分区校验失败都会回滚本地事务。第一步保留旧索引。

```sh
node packages/db/sql/migrate-toplist.mjs /path/to/copy.sqlite
pnpm nx build db
pnpm nx run-many -t test -p db crawler web
```

核对副本中各年的行数、主键、历史名次、积分及查询计划。确认新索引可用后再执行第二步，随后复查。

```sh
node packages/db/sql/migrate-toplist.mjs /path/to/copy.sqlite --drop-legacy
```

自动化测试使用内存数据库。Web 测试会分别在旧索引、双索引、仅新索引三种条件下对真实联表查询执行 `EXPLAIN QUERY PLAN` 并比对四榜返回内容。Crawler 测试模拟队列、时钟、HTML、KV 和 D1 事务。请勿用带远程绑定的开发服务器回放。

## 获准后的发布顺序

1. 核实 D1 实例、容量、恢复点和实际分区清单。创建以 UTC 日期为唯一主键的[每日调度表](../packages/db/sql/create-toplist-crawl-runs.sql)。用 `PRAGMA table_info` 检查已有表，仅在缺列时执行 `ALTER TABLE toplist_crawl_runs ADD COLUMN claim_id TEXT` 和[画廊创建日期迁移](../packages/db/sql/add-gallery-created-at.sql)。逐年按[增量 SQL](../packages/db/sql/migrate-toplist-items.sql)分段执行，先查列再补 `points`。历史创建日期和积分保持 `NULL`。跨年前用[模板](../packages/db/sql/create-toplist-table.sql)建好 2027 表，代码已支持 2023–2027。
2. 逐年建非唯一索引 `list_date_period_rank_idx_YYYY`。用 `PRAGMA index_info` 核对顺序为 `list_date, period_type, rank`，确认计划按前两列查找且没有临时排序，核对迁移前后结果，再单独移除 `list_date_idx_YYYY` 并复查。保留复合主键和自动索引。建索引会产生写入和临时空间开销。
3. 创建 `ehentai-toplist-archive-toplist`，核对同一 Worker 的 `TOPLIST_QUEUE` 生产者与消费者指向它。消费者每批 1 条、并发 1、平台最多重试 3 次。保留原队列、Cron 和 FetchProxy。预演只能检查声明和构建结果，不能证明线上队列、权限或绑定可用。
4. 先发布 Web，确认旧榜仍可读取，历史未知分数显示为 `—`。再在下一次 UTC 01:00 前发布 Crawler，避免新旧采集同时运行。含昨天在内的非空历史榜单使用 `toplist-items-v2` 缓存 6 小时。客户端已有路由页面可能复用 5 分钟。
5. 归档日只通过 D1 和 Worker 日志验收采集。UTC 01:00 核对当天唯一一条调度记录和固定的四榜深度，01:05 看日榜首批 50 条，正常情况下 20:50 发起最后一页。即使已经抓完，[当天的榜单仍未开放](toplist-history-only.md)。日历不可选当天，直接访问当天链接应显示 UTC 昨天的同周期榜单，API 查询当天应返回 400。
6. 下一个 UTC 零点（北京时间 08:00）后刷新首页，确认默认显示刚开放的日榜。用同一归档日期分周期核对页面、API 与 D1，同一画廊跨榜可有不同积分。缺页时保留实际名次，空榜时页面显示暂无存档，API 返回 200 和 `[]`。

旧的逐页进度表仅用于上一版本地预演。如果本地副本已有该表，迁移会保留它，运行时不再读写。请在新归档日启用每日调度，避免中途切换。旧队列的 `crawl-toplists` 字符串仍可按原日期启动。独立队列只接受带投递标识的 v2 消息。

## 检查与恢复

用[只读核对 SQL](../packages/db/sql/check-toplist.sql)替换日期和年份后检查进度和数据。无计划行要查 Cron 和启动错误。默认计划为 `20,20,20,20`，依次对应日、月、年、总榜。四榜应各有 20 个成功页，1,000 行、1,000 个不同名次、1,000 个不同 ID、1,000 个非空积分，首尾名次为 1 和 1,000。检查负分和逆序积分，允许同分。部分页仍可有已入库的有效排名。

1. `sequence` 指向当前任务，按冻结的 `plan_id` 推导周期、原站页码和原计划时刻。默认完成后为 81。`not_before` 是 UTC 毫秒。重试会更新这条记录，历史页明细从 Worker 日志和年度排名表核对。SQL 中的 `slots` 查询会列出所有缺口，包含还未到时的名次。
2. `pending` 表示待发送或发送结果未确认。`queued` 仅说明曾投递成功，平台耗尽重试后仍可能保留该值。`fetching` 表示已经认领，请求可能还未发出。提交排名时同一事务推进序号。若下一项投递失败，原消息重投只补发下一项。每次补发更换 `dispatch_id`，同一消息每次认领更换 `claim_id`。
3. `retry` 由 [Queue 原消息重试](https://developers.cloudflare.com/queues/configuration/batching-retries/)驱动。普通 HTTP 错误（包括 401、403、404、408、451、5xx）和 HTTP 200 明确拒绝页依次等 60、300、900 秒。429 或明确临时封禁每次至少冷却一小时，遵守更长的 `Retry-After`。投递次数包含非抓取故障，日志里的 `delivery` 不能直接当成原站请求次数。
4. 第四次投递仍遇上述错误时，`failed_pages` 加一并继续下一页。最后一次限流的冷却也适用于下一页，例如 08:06 解除限流，下一页最早 08:20 请求。计划全部处理完后，有失败页记为 `incomplete`，否则为 `complete`。若还需重试或抓下一页，但已无法在 UTC 当天安排，则记为 `stopped`。午夜后旧消息不访问原站，次日启动时封存中断的旧记录。
5. 跨日冷却对新榜仍有效。首条消息投递和消费前都核对以往调度记录中最晚的 `not_before`。例如总榜末页在 20:50 收到 6 小时冷却，新榜首个请求顺延至次日 02:50。冷却覆盖全天时记录 `stopped`，不补抓旧榜。
6. 看到 `delivery budget exhausted` 或超过 `not_before` 15 分钟仍无进展时，结合日志和队列积压确认是否中断。确认中断后，若当天还没有调度记录，或状态为 `pending`、`queued`、`retry`，可在同一 UTC 日向原队列 `ehentai-toplist-archive` 发送一次 JSON 字符串 `"crawl-toplists"`。已有 `dispatch_id` 时，[恢复入口](../apps/crawler/src/toplist-queue.ts#L87)要到 `not_before` 后 15 分钟才接受补投。新消息从第 1 次投递开始，仍遵守冷却。恢复入口不会重启 `fetching` 或终态任务。

- 详情和预览图独立运行。分别观察按 ID 去重的待首查、到期复查、缺画廊资料和预览图积压。详情每天最多检查 2,400 条，四榜 4,000 条排名可能重复。详情不能凭排名 ID 创建缺失的画廊。代理实例会短暂延后紧随榜单的补全请求，仍需观察跨队列的实际出站间隔。
- 降载只调[下一期各榜页数](../apps/crawler/src/toplist-plan.ts)，保留已冻结计划和历史展示范围。需要回滚时先停止新采集并核对积压消息，再回退 Worker。保留新 Web 可继续展示已归档分数。回滚索引时先建回旧索引再移除联合索引，保留积分列、进度和已有排名。

### D1 故障时如何判断能否恢复

| 日志或现场状态 | 处理 |
| --- | --- |
| `run read failed before request` | 本次没有出站。原消息重试，若出现 `delivery budget exhausted`，按上文核实是否需要人工补投。 |
| `claim unconfirmed before request` | 本次没有出站。若认领已写入但回读失败，原消息可凭同次认领的回执恢复。 |
| `commit unconfirmed` | 先回读当前序号。已提交则沿用已保存的结果。未提交时尝试单独保存重试或停止决定，有待写排名时不得推进序号。 |
| 重投时仍为 `fetching` | 仅当代理回执与当前 `claim_id` 一致且到达回执约定时刻，才允许重新认领。无回执、读不到或标识不符时以 `unconfirmed_response` 停止。 |
| `dispatch unconfirmed` | 核对当前序号和投递标识。若上一页已提交，只补发当前序号。日志中的 `sent` 表示是否收到发送成功的返回。 |

[FetchProxy](../apps/crawler/src/index.ts) 在现有存储中只用两个固定键。`lastToplistAt` 用于重建后继续执行 5 秒间隔。`toplistRetry` 记录认领标识和最早重试时间。跨日限流先备份截止时间，若 D1 写入失败后旧记录被封存为 `expired`，新榜只采信与旧认领匹配的回执。同日重试仍只在 D1 未确认且本次未出站或已知允许重试时写回执。网络中断导致响应未知时不写回执。代理不负责发消息。

### 核对画廊与冲突

- `unique_ids` 统计当日四榜去重 ID。`unchecked` 仅统计其中有资料但未检查的画廊，可能含无效链接。`missing` 是只有排名、缺少画廊记录的 ID 数。
- `new_galleries` 按首次入库的 UTC 日期计数，启用前的历史新增数未知。另执行 `first_ranked_sql` 返回的只读语句，得到跨已有年度分区去重的首次上榜数。缺失的历史分区或漏抓会影响首次上榜判断。
- `pending_first_check` 与 `due_recheck` 统计全库中符合详情链接和 ID 规则的当前积压，不限当日上榜或单批 100 条。核对实时积压时把该查询的 `{DATE}` 替换为 UTC 今天。复查日期须严格早于一个月前。
- `Toplist conflicts.` 按名次列出原因。`id_conflict` 指同行的种子与详情 ID 不符，`rank_conflict` 指已有名次与 ID 的对应关系冲突，`points_conflict` 指已知分数不同。并发冲突触发整批回滚后会重新核对，无法复核的写库故障按存储错误处理。

## 本地验证记录

- 全仓 125 项测试通过（DB 3、Crawler 105、Web 17），另通过全仓 lint、类型检查、格式检查以及 DB 和 Crawler 构建。[队列回放](../apps/crawler/test/toplist-queue.test.mjs)覆盖普通 HTTP 错误和拒绝页耗尽后继续、第四次限流后下一页遵守冷却、提前投递、D1 备用写入、末页失败及 UTC 跨日。新增用例核对跨日冷却叠加 D1 故障、午夜人工启动早于限流响应、认领过程中发送方完成记账，以及坏 ID 和坏积分同时出现后重试补齐。
- 用 Miniflare 加载 Crawler 构建产物，拦截外部请求。保留本地存储重启运行时，122 毫秒后读回同一回执。重建和复用代理时测得两次 `fetch` 间隔分别为 5,005 和 5,002 毫秒。另接入本地 D1 和代理，模拟队列、消费时钟和 429 响应。认领后阻断 D1 更新，03:04:59 的提前重投仍需再等一秒，03:05 成功写入 50 条，下一页计划为 03:20。
- 此前的 Crawler 部署预演产物中，[队列配置](https://developers.cloudflare.com/cf/projects/cloudflare-config/)包含两个消费者。未访问原站或生产 D1。
- 正常回放从 UTC 01:05 到 20:50，共 80 次请求、4,000 行。第 60 项仅失败一次时共 81 次请求。重试在 15:51 成功时第 61 项仍为 16:05，延误到 16:12 后第 61 项改为 16:20。注入第 3 组写入失败后，模拟的 [D1 批处理事务](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)同时回滚整页排名和当日序号。提交后投递失败只补发消息。另测了并发恢复、提交回包超时、跨日、拒绝访问及限流与 D1 故障同时发生的情况。
- 用 Miniflare 的本地 D1 绑定另做整日回放，队列、时钟及原站响应均为模拟。第 60 项遇到一次 503，全天共 81 次请求，最后一页 20:50 发起。验收 SQL 查到一条调度记录，四榜各 1,000 条，缺失名次、缺失积分和逆序积分均为 0。
- 此前的本地 Next.js 生产构建使用内存数据库和模拟图片。1,000 行样本的初始 HTML 为 430,718 字节，默认只渲染 10 张图。另一个查询样本的 API JSON 为 335,290 字节。两者数据不同，不能相加。真实大小受标题、标签和链接长度影响。表格模型从 1,000 行筛到 37 行的一次测试约为 0.8–2.5 毫秒，不含网络及浏览器绘制时间。
- 后台浏览器核对每页 10、20、50、100 条分别为 100、50、20、10 页，默认末页 991–1,000 名，百条末页 901–1,000 名。历史 200 行共 20 页，237 行共 24 页，末页筛到 37 行回到第 1 页。另核对缺资料占位、清空与恢复、空榜、跨榜保留、切换查询和刷新后的页长。
- [请求取消信号](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#enable-requestsignal-for-incoming-requests)已显式传给代理出站请求，另有代理侧 30 秒超时。本地验证覆盖代码中的信号传递与响应流中止，实际跨 Worker 的取消、原站 HTML、限流和队列延时仍需在获准上线后确认。
