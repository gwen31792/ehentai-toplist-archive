# Web 只开放 UTC 昨天及以前的榜单

**2026-12-21 16:55 UTC 已上线。** 网站用于查阅原站已无法查看的历史榜单。首页默认展示 UTC 昨天的日榜，四个周期都只开放 UTC 昨天及以前的归档。**不展示采集进度。**

## 日期规则

以 `list_date` 为准。取当前 UTC 日历日期的前一天，作为首页默认日期和可选日期上限。最早日期仍为 `2023-11-15`，首尾均可选。日榜的「昨天」是原站榜单的周期名称，不再对归档日期多减一天。

| 北京时间 | UTC 今天 | 首页默认日期及可选上限 |
| --- | --- | --- |
| 2026-12-21 07:59:59 | 2026-12-20 | 2026-12-19 |
| 2026-12-21 08:00:00 | 2026-12-21 | 2026-12-20 |

开放时间只看 UTC 日期。即使今天已抓完，也要到下一个 UTC 零点才开放。昨天若缺页，按实际归档展示。若无数据，沿用空榜提示，不自动退到更早的日期。

## Web 入口

| 入口 | 行为 |
| --- | --- |
| [首页](../apps/web/src/app/[locale]/page.tsx)和[页面参数解析](../apps/web/src/lib/toplist-data.ts) | 不带参数时显示 UTC 昨天的日榜。手动传入今天、未来或其他无效日期时，日期回退到 UTC 昨天，保留有效的 `period_type`。有效历史日期不变。 |
| [日期选择器](../apps/web/src/components/date-picker.tsx) | 每次打开日历都按[共享日期范围](../apps/web/src/lib/toplist-date.ts)更新上限，月份、禁用日期和选中回调共用首尾日期。 |
| [切换榜单](../apps/web/src/components/toplist-query-controls.tsx) | 如果地址栏里的日期刚过 UTC 零点才开放，选中这一天时即使网址不变，也会重新获取对应榜单。 |
| [共享日期校验](../apps/web/src/lib/url-params.ts)和[公开 API](../apps/web/src/app/api/data/route.ts) | 直接请求今天或未来的 `list_date` 也不能获取数据。沿用无效日期处理，返回 HTTP 400，不查询 D1。合法历史空榜仍返回 HTTP 200 和 `[]`。 |

## 范围和验收

- 只调整 Web 的可见日期。保留日期和周期切换时的加载提示，不添加采集百分比、下一页抓取时间或进度轮询。
- 爬虫继续按[原计划](toplist-crawl-expansion.md)采集。按[运维验收说明](toplist-operations.md)在当天通过 D1 和日志验收采集，跨过 UTC 零点后再核对公开页面和 API。
- [参数测试](../apps/web/test/toplist-params.test.mjs)覆盖四个周期、页面参数回退、归档首日、同一 Worker 跨 UTC 零点和跨年。[扩容测试](../apps/web/test/toplist-expansion.test.mjs)验证即使四榜各有 1,000 条，当天也不能提前访问。
- [缓存测试](../apps/web/test/toplist-cache.test.mjs)验证昨天的非空榜单仍可缓存 6 小时，当天的内部查询不读写缓存。在仓库根目录运行 `pnpm nx test web`、`pnpm nx lint web` 和 `pnpm nx typecheck web`。
- 本地生产构建配合模拟 D1 验证了中英文页面和 API。无头 Chrome 在上海、洛杉矶和基里蒂马蒂岛三个时区核对了归档首日、跨日重开日历、选中日期和跨年月份上限。
- OpenNext Preview 和生产环境均用远程 D1 验证通过。发布时，12 月 20 日四榜各返回 1,000 条，12 月 21 日及次日的查询均返回 400。线上 Web Worker 版本为 `0060fae0-5449-4897-882d-02765920fc4a`。
