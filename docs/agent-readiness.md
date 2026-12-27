# 面向 LLM 的榜单访问

**本计划到第三阶段结束。** 前三阶段已上线，第四阶段的历史分析和第五阶段的 MCP 评估已取消。助手可以通过[原生 Markdown 榜单](#第三阶段-提供原生-markdown-榜单)直接读榜和翻页。精确查询名次、组合筛选和读取完整资料继续使用 [JSON API](#榜单-api-范围设计)。

验收时只给联网助手[本站首页](https://ehentai-toplist-archive.com/)，请它查出 2026 年 12 月 24 日归档的日榜第 21–30 名，列出名次、标题和积分，并附上可复查的本站榜单链接。[Cloudflare Agent Readiness](https://blog.cloudflare.com/agent-readiness/) 的检查项仅作参考。

**所有阶段都保持中英文网页原样。** 通过独立文件、HTTP 响应头和数据接口提供机器可读内容。保留浏览器标签标题、页面文案、布局、控件和交互，不在页面中插入可见或隐藏的助手专用内容。

## 已上线的能力

| 阶段 | 已上线的能力 |
| --- | --- |
| 第一阶段 · 开放与发现（Web v78） | 从首页的 `Link` 响应头找到 [`llms.txt`](../apps/web/public/llms.txt)。[站点地图](../apps/web/src/app/sitemap.ts)收录中英文关于页和全部非空历史榜单，缺页仍收录。榜单页提供带归档日和周期的规范地址、双语链接和同榜 JSON。 |
| 第二阶段 · 公开查询（Web v81、v82） | [API 目录](../apps/web/src/app/.well-known/api-catalog/route.ts)和 [OpenAPI](toplist.openapi.yaml)描述榜单查询和筛选选项。无需登录或执行页面脚本，即可查名次、筛选、翻页和读取画廊资料。 |
| 第三阶段 · 原生 Markdown（Web v84、v85） | [日榜入口](https://ehentai-toplist-archive.com/index.md)自动选择语言，也可直达[中文日榜](https://ehentai-toplist-archive.com/zh/index.md)或[英文日榜](https://ehentai-toplist-archive.com/en/index.md)。普通榜单网址支持 `Accept: text/markdown`。参数未生效时，正文提示实际榜单并在条件合法时提供 JSON 查询链接。 |

**本站对所有 LLM、AI 助手及爬虫开放。** 公开内容允许任意用途，包括批量下载、索引、检索、生成回答、商业使用、训练和微调。无需注册、密钥、付费、许可、指定 User-Agent、署名或回链，不设 LLM 专属配额或频率限制。外链目标遵循各自的规则，本站爬虫仍按[采集与重试规则](toplist-operations.md#缺页与中断)访问原站。

[抓取规则](../apps/web/src/app/robots.ts)与榜单 HTML、JSON 共用 `Content-Signal: search=yes, ai-input=yes, ai-train=yes`。2026-12-26 至 27 日发布时已核对公开响应、无脚本查询、双语引用和网页截图。PerplexityBot 访问抓取规则、英文首页和站点地图均返回 200。训练爬虫的访问情况和 Cloudflare 后台策略未独立验证。

## 榜单规则

- **归档日**取 UTC 采集日，范围从 `2023-11-15` 到 UTC 昨天，含首尾。原站「昨日」榜按采集日查询，无需再减一天。`day`、`month`、`year`、`all` 分别对应昨日、过去一个月、过去一年和全部时间。月榜和年榜按原站滚动周期计算。
- **名次与积分**按归档日和周期保存。保留原始 `rank`，允许缺号、缺页和空榜。第 21 条记录未必是第 21 名。`0` 是真实零分，`null` 表示未知。
- **画廊资料**使用查询时可用的标题、标签等，可能在归档后更新。缺少详情仍保留名次，空标题用画廊 ID 代替，无效链接不显示。

详见[历史榜单访问规则](toplist-operations.md#历史榜单访问规则)、[排名和积分](toplist-operations.md#排名和积分)和[画廊详情回填](gallery-detail-backfill.md#首次上榜与资料补写)。

## 榜单 API 范围设计

| 操作 | 用途 | 日期与周期 |
| --- | --- | --- |
| [`GET /api/v1/toplist`](../apps/web/src/app/api/v1/toplist/route.ts) | 按原始名次限定闭区间，再筛选，最后按名次升序分页。默认返回名次、画廊 ID、标题、积分和原站链接，`view=full` 返回 18 个字段 | `list_date`、`period_type` 均必填 |
| [`GET /api/v1/toplist/options`](../apps/web/src/app/api/v1/toplist/options/route.ts) | 从未筛选的整榜提取类型和标签，提供归档范围与周期。`tag_search` 只搜索标签，也只有标签分页 | 省略时分别取 UTC 昨天和 `day` |

**名次区间限定原榜范围，`limit` 限定每页条数。** 第一条请求只在原榜第 1–10 名中找 Manga，第二条在整榜中找排名最高的十条 Manga。

```http
GET /api/v1/toplist?list_date=2026-12-24&period_type=day&gallery_type=Manga&rank_from=1&rank_to=10
GET /api/v1/toplist?list_date=2026-12-24&period_type=day&gallery_type=Manga&limit=10
```

- **筛选**　`rank_from` 和 `rank_to` 同时提供或同时省略，查单个名次时两端相等。类型命中任一即可，标签默认 `or`。`tag_mode=and` 要求画廊包含全部已选标签，允许有其他标签。类型与标签两组条件须同时满足。省略 `tag` 才表示不限制标签，显式传入全部候选仍按 `tag_mode` 筛选。
- **候选**　选项和主查询使用相同的 `locale`（默认 `en`），按 `gallery_types` 和 `tags[].value` 的完整值精确匹配，区分大小写。`zh` 缺译或无法对齐时回退原文。
- **编码**　`gallery_type` 和 `tag` 各传一次，逐项编码再用裸逗号连接。例如 `locale=zh&tag=p%3AWake%20Up%2C%20Girls%21,l%3A%E4%B8%AD%E6%96%87` 表示 `p:Wake Up, Girls!` 和 `l:中文` 两个标签。保留 [Worker 入口](../apps/web/custom-worker.ts)传递的原始查询串，先按裸逗号拆分再解码，避免把标签内的 `%2C` 误作分隔符。
- **翻页**　默认 `page=1`、`limit=20`，跟随 `next` 返回的绝对地址，直到 `next` 为 `null`。主查询的 `archived_count`、`range_count`、`matched_count` 分别统计整榜、名次区间、筛选后且分页前的条数。`sources.zh` 和 `sources.en` 指向同榜网页，只带 `date` 和 `period_type`。
- **空结果与错误**　合法空榜、无匹配和越界页都返回 200，`items` 或 `tags` 为空，`next` 为 `null`。非法参数返回 400，不查 D1。查询异常返回 500。旧查询参数 `gallery_id`、`after_rank` 返回 400，旧地址 `/api/data` 返回 404。

字段、编码示例与错误响应统一维护在 [OpenAPI YAML](toplist.openapi.yaml)。Web 开发、测试和构建时生成 `/openapi.json`，生成文件不提交。修改接口时同步检查 [`llms.txt`](../apps/web/public/llms.txt)、API 目录、[发现链接](../apps/web/src/lib/toplist-links.ts)和[规范测试](../apps/web/test/toplist-openapi.test.mjs)。

## 第三阶段 提供原生 Markdown 榜单

[`llms.txt`](../apps/web/public/llms.txt) 开头列出最新日榜入口和固定日期的查询示例。榜单页的 `Link` 响应头以 `rel="alternate"; type="text/markdown"` 指向同语言、同日期、同周期的第一页。OpenAPI 和 API 目录继续只描述两项 JSON 操作。

### 读取榜单

从根目录请求 `/index.md` 时，[语言代理](../apps/web/src/proxy.ts)与首页一样依次按 `NEXT_LOCALE` Cookie、`Accept-Language` 和默认英语选择语言。307 跳转至 `/zh/index.md` 或 `/en/index.md`，保留原始查询串。跳转响应不缓存。

以下两种请求返回相同的中文日榜第二页。将 `zh` 换成 `en` 即可读取英文版。第一种适合不能设置请求头的工具。

```http
GET /zh/index.md?date=2026-12-24&period_type=day&page=2

GET /zh?date=2026-12-24&period_type=day&page=2
Accept: text/markdown
```

- [Markdown 路由](../apps/web/src/app/%5Blocale%5D/index.md/route.ts)只支持 `zh` 和 `en`。`date`、`period_type` 按[网页规则](../apps/web/src/lib/url-params.ts)分别回退到 UTC 昨天和 `day`。仅对缺失或无效的字段使用默认值。空榜返回 200，保留日期和周期，不提供翻页链接。查询失败返回 500。
- [正文生成](../apps/web/src/lib/toplist-markdown.ts)复用 [`queryToplistItems`](../apps/web/src/lib/toplist-data.ts) 及 [`compactItem`](../apps/web/src/lib/toplist-item.ts)，直接读取结构化数据。按实际记录每页 20 条，不受表格偏好和筛选影响。`page` 从 1 开始，缺失、无效或越界时返回第一页。
- 标题中的换行折成空格，转义表格、链接和 HTML 语法。只有原站地址通过校验才给标题加链接。页尾提供同语言的整榜网页、同页精简 JSON、查询说明和可用的上一页、下一页直链。链接固定实际日期和周期，跨 UTC 零点也能继续读同一榜。

[模拟榜单](../apps/web/test/toplist-fixture.mjs)的第一条记录排第 21 名。以下正文节选保留了第 22 名的缺口、零分和未知积分。

```md
# 2026-12-24 日榜（UTC 归档）

共 4 条 · 第 1/1 页 · 本页第 1–4 条

| 原始名次 | 画廊 ID | 标题 | 积分 |
| ---: | ---: | --- | ---: |
| 21 | 101 | [Example A](https://e-hentai.org/g/101/abcd/) | 0 |
| 23 | 103 | [Example B](https://e-hentai.org/g/103/bb/) | 未知 |
| 28 | 108 | [Example C](https://e-hentai.org/g/108/cc/) | 7 |
| 35 | 115 | ID 115 | 未知 |
```

### 参数未生效时的提示

Markdown 只读取 `date`、`period_type` 和 `page`。正常省略参数时不提示。显式传入无效、越界、重复或不支持的参数时，标题下方会说明哪些参数未完全生效，并标明实际返回的归档日、周期和页码。重复字段沿用第一个值。遇到提示时，应先核对榜单再引用。

例如，请求 `/zh/index.md?list_date=2026-12-24&period_type=day&rank_from=21&rank_to=30` 时，Markdown 仍显示 UTC 昨天的日榜第一页。此时正文有两种不同的 JSON 链接。

- **按请求条件查询 JSON** 指向[指定日期第 21–30 名](https://ehentai-toplist-archive.com/api/v1/toplist?list_date=2026-12-24&period_type=day&rank_from=21&rank_to=30)。这条链接只在参数能通过[接口校验](../apps/web/src/lib/toplist-query.ts)时提供，`tag_search` 使用选项接口。若日期有歧义、名次区间不完整或参数组合非法，则不生成建议链接。
- **页尾 JSON** 和 `Link` 中的 JSON 始终对应实际展示的榜单页。生成建议链接不会额外查询 D1。

### 同一网址选择格式

[Web Worker 入口](../apps/web/custom-worker.ts)只对 `/zh` 和 `/en` 的 GET、HEAD 请求进行[内容协商](../apps/web/src/lib/toplist-negotiation.ts)。在 [Next.js Proxy 隐去请求头](https://nextjs.org/docs/app/api-reference/file-conventions/proxy#rsc-requests-and-rewrites)前排除服务端组件导航和预取。选中 Markdown 时内部改写到 `index.md` 并保留查询串。

按 [HTTP 规则](https://www.rfc-editor.org/rfc/rfc9110.html#section-12.5.1)分别取最具体的匹配项来确定权重。两种响应都在原有 [`Vary`](https://www.rfc-editor.org/rfc/rfc9110.html#section-12.5.5) 中追加 `Accept`。Markdown 返回 `text/markdown; charset=utf-8` 和 `Cache-Control: no-store`，只共享非空历史榜单的 6 小时数据缓存。

| 请求 | 结果 |
| --- | --- |
| `Accept: text/markdown` 或 `text/html;q=0.5, text/markdown` | Markdown |
| 明确列出 Markdown，与 HTML 权重相等且大于零，例如 `Accept: text/markdown, text/html, */*` | Markdown |
| 省略 `Accept`、仅 `*/*` 或 `text/*`、HTML 权重更高 | HTML |
| `Accept: text/markdown;q=0, */*` | HTML |
| `Accept: text/html;q=0, text/markdown;q=0` | 两种格式都被排除，返回 406 |
| `HEAD` | 与 GET 选择相同格式，无正文 |

### Web v84 发布验收

- 85 项 Web 测试、OpenAPI 校验、lint、类型检查和生产构建通过。[缓存测试](../apps/web/test/toplist-cache.test.mjs)确认网页、JSON 和 Markdown 共享一次整榜查询，命中缓存后不读 D1。[Markdown 测试](../apps/web/test/toplist-markdown.test.mjs)覆盖缺号、空榜、标题转义、跨日翻页和内容协商。
- OpenNext 使用本地 D1 和远程 D1（仅读取）分别通过 277 和 305 次 HTTP 检查。2026-12-24 日榜中英文各 50 页、每种语言 1,000 条记录与 JSON 逐条一致。使用同一份本地数据时，改动前后的中英文桌面及移动端四组截图逐字节一致。
- 北京时间 2026-12-28 00:56，Web v84 接收 100% 生产流量。线上构建 ID 与发布产物一致，D1 和静态资源绑定不变。公开域名通过 94 次 HTTP 检查，覆盖全部 16 个发现链接、直链和内容协商、三个使用信号及文首验收题。Chromium 复验翻页、前进后退、语言与周期切换和空榜。测试拦截图片及第三方请求。

线上 2026-12-24 中文日榜第二页解压后的正文大小分别为 HTML 1,162,318 字节、精简 JSON 4,449 字节和 Markdown 3,621 字节。HTML 包含整榜数据，两种数据格式均返回本页 20 条。

本地开发可用 `pnpm nx dev web` 测试直链。验证 Worker 的格式选择需用 `pnpm nx preview web`。[默认配置](../apps/web/wrangler.jsonc)绑定远程 D1，只做读取。写入模拟数据时使用独立配置和隔离的本地 D1。

### Web v85 发布验收

- 89 项 Web 测试、OpenAPI 校验、lint、类型检查和 OpenNext 生产构建通过。
- 使用隔离的本地 D1 完成 362 次 HTTP 检查，覆盖 17 个发现链接、根入口的语言跳转、GET 和 HEAD、同权协商、参数回退和纠错链接。中英文各 50 页、每种语言 1,000 条记录与同页 JSON 逐项一致。
- 在相同本地数据下，Chromium 中英文桌面和移动端四组截图与改动前逐字节一致。翻页、前进后退和切换语言均正常。测试拦截图片及第三方请求。
- 北京时间 2026-12-28 01:24，Web v85 接收 100% 生产流量。线上构建 ID 与发布产物一致，D1、静态资源绑定和运行配置保持不变。
- 公开域名通过 144 次 HTTP 检查，覆盖全部 17 个发现链接、语言跳转、同权协商、带逗号的标签、纠错链接及文首验收题。中英文榜单第 1、2、50 页与同页 JSON 一致。
- Chromium 线上复验翻页、前进后退、语言与周期切换及空榜，拦截图片及第三方请求。与 v84 线上截图相比，中文两组完全一致，英文桌面和移动端分别有 156 和 66 个像素不同，单通道最大差值为 1。
