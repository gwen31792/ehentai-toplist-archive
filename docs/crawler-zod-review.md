# 项目中的 Zod 校验问题与修复建议

2026-12-16 在 `844e6d1` 上完成审查。项目使用 Zod 4.6.7、drizzle-zod 0.8.3 和 Drizzle ORM 0.45.4。本文只列出尚待处理的问题。

## 一、项目目前如何使用 Zod

Web 和 Crawler 从 [DB 主入口](../packages/db/src/index.ts)导入数据库表、类型和[榜单周期](../packages/db/src/period-type.ts)。[Crawler](../apps/crawler/src/schemas.ts#L1) 通过独立入口 [`@ehentai-toplist-archive/db/zod`](../packages/db/src/zod/index.ts) 导入日期、周期和画廊插入规则，并在此基础上定义抓取所需的业务规则。

项目中 6 处 `safeParse` 都在 Crawler，榜单抓取和标签翻译各 2 处，详情更新和预览图尺寸同步各 1 处。Web 则用普通函数校验参数。

## 二、哪些做法值得保留

保留 Crawler 对外部 HTML 解析结果和第三方 JSON 的校验，成功后使用 `result.data`，并通过 `z.infer` 推导类型。榜单和详情继续共用发布时间规则。Web 的日期和周期参数简单，普通函数足以处理。

第三节的参数校验用内存 SQLite 验证。审查时未访问生产 D1、KV 或真实抓取站点，线上发生频率未知。

## 三、Web 不使用 Zod 是否合理？

**建议继续使用普通函数，让页面和 API 共用参数校验规则，各自决定如何处理无效输入。** 这项修改的优先级为中。

[页面](../apps/web/src/app/[locale]/page.tsx#L56)读取 `date` 和 `period_type`，通过 [`resolveToplistParams`](../apps/web/src/lib/toplist-data.ts#L28) 分别回退到 UTC 当天和日榜。[API](../apps/web/src/app/api/data/route.ts#L7)读取 `list_date` 和 `period_type`，检查缺参和非法周期后，直接把日期传给查询函数。[分表函数](../packages/db/src/schema/toplist-items.ts#L43)只取前四位判断年份，因此某些无效日期也会发起查询。

### 本地复现

在空的内存数据库上调用页面参数解析函数和 API，下表中未列出的另一个参数均有效。

| 输入 | 页面当前行为 | API 当前结果 | API 建议结果 |
| --- | --- | --- | --- |
| `2023-11-15` 或 `2024-02-29` | 保留日期 | `200 []` | 保留 `200 []`，表示有效查询没有数据 |
| `2024-02-30` 或 `2024` | 回退到 UTC 当天 | `200 []` | 返回 400，不查库 |
| `2023-11-14`，早于榜单起始日 | 回退到 UTC 当天 | `200 []` | 返回 400，不查库 |
| UTC 当天 | 保留日期 | `200 []` | 保留 `200 []` |
| UTC 次日 | 回退到 UTC 当天 | `200 []` | 返回 400，不查库 |
| `period_type=week` | 回退到日榜 | 400 | 保留 400 |
| 缺少日期或周期 | 只回退缺失的参数 | 400 | 保留 400 |

### 修复与验收

1. 在 [url-params.ts](../apps/web/src/lib/url-params.ts#L27) 中复用 `parseDate` 和 `validateDateRange`，统一检查 `YYYY-MM-DD` 格式、日期是否存在，以及是否在 2023-11-15 至 UTC 当天之间。将周期判断提取为共用的 `isPeriodType`，让调用方保留判断失败的信息。
2. 页面只回退无效字段，保留其余有效选择。API 在查询前拒绝无效参数。用上表用例验证返回值和 SQL 查询次数。
3. 同步修正 [AGENTS.md](../AGENTS.md#L85) 和 [url-params.ts 的说明](../apps/web/src/lib/url-params.ts#L4)。选择普通函数的理由是现有规则简单。[Zod 的 `safeParse`](https://zod.dev/basics) 可以返回失败结果，[`.catch()`](https://zod.dev/api#catch) 也能提供回退值。文档应明确区分页面回退和 API 返回 400 这两种行为。

## 四、后续验证

测试时使用本地数据，模拟网络响应、KV 和 D1，避免触发真实抓取或远程写入。除类型检查外，还要验证 API 对无效参数的响应。
