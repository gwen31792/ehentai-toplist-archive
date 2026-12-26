# 榜单跨年准备与验收

**生产 D1 要有新一年的表和联合索引，线上 Crawler 和 Web 都要能选中这张表。** 建议在 12 月中下旬完成准备，给排查问题留出几天。按当前排期，元旦北京时间 09:00 就要建采集计划。

本文用 `{YEAR}` 表示要准备的四位年份，例如 `2027`。所有命令从仓库根目录执行。SQL 中的占位符要在执行前替换，仓库里的模板保留原样。

| 检查结果 | 今年要做的事 |
| --- | --- |
| 两个线上 Worker 都支持目标年份，D1 缺分区 | 按第 2 节建表和联合索引，验证后跳到第 4 节 |
| 仓库还不支持目标年份 | 先补代码和测试，再准备 D1，最后发布 Web 和 Crawler |
| 仓库已支持，线上仍有旧版本 | 核对 D1 后，只发布尚未支持该年份的应用 |
| 线上代码和 D1 均已就绪 | 跳过变更，按第 4 节验收 |

四榜按 UTC 归档日期选表，在同一张表里用 `period_type` 区分。继续使用原 D1、`galleries`、`gallery_preview_assets` 和 `toplist_crawl_runs`。无需复制去年的数据、预填每日计划，或新建 Worker、队列和定时任务。

## 1. 核对年份映射和测试

查看 [toplist-items.ts](../packages/db/src/schema/toplist-items.ts) 的 `SUPPORTED_TOPLIST_YEARS` 和 `toplistItemsTables`。在 Cloudflare 查看两个 Worker 的生效版本，对照发布记录找到对应的提交或构建产物，确认两端都包含目标年份。若均已支持，可直接检查生产 D1。

### 增加年份

以从 2027 年扩展到 2028 年为例，在原有列表和映射末尾各追加一项，保留所有历史年份。

```diff
-export const SUPPORTED_TOPLIST_YEARS = [2023, 2024, 2025, 2026, 2027] as const
+export const SUPPORTED_TOPLIST_YEARS = [2023, 2024, 2025, 2026, 2027, 2028] as const

   2027: createToplistItemsTable(2027),
+  2028: createToplistItemsTable(2028),
```

[Crawler 写入](../apps/crawler/src/toplist-storage.ts)和 [Web 查询](../apps/web/src/lib/toplist-data.ts)共用 `getToplistItemsTableByYear`。[日历和 API 的日期上限](../apps/web/src/lib/toplist-date.ts)每天按 UTC 昨天计算，无需手动改到新年份。

### 调整测试并验证

[DB 测试](../packages/db/test/toplist.test.mjs)的第一个用例有两处固定年份。若已改为动态计算，往后每年只需核对测试覆盖范围。若仍写死年份，按下面两步改一次。

1. 保留 2023–2026 年的旧表迁移用例。将只为 2027 年执行 `template.replaceAll` 的语句替换为以下循环。这里的 2026 是旧表样本的最后一年，往后无需递增。

```js
for (const year of SUPPORTED_TOPLIST_YEARS) {
  if (year > 2026) db.exec(template.replaceAll('{YEAR}', String(year)))
}
```

2. 保留逐年核对主键和索引的循环。将用例末尾断言 2028 年不受支持的 `assert.throws` 改为检查最大支持年份的下一年。

```js
const unsupportedYear = Math.max(...SUPPORTED_TOPLIST_YEARS) + 1
assert.throws(() => getToplistItemsTableByYear(unsupportedYear + '-01-01'), /Unsupported year/)
```

再用目标年份覆盖两端的跨年场景。保留已有用例，避免全仓替换年份。

- [Crawler 元旦测试](../apps/crawler/test/toplist-queue.test.mjs)在内存库创建新分区，模拟目标年 1 月 1 日 UTC 01:00 的定时任务，确认上一年的过期任务被忽略，首批 50 条只写进新表。
- [Web 日期测试](../apps/web/test/toplist-params.test.mjs)在元旦 UTC 零点验证上一年 12 月 31 日仍查旧表。再推进到 1 月 2 日 UTC 零点，确认请求元旦榜单的 API 状态码从 400 变为 200，并检查实际 SQL 使用新表。

