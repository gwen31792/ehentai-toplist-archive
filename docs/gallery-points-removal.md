# 旧积分列 `galleries.points` 的保留与清理

**2026-12-21 · 暂时保留，清理优先级低。** 榜单已停止使用画廊表的旧积分，但现有爬虫生成的 SQL 仍引用该列。直接在生产删列会导致画廊写入失败，影响榜单入库。

## 哪个积分可以用

同一画廊在不同归档日、不同榜单可以有不同积分。`galleries` 每个画廊只有一行，旧积分没有记录所属日期和周期，无法可靠地还原历史排名的分数。

- 只考虑清理 `galleries.points`。保留所有年度分区的 `toplist_items_YYYY.points`，以及网页和 API 返回的 `points`。
- [爬虫](../apps/crawler/src/toplist-storage.ts#L125)按归档日和周期保存排名及当期积分。[网页与 API 的共享查询](../apps/web/src/lib/toplist-data.ts#L87)明确排除画廊旧积分。历史未知值保留 `NULL`，真实零分保留 `0`，禁止用旧积分回填或兜底。

## 为什么暂时保留

**先删列会中断写入。** [画廊解析](../apps/crawler/src/schemas.ts#L43)已排除积分，但[共享 Drizzle 表定义](../packages/db/src/schema/galleries.ts#L14)仍声明 `points`。[写入函数](../apps/crawler/src/crawl-toplist.ts#L248)调用 `.insert(galleriesTable)` 时，Drizzle 仍把 `points` 列在 INSERT 的字段清单中，值为 `NULL`。数据库在判断主键冲突前就要解析列名，因此已有画廊也会受影响。

2026-12-21 按生产表结构做过两项离线验证。Miniflare 模拟 D1 能删除该列并保留样本行和原索引。在内存 SQLite 中删列后调用当前 `storeToplistGalleries`，新画廊插入和已有画廊再次上榜均报 `table galleries has no column named points`。这次演练没有测量生产迁移耗时。

**空间收益有限。** 当日生产只读快照中，画廊共 100,998 行，旧积分非空 99,575 行。扩容后新增的 1,422 行旧积分均为空。按 [SQLite 记录格式](https://www.sqlite.org/fileformat2.html#record_format)估算，整数值占 274,123 字节，加上每行约 1 字节的类型标记，共约 0.36 MiB，占当时 172.51 MiB 数据库的 0.21%。这是字段占用估算，实际文件未必等量缩小。

清理的主要价值是避免误用旧积分。删列本身不会减少榜单任务提交的 UPSERT 次数。即使保留旧列，[现有写入逻辑](../apps/crawler/src/crawl-toplist.ts#L254)也会在资料没有变化时跳过更新。

## 以后按什么顺序处理

1. **先消除代码依赖。** 从共享表定义移除画廊的 `points`，同步清理[派生类型](../packages/db/src/types.ts#L13)、[Zod 派生规则](../packages/db/src/zod/gallery.ts#L8)的调用方及 Web 解构中对旧字段的引用。保留排名表的积分校验和响应类型。检查测试建表、种子数据、断言及仓库外的查询脚本。
2. **验证新代码兼容两种表结构。** 在根目录运行 `pnpm nx build db` 和 `pnpm nx run-many -t test lint typecheck`。分别用有旧列、无旧列的本地库验证新画廊插入、已有画廊补写、详情保护和排名提交。检查实际生成的画廊 INSERT 已不含 `points`。用同一画廊跨榜不同分、旧档空分和真实零分核对网页及 API。
3. **先发布兼容版本，数据库继续保留旧列。** 确认 Web 和 Crawler 的活动版本及仍需保留的回滚版本都能在无旧列的库上运行。只要仍需要回退到依赖旧列的版本，就停在此步。
4. **另行安排生产变更。** 获得删列授权后，复核实际表结构、索引、视图、触发器及其他依赖。按当时数据量在副本演练，记录行数、索引和排名样本，保存 D1 Time Travel 书签。若需保留旧值，先单独备份 `gallery_id` 与旧积分的对应关系。[SQLite 删列会重写表内容](https://www.sqlite.org/lang_altertable.html#alter_table_drop_column)，应避开采集与详情写入窗口。确认上述条件后，才执行 `ALTER TABLE galleries DROP COLUMN points;`。
5. **回读验收。** 确认仅移除目标列，画廊行数、主键、原索引和年度排名样本保持一致。核对下一轮自然采集的画廊写入、排名、积分、队列及日志。同步更新[详情回填说明](gallery-detail-backfill.md)和相关测试文档。

**异常处理。** 若结果不明，先回读结构再判断，避免重复执行。删列后优先回退到已验证兼容的应用版本。重新添加空列无法恢复旧值。整库恢复还会影响书签之后的正常写入，须另行评估和授权。
