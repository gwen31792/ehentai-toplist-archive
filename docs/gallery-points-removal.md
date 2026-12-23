# 旧积分列 `galleries.points` 的保留与清理

**2026-12-22 · 兼容版已发布，生产 D1 暂时保留旧列。** Web 和 Crawler 已经可以在没有 `galleries.points` 的数据库上运行。上一版 Crawler 仍依赖旧列，只要还需要回滚到该版本，就不能删列。

## 哪个积分可以用

同一画廊在不同归档日、不同榜单可以有不同积分。`galleries` 每个画廊只有一行，旧积分没有记录所属日期和周期，无法可靠地还原历史排名的分数。

- 只考虑清理 `galleries.points`。保留所有年度分区的 `toplist_items_YYYY.points`，以及网页和 API 返回的 `points`。
- [爬虫](../apps/crawler/src/toplist-storage.ts#L125)按归档日和周期保存排名及当期积分。[网页与 API 的共享查询](../apps/web/src/lib/toplist-data.ts#L98)只读取榜单积分。历史未知值保留 `NULL`，真实零分保留 `0`，禁止用旧积分回填或兜底。

## 为什么暂时保留

旧版爬虫在解析画廊时已经排除了积分，但当时的 Drizzle 表定义仍声明了 `points`。[画廊写入函数](../apps/crawler/src/crawl-toplist.ts#L248)调用 `.insert(galleriesTable)` 时，生成的 INSERT 会列出 `points` 并填入 `NULL`。数据库在判断主键冲突前就要解析列名，因此删列后，新画廊和已有画廊都会写入失败。

2026-12-21 按生产表结构做过两项离线验证。Miniflare 模拟 D1 能删除该列并保留样本行和原索引。在内存 SQLite 中删列后调用旧版 `storeToplistGalleries`，新画廊插入和已有画廊再次上榜均报 `table galleries has no column named points`。这次演练没有测量生产迁移耗时。

**空间收益有限。** 当日生产只读快照中，画廊共 100,998 行，旧积分非空 99,575 行。扩容后新增的 1,422 行旧积分均为空。按 [SQLite 记录格式](https://www.sqlite.org/fileformat2.html#record_format)估算，整数值占 274,123 字节，加上每行约 1 字节的类型标记，共约 0.36 MiB，占当时 172.51 MiB 数据库的 0.21%。这是字段占用估算，实际文件未必等量缩小。

清理的主要价值是避免误用旧积分。删列本身不会减少榜单任务提交的 UPSERT 次数。即使保留旧列，[现有写入逻辑](../apps/crawler/src/crawl-toplist.ts#L254)也会在资料没有变化时跳过更新。

## 以后按什么顺序处理

1. **已消除代码依赖。** 新版的[画廊表定义](../packages/db/src/schema/galleries.ts)和[派生类型](../packages/db/src/types.ts)已经移除旧积分。[爬虫校验](../apps/crawler/src/schemas.ts)和[网页查询](../apps/web/src/lib/toplist-data.ts)不再需要排除这个字段。
2. **已验证两种表结构。** 在根目录运行 `pnpm nx build db` 和 `pnpm nx run-many -t test lint typecheck` 可复查。[爬虫测试](../apps/crawler/test/gallery-api.test.mjs)覆盖首次插入、资料补写、详情保护和排名提交，断言实际画廊 INSERT 不含 `points`，已有旧积分不变。[网页与 API 测试](../apps/web/test/toplist-expansion.test.mjs)覆盖同一画廊跨榜不同分、历史空分和真实零分。
3. **兼容版已发布，保留旧列。** 2026-12-22 UTC 发布 Web v72 和 Crawler v99。Web v71、v72 均已用无旧列的本地 D1 验证。Crawler v99 的线上产物与本地构建一致，在两种表结构下均通过了四榜共 80 页的模拟采集。Crawler v98 仍依赖旧列，删列后不能回滚到 v98。删列前须重新核对所有在用和保留回滚的版本，以及仓库外的查询脚本。
4. **另行安排生产变更。** 获得删列授权后，复核实际表结构、索引、视图、触发器及其他依赖。按当时数据量在副本演练，记录行数、索引和排名样本，保存 D1 Time Travel 书签。若需保留旧值，先单独备份 `gallery_id` 与旧积分的对应关系。[SQLite 删列会重写表内容](https://www.sqlite.org/lang_altertable.html#alter_table_drop_column)，尽量安排在[生产数据库维护窗口](toplist-operations.md#生产数据库维护窗口)，并确认没有采集、详情或预览图任务正在写入。确认上述条件后，才执行 `ALTER TABLE galleries DROP COLUMN points;`。
5. **回读验收。** 确认仅移除目标列，画廊行数、主键、原索引和年度排名样本保持一致。核对下一轮自然采集的画廊写入、排名、积分、队列及日志。同步更新[详情回填说明](gallery-detail-backfill.md)和相关测试文档。

**异常处理。** 若结果不明，先回读结构再判断，避免重复执行。删列后优先回退到已验证兼容的应用版本。重新添加空列无法恢复旧值。整库恢复还会影响书签之后的正常写入，须另行评估和授权。