修改共享包后先构建，再运行检查。测试使用模拟数据，避免通过开发服务器触发远程 D1 写入或真实采集。

```sh
pnpm nx show projects --json
pnpm nx build db
pnpm nx run-many -t test lint typecheck
```

## 2. 在生产 D1 准备年度分区

### 先查现状

对照 [Web](../apps/web/wrangler.jsonc) 和 [Crawler](../apps/crawler/cloudflare.config.ts) 的 `DB` 绑定，确认数据库 ID 一致。在 Cloudflare 控制台打开对应的生产 D1（当前名为 `ehentai-toplist-archive`），替换 `{YEAR}` 后执行以下只读查询。变更后再执行一次。

```sql
SELECT type, name, tbl_name, sql
FROM sqlite_schema
WHERE tbl_name = 'toplist_items_{YEAR}'
   OR name IN ('toplist_items_{YEAR}', 'list_date_period_rank_idx_{YEAR}');

PRAGMA table_info('toplist_items_{YEAR}');
PRAGMA index_info('list_date_period_rank_idx_{YEAR}');
```

| 对象 | 应有结构 |
| --- | --- |
| `toplist_items_{YEAR}` | 依次为 `gallery_id INTEGER NOT NULL`、`rank INTEGER NOT NULL`、`list_date TEXT NOT NULL`、`period_type TEXT NOT NULL`、`points INTEGER` |
| 非空约束 | `PRAGMA table_info` 返回的 `notnull` 值依次为 1、1、1、1、0。未知积分保留 `NULL`，零分保留 `0` |
| 复合主键 | 上述前四列的 `pk` 值依次为 1、2、3、4，`points` 为 0。主键索引自动生成 |
| `list_date_period_rank_idx_{YEAR}` | 目标表上的普通联合索引，列顺序为 `list_date, period_type, rank`。无需额外创建单列索引 `list_date_idx_{YEAR}` |

[SQLite 的普通复合主键允许空值](https://www.sqlite.org/lang_createtable.html#primkeyconst)，所以新分区要显式声明 `NOT NULL`。旧年份分区无需为此重建。

两者都缺就先建表再建索引。表结构正确但缺索引时只补索引。两者都正确就跳过写入。**同名对象结构不符或索引挂在别的表上时先停下核对。** `IF NOT EXISTS` 会跳过同名对象，无法修正已有结构。

### 创建新分区和索引

**提前创建下一年的空表和联合索引，无需等待维护窗口。** 先核对目标年份、线上排期和最近两次采集计划，确认没有任务正在或即将写入目标分区，包括重试和补投。当年的榜单、详情和预览图任务可以照常运行。[同一 D1 数据库会依次处理查询](https://developers.cloudflare.com/d1/platform/limits/#concurrency-and-throughput)，同时到达的请求可能短暂排队。

```sql
SELECT list_date, plan_id, status, sequence, failed_pages, failure,
       datetime(not_before / 1000, 'unixepoch') AS due_utc
FROM toplist_crawl_runs
ORDER BY list_date DESC
LIMIT 2;
```

如果目标表已存在但缺少索引，先用下列查询确认是否为空。空表尚未投入使用时可直接补索引。若已有记录或已开始采集，先核对数据来源和写入进度，再按[生产数据库维护窗口](toplist-operations.md#生产数据库维护窗口)安排变更。

```sql
SELECT list_date, period_type, rank
FROM toplist_items_{YEAR}
LIMIT 1;
```

以下命令只把[建表模板](../packages/db/sql/create-toplist-table.sql)打印到终端。把示例年份改成目标年份，核对输出的表名和索引名后，在生产 D1 控制台逐条执行需要的 `CREATE` 语句。

```sh
YEAR=2027
sed "s/{YEAR}/$YEAR/g" packages/db/sql/create-toplist-table.sql
```

重新运行结构查询，核对列类型、非空约束、主键和索引。对提前建好的空表执行上面的 `LIMIT 1` 查询，结果应为空。若查到记录，保留原数据并核对日期和来源。执行超时或只成功一条时，回读结构后只补缺失项。无需迁移旧分区或运行本地 SQLite 迁移脚本。

## 3. 按需发布

**以下命令会发布到生产。** 仅对缺少目标年份的应用执行，两个线上版本均已支持时跳过。

1. 运行 `pnpm nx deploy web`，确认已有归档的页面和 API 正常。
2. 运行 `pnpm nx deploy crawler`，核对生效版本、D1 绑定和定时任务。无需手动发送队列消息。

跨年前确认旧年份仍可访问，新分区结构正确，两个线上版本均支持目标年。提前请求元旦榜单会被日期校验拦截，不能用来验证分区是否存在。

## 4. 元旦采集和次日开放验收

下表为北京时间，按[当前排期](toplist-operations.md#归档日期与范围)举例。采集时间和目标以当天的[采集计划](../apps/crawler/src/toplist-plan.ts)及 D1 记录为准。

| 时间 | 核对结果 |
| --- | --- |
| 1 月 1 日 08:00 | 首页默认显示上一年 12 月 31 日。元旦仍不可选，请求元旦 API 返回 400 |
| 1 月 1 日 09:00 起 | `toplist_crawl_runs` 出现一条 `{YEAR}-01-01` 的计划。正常从 09:07 开始抓取，首批排名写入新表 |
| 1 月 1 日采集结束后 | 默认 15:42 发起末页，等实际处理完再核对四榜完整性 |
| 1 月 2 日 08:00 起 | 首页默认显示元旦，日历可往返两年。逐榜核对页面、API 和 D1，上一年 12 月 31 日仍可访问 |

用[验收 SQL](../packages/db/sql/check-toplist.sql)核对首日。下面的命令只打印 SQL。改好年份后，采集中先在 D1 控制台执行第一条，等采集结束再执行前五条。尚未轮到的页面也会出现在缺口查询里。

```sh
YEAR=2027
sed -e "s/{YEAR}/$YEAR/g" -e "s/{DATE}/$YEAR-01-01/g" packages/db/sql/check-toplist.sql
```

- **计划完成。** `status = 'complete'`、`failed_pages = 0`，`sequence` 等于 `plan_id` 前四项页数之和加一。默认每榜 20 页，共 80 页，结束时为 81。
- **排名完整。** 四榜分别核对 `rows_found`、`ranks`、`ids`、`points_found` 都等于各自的 `target`，名次从 1 到目标值，积分异常和缺口查询均无结果。默认每榜 1,000 条，共 4,000 条。缺少画廊资料单独跟进。
- **对外可读。** 开放后访问 `/zh?date={YEAR}-01-01&period_type=day` 和 `/api/v1/toplist?list_date={YEAR}-01-01&period_type=day&limit=1000`。将 `period_type` 依次设为 `day`、`month`、`year`、`all`，确认 API 返回 200，逐榜比对 `archived_count` 和 `items` 首尾记录的 `gallery_id`、`rank`、`points`。若 `next` 非空，跟随至末页再取最后一条。合法空榜也会返回 200，要以 D1 实际数据为准。

用下面的查询取每榜实际首尾记录，和 API 返回的首尾两条比对。

```sql
WITH bounds AS (
    SELECT period_type, min(rank) AS first_rank, max(rank) AS last_rank
    FROM toplist_items_{YEAR}
    WHERE list_date = '{YEAR}-01-01'
    GROUP BY period_type
)
SELECT t.period_type, t.rank, t.gallery_id, t.points
FROM toplist_items_{YEAR} t JOIN bounds b ON t.period_type = b.period_type
WHERE t.list_date = '{YEAR}-01-01' AND t.rank IN (b.first_rank, b.last_rank)
ORDER BY t.period_type, t.rank;
```

出现 `Unsupported year` 时检查报错的 Worker 是否已发布新映射。出现 `no such table` 时先查实际绑定和表名。采集中断或发现缺页时按[缺页与中断规则](toplist-operations.md#缺页与中断)处理，保留已有排名，不用次日榜单补写前一天。
