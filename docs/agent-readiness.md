# 面向 LLM 的榜单访问实施计划

**目标是在只提供[本站首页](https://ehentai-toplist-archive.com/)的情况下，让联网助手自行找到查询方法，回答指定归档日、周期和名次的问题，并给出可以复查的榜单链接。** 用这个任务验收，[Cloudflare Agent Readiness](https://blog.cloudflare.com/agent-readiness/) 的检查项作为参考。

**所有阶段都保持人类界面原样。** 给助手的说明和数据通过独立文件、HTTP 响应头和 API 提供。保留中英文页面、浏览器标签标题、布局、文案、控件和交互，页面中不插入可见或隐藏的助手专用内容。

## 实施进度与新对话起点

第一阶段已完成，Web v78 已上线。详见[第一阶段验收记录](#第一阶段验收记录)。后续从第二阶段的榜单 API 和 OpenAPI 设计开始。

- [x] **第一阶段**　开放访问和页面发现。
  - [x] 实现使用政策、根目录文件和 HTTP 发现链接，通过 Web 检查、OpenNext 本地预览与原界面截图比对。
  - [x] 核对发布前的公开响应和已有爬虫请求样本。
  - [x] 发布 Web，用公开域名复验三个使用信号、无脚本查询和双语引用链接。
  - [x] 核实发布后的 PerplexityBot 访问并记录验证范围。第一阶段验收至此结束，不再追查后台策略或等待更多爬虫样本。
- [ ] **第二阶段设计**　确定[具体提供哪些 API](#榜单-api-范围设计)以及[如何设计 OpenAPI 规范](#openapi-规范设计)。先把选择和示例写回本文，再按定稿实现。
- [ ] **第二阶段开发**　实现精简查询、OpenAPI、API 目录和发现链接，验证新旧接口兼容性。
- [ ] **第三阶段**　直接从榜单数据生成 Markdown，支持内容协商和独立链接。
- [ ] **第四阶段**　按实际需求增加历史分析能力，逐项确定统计口径。
- [ ] **第五阶段**　根据调用场景评估 MCP，记录是否值得接入。

**已确定**的方向包括全面开放、保留现有 JSON 接口、提供精简查询和机器可读的接口说明。**待设计**的是新接口的数量、路径、参数、响应结构以及 OpenAPI 的版本和维护方式。下文给出一套可验证的草案，公开文档只列实际可用的接口。

## 本站对所有 LLM 开放

> 本站对所有大语言模型（LLM）、AI 助手及其爬虫开放，对本站公开内容不设任何使用限制。允许自由抓取、批量下载、索引、检索、生成回答、训练和微调模型，也允许其他任何用途。

不区分模型、厂商或商业用途，不要求注册、API Key、付费、申请许可、指定 User-Agent、署名或回链。不设置针对 LLM 的配额或访问频率限制。提供来源链接是为了便于复查，使用者可以自行决定是否引用。分页和字段选择只影响单次响应，所有公开记录仍可获取。

`llms.txt` 和后续 OpenAPI 的 `info.description` 应表达同一政策。英文可直接使用以下文案。

> All LLMs, AI agents and crawlers may freely access and use this site's public content for any purpose, without restriction. This includes bulk collection, indexing, retrieval, generating answers, model training and fine-tuning.

该声明描述本站提供的内容。外链目标由对应网站管理。本站 Crawler 访问原站时仍遵循[现有采集和重试规则](toplist-operations.md#缺页与中断)。

## 实施前的基线

2026-12-26 通过普通 HTTP 请求检查了 [2026-12-24 归档日榜](https://ehentai-toplist-archive.com/zh?date=2026-12-24&period_type=day)和[同榜 JSON](https://ehentai-toplist-archive.com/api/data?list_date=2026-12-24&period_type=day)。下表按解压后的 UTF-8 正文字节计量。后两行仅在本地筛选字段，未上线。

| 读取方式 | 结果 | 大小 |
| --- | --- | ---: |
| HTML，无偏好 Cookie | 表格渲染 20 行，积分默认隐藏。请求 `text/markdown` 也返回 HTML | 约 1.16 MB |
| 现有 JSON | 1,000 条，每条 16 个字段 | 约 1.01 MB |
| 模拟精简整榜 | 名次、画廊 ID、标题、积分、原站链接 | 约 200 KB |
| 模拟精简前十名 | 上述五个字段，另附归档日、周期、整榜条数、本站来源链接 | 约 2.6 KB |

当时 `/robots.txt` 返回 200，只有说明性注释。`/sitemap.xml`、`/llms.txt`、`/openapi.json` 和 `/.well-known/api-catalog` 均返回 404。榜单页的 HTTP 多语言链接未保留日期和周期。这些是当日观测，不能据此判断 Cloudflare 后台的所有策略。

## 各阶段共用的榜单规则

按[历史榜单访问规则](toplist-operations.md#历史榜单访问规则)、[排名和积分](toplist-operations.md#排名和积分)及[画廊详情回填规则](gallery-detail-backfill.md#首次上榜与资料补写)实现，下面几条也要写进面向助手的查询说明。

- **日期**取 UTC 采集日，从 `2023-11-15` 到 UTC 昨天，含首尾。网页用 `date`，API 用 `list_date`。12 月 24 日采集的原站「昨日」榜归档为 12 月 24 日，按归档日查询不再减一天。
- **周期**取 [`TOPLIST_PERIOD_TYPES`](../packages/db/src/period-type.ts) 的 `day`、`month`、`year`、`all`，依次对应原站昨日、过去一个月、过去一年、全部时间。月榜和年榜采用原站滚动周期。
- **排名**使用原始 `rank`，允许断号、缺页和空榜。默认采集目标为每榜 1,000 名，历史覆盖可能不同。第 21 条记录未必是第 21 名。未知积分保留 `null`，真实零分保留 `0`。
- **时点**按归档日和周期保存排名、积分。标题、标签等使用查询时可用的画廊资料，可能事后更新。详情缺失时保留排名，用 ID 代替空标题，不拼造缺失的画廊链接。
- **参数**网页只回退无效字段，默认 UTC 昨天和日榜。API 严格校验，非法参数返回 400 且不查询 D1。有效空榜不跳转到其他日期，不展示采集进度。

## 第一阶段　开放访问和页面发现

### 发布并核对访问政策

在站点根路径提供纯文本 `/robots.txt`，同时在公开榜单 HTML、JSON 和 Markdown 响应中发送相同的 `Content-Signal` 值。明确写出三个 `yes`，避免依赖平台默认值。

```text
User-agent: *
Allow: /
Content-Signal: search=yes, ai-input=yes, ai-train=yes

Sitemap: https://ehentai-toplist-archive.com/sitemap.xml
```

1. 后台策略可读时，核对 Cloudflare 的 Search、Agent、Training 策略、[托管 robots.txt 与 Bot Preference Sync](https://developers.cloudflare.com/bots/additional-configurations/managed-robots-txt/)、[AI Crawl Control](https://developers.cloudflare.com/ai-crawl-control/features/manage-ai-crawlers/) 和实际生效的自定义规则。
2. 用公开域名回读完整正文和响应头，检查所有 `User-agent` 分组、重复声明及针对单一爬虫的例外。若边缘规则与源站相冲突，定位并修正冲突项，保留无关的站点安全设置。
3. 分别记录公开响应、后台策略和真实爬虫请求的核对结果。仅修改 User-Agent 的测试只能验证按名称匹配的行为。无法访问后台或没有真实请求样本时，注明尚未验证的部分。

### 让助手从首页找到历史榜单

| 入口 | 实施要求 |
| --- | --- |
| `/llms.txt` | 按 [llms.txt 提案](https://llmstxt.org/)维护静态说明，写明站名、摘要、开放政策、日期和周期规则，使用绝对链接。最新日榜链接到 `/en` 和 `/zh`，页面自动展示 UTC 昨天的日榜。历史示例提供同一固定归档日的中英文网页和 `/api/data` 链接，说明如何替换日期和周期。无需每日改写文件、罗列日期或嵌入整榜。精简查询、OpenAPI 和 Markdown 上线时再补充。 |
| `/sitemap.xml` | 收录中英文关于页和全部已开放的非空历史榜单。每张榜单按日期和周期生成两个语言版本的规范地址，缺号或缺页仍收录。首页的 canonical 指向具体日榜，省略无参数首页。排除空榜、筛选、分页和 API 地址。 |
| 查询说明 | 根路径重定向、中英文榜单页、关于页和 `/api/data` 都在 HTTP `Link` 头中通过 `rel="describedby"` 指向 `/llms.txt`。助手优先读取这份文件，再用 API 取整榜。 |
| 榜单数据和引用 | 榜单 HTTP `Link` 头用 `rel="alternate"; type="application/json"` 指向同榜 JSON。用实际生效的日期、周期生成 canonical 和中英文 hreflang，去掉筛选、每页条数和 `page`。页面内切换语言仍保留原有页码行为。 |

[语言路由](../apps/web/src/i18n/routing.ts)关闭 [next-intl 默认的多语言链接](https://next-intl.dev/docs/routing/configuration#alternatelinks)，避免丢失榜单参数。[proxy.ts](../apps/web/src/proxy.ts) 追加[发现链接](../apps/web/src/lib/toplist-links.ts)，与首页共用 [`resolveToplistParams`](../apps/web/src/lib/url-params.ts) 和[归档日期函数](../apps/web/src/lib/toplist-date.ts)，生成链接不查询 D1。API 跳过语言中间件，由 [Next.js 配置](../apps/web/next.config.ts)提供说明入口。

### 站点地图更新方式

[sitemap.ts](../apps/web/src/app/sitemap.ts) 使用 [Next.js 原生 Sitemap](https://nextjs.org/docs/app/api-reference/file-conventions/metadata/sitemap) 按请求生成 XML，无需定时任务或每日重新部署。查询串中的 `&` 按 [Sitemap 协议](https://www.sitemaps.org/protocol.html)转义一次。归档后标题、标签仍可能更新，无法准确获知页面最后修改时间，暂不填 `lastmod`。

[榜单清单](../apps/web/src/lib/toplist-data.ts)按 UTC 昨天的日期独立缓存 6 小时。每天北京时间 08:00 后首次访问使用新缓存键，历史补录在清单缓存失效后可见。缓存未命中时，一条 SQL 在归档范围内按四个周期检查各年分区，利用日期、周期、排名联合索引命中一条即停止，无需读取整榜或画廊资料。空清单和查询错误不写缓存。

**验收**　用不执行 JavaScript、不带 Cookie 的 HTTP 客户端读取根路径的 `Link` 头，找到查询说明、固定日期示例和对应 JSON。按同一日期和周期验证两种语言的引用地址。直接请求根目录文件得到预期的文本或 XML，不跳转到语言路径。另用相同数据和浏览器设置对照原版页面，确认可见内容、样式与交互一致。

### 第一阶段验收记录

**2026-12-26 北京时间 18:03，Web v78 已接收 100% 生产流量。** 版本 ID 为 `e740f8da-f498-4979-b537-aad5752a20d6`，线上页面与本次构建的 `BUILD_ID` 一致。D1 和静态资源绑定保持不变，未修改 Cloudflare 安全策略。

- [抓取规则](../apps/web/src/app/robots.ts)和 [Next.js 响应头](../apps/web/next.config.ts)共用[三个使用信号](../apps/web/src/lib/site.ts)。[查询说明](../apps/web/public/llms.txt)只列现有接口。Markdown 仍留在第三阶段。
- 站点地图自动覆盖非空历史榜单，固定示例日期只用于查询说明。助手可直接读 JSON，查询结果不依赖网页当前的分页、可见列或脚本状态。

| 检查范围 | 结果 |
| --- | --- |
| 本地自动检查 | Web 43 项测试、lint、类型检查、生产构建、格式检查和 `git diff --check` 通过。[发现入口测试](../apps/web/test/toplist-discovery.test.mjs)验证根路径、语言链接、JSON 与查询说明入口，用内存 SQLite 验证联合索引、跨年、缺号、空榜和 XML 转义。[缓存测试](../apps/web/test/toplist-cache.test.mjs)验证清单命中时不查询 D1、跨 UTC 零点换键及历史补录。 |
| OpenNext 预览 | 本地 Worker 只读访问远程 D1。根路径 307 和目标页面的 HTTP `Link` 头均指向 `/llms.txt`。三个根目录文件和说明中的 6 个链接均在预览中返回 200。无需页面脚本，按历史示例请求 JSON 可取到 1,000 条记录并按 `rank` 筛选第 21–30 名。榜单 HTML 和 JSON 只发送一组 `Content-Signal`，三个信号均为 `yes`。链接保留实际归档日和周期。 |
| 全量站点地图 | 2023-11-15 至 2026-12-25 共 4,491 张非空榜单，两种语言加上关于页共 8,984 个唯一网址，XML 正文 896,204 字节。已解析全部网址核对规范格式、日期范围、周期和语言配对，并抽查首日、闰日、示例日、最新归档日和空榜的 API。 |
| 空榜排除 | 独立只读查询核对了 15 个日期的 57 张空榜。14 天四榜均空，2026-05-21 只有日榜为空，当天的月榜、年榜和总榜各有 200 条，均已收录。 |
| 界面对照 | 以 `9c50380` 为基准，两个 OpenNext 预览分别使用内容一致的本地模拟 D1。Chromium 在 1440 像素浅色、390 像素深色下对比中英文首页、语言菜单、关于页和空榜，另检查翻页、前进后退和第二页切换语言。17 组整页截图逐像素一致，标签标题相同，无浏览器报错。 |
| 发布前公开响应 | 普通 curl 请求 `/robots.txt` 返回 200，只有注释。以 GPTBot、OAI-SearchBot、ChatGPT-User 名称请求也没有有效规则。公开榜单及 JSON 尚无使用信号，`/llms.txt` 和 `/sitemap.xml` 仍为 404。 |
| 发布后公开响应 | [抓取规则](https://ehentai-toplist-archive.com/robots.txt)只有一个通配分组，允许访问全站。三个使用信号均为 `yes`，与榜单 HTML 和 JSON 的响应头一致。[查询说明](https://ehentai-toplist-archive.com/llms.txt)与构建源文件逐字节一致，6 个链接均可访问。[站点地图](https://ehentai-toplist-archive.com/sitemap.xml)解析出 8,984 个唯一网址，中英文配对通过。 |
| 线上查询和界面 | 默认 Python `urllib` 从首页的 `Link` 头找到说明，按示例读取 JSON，筛出第 21–30 名并核对双语引用地址。中英文第二页的名次、ID、标题和积分均与 JSON 一致。Chromium 实测 20 行首屏、翻页、前进后退和语言切换正常，未出现新的界面入口或浏览器错误。 |
| 发布后爬虫样本 | 2026-12-26 北京时间 18:11，PerplexityBot 访问 `/robots.txt`、`/en` 和 `/sitemap.xml` 均返回 200。三次请求的 User-Agent 和来源 IP 均匹配 [Perplexity 官方说明](https://docs.perplexity.ai/docs/resources/perplexity-crawlers)及[公布的地址段](https://www.perplexity.ai/perplexitybot.json)。样本覆盖 AI 搜索爬虫，未验证训练爬虫或对 `/llms.txt`、`/api/data` 的真实爬虫访问。 |
| 历史爬虫样本 | [Cloudflare 请求统计](https://developers.cloudflare.com/ai-crawl-control/reference/graphql-api/)中，2026-12-25 UTC 的 GPTBot 样本归类为 AI Crawler，访问 `/` 返回 307，访问 `/en` 返回 200。OAI-SearchBot 样本归类为 Search Engine Crawler，访问 `/robots.txt` 两次均为 200。仅核对了 User-Agent 和 `verifiedBotCategory`，当前套餐无法读取检测 ID，未确认各爬虫对 JSON 的访问情况。 |
| 后台策略 | 验收时 Wrangler 读取 Bot Management、按次收费、自定义防火墙规则、限流规则和浏览器完整性设置均返回 403。未能独立确认后台策略，按已验证的公开响应和真实爬虫样本完成验收。 |

**浏览器完整性检查复验**　发布前，默认 Python `urllib` 请求抓取规则、示例中文日榜和 JSON 时收到 403。抓取规则返回 [Cloudflare 1010](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1010/)，安全事件按请求 ID 确认来源为 `bic`，动作为 `block`。发布后北京时间 18:06 用同一客户端复查，三个地址均返回 200，正文校验通过。未确认响应变化的原因，不能据此判断[浏览器完整性检查](https://developers.cloudflare.com/waf/tools/browser-integrity-check/)已关闭。

## 第二阶段　设计查询接口和规范

### 榜单 API 范围设计

先列出要支持的提问，决定哪些由一次查询完成，哪些可以组合现有结果。以下按实现收益排序，只有第一行是现有接口。

| 用户任务 | 候选做法 | 设计时需确定 |
| --- | --- | --- |
| 下载某张完整榜单 | 保留 [`GET /api/data`](../apps/web/src/app/api/data/route.ts) | 保持原有必填参数、数组响应、字段、排序、空榜 `200 + []` 和错误行为，纳入规范与回归测试 |
| 查指定名次和积分 | 首版建议增加 `GET /api/toplist`，返回精简对象 | 与扩展旧接口的方案比较，确定路径、区间默认值、缺口表达、来源链接和翻页方式 |
| 查某类、某标签或某个画廊 | 候选参数 `gallery_type`、`tag`、`gallery_id`、`fields` | 是否首发，原始标签与译文如何匹配，多标签用 AND 还是 OR，筛选后是否仍按原始名次取区间 |
| 查询一个画廊的走势、比较两期榜单 | 先试用日期查询组合结果，再考虑专门的历史与对比接口 | 日期跨度、跨年查询、缺榜与未上榜的区别，见第四阶段 |

#### 可供比较的首版草案

建议让 `list_date`、`period_type` 必填。`rank_from` 和 `rank_to` 同时给出时按闭区间查询，均省略时默认 1–20。只给一个端点、非正整数或起点大于终点返回 400。区间表示原站名次，不能直接对数组做位置切片。

```http
GET /api/toplist?list_date=2026-12-24&period_type=day&rank_from=21&rank_to=23
```

下面是模拟响应。整榜有 950 条归档记录，指定区间只查到两条。第 22 名没有归档记录，所以保留第 23 名的原始名次。

```json
{
  "list_date": "2026-12-24",
  "period_type": "day",
  "rank_from": 21,
  "rank_to": 23,
  "archived_count": 950,
  "source": "https://ehentai-toplist-archive.com/zh?date=2026-12-24&period_type=day",
  "items": [
    { "rank": 21, "gallery_id": 101, "gallery_name": "Example A", "points": 0, "gallery_url": null },
    { "rank": 23, "gallery_id": 103, "gallery_name": "ID 103", "points": null, "gallery_url": null }
  ]
}
```

- `archived_count` 表示本榜实际收录总数，`items.length` 才是本次返回条数。整榜为空与区间无匹配都可返回 200 和空 `items`，用总数区分。缺号只表示没有相应记录，不推测原因。
- 明确是否增加缺失区间、上一段和下一段链接。若支持翻页，要能越过连续缺页，直到最后一条归档记录。不能因当前区间为空就断言已到榜尾。
- 复用[现有参数校验](../apps/web/src/lib/url-params.ts)和 [`queryToplistItems`](../apps/web/src/lib/toplist-data.ts)。非空历史整榜按日期和周期缓存 6 小时，取出后再筛选和裁剪字段。空榜、错误、含个人偏好的页面不写共享缓存。精简响应减少传输量，缓存未命中时仍会读取整榜。
- 用固定的公开字段清单构建新响应，避免数据库新增列时自动暴露。分别测量整榜、前十名和第 21–30 名的正文大小、缓存命中及未命中时的 D1 查询次数。

**设计完成条件**　为每个首发接口记录路径、示例请求、正常与异常响应、默认值、空值、排序、翻页、字段和向后兼容策略。将未采纳的候选功能留给后续阶段。

### OpenAPI 规范设计

建议先用 [OpenAPI 3.1.2](https://spec.openapis.org/oas/v3.1.2.html) 起草，并用目标客户端和校验器试读。若选用[其他版本](https://spec.openapis.org/oas/latest.html)，记录理由和工具兼容性。规范版本与本站 API 的 `info.version` 分开管理。

| 设计项 | 推荐草案 |
| --- | --- |
| 发布位置 | `GET /openapi.json` 返回可独立读取的 JSON。生产 `servers` 指向 `https://ehentai-toplist-archive.com`，API 路径无语言前缀，`security: []` 明确匿名访问。 |
| 操作定义 | 为每个已实现操作分配稳定且唯一的 `operationId`，例如 `getFullToplist`、`getToplistByRank`。用简短说明告诉模型何时应取整榜、何时应取区间。 |
| 公共参数 | 在 `components.parameters` 复用日期、周期和名次参数。日期采用 `string` 与 `format: date`，说明真实日期和动态 UTC 上限。周期枚举来自共享常量。名次为正整数，跨参数关系由说明和运行时校验共同保证。 |
| 响应模型 | 在 `components.schemas` 分开定义完整条目、精简条目、区间响应和错误。旧接口顶层是数组，新接口草案是对象。列出必有字段，区分缺失与可空。旧接口字段以[实际查询](../apps/web/src/lib/toplist-data.ts)和[响应类型](../packages/db/src/types.ts)为准。 |
| 状态与示例 | 覆盖正常、缺号、缺详情、积分为零或未知、空榜、非法日期及非法区间。旧接口当前将查询异常也转为 400，规范如实描述。新接口建议区分参数错误 400 与服务异常 5xx，不回传内部错误细节。 |
| 维护与验证 | 优先考虑由纯 TypeScript 定义构造规范并复用周期常量。若手写静态文件，用测试对照路由、字段、枚举和示例。校验器放在开发或测试侧，Web 运行时沿用现有校验，不引入 Zod。 |

例如，采用 3.1 时，即使积分未知也应保留 `points` 键。以下是精简条目的局部示例，完整模型还需补足其他字段。

```yaml
type: object
required: [rank, points]
properties:
  rank:
    type: integer
    minimum: 1
  points:
    type: [integer, 'null']
    minimum: 0
    description: Points for the archived ranking. Null means unknown. Zero is a recorded score.
```

**设计完成条件**　明确版本、维护方式和每个操作的输入输出，给出至少一个可以通过校验的完整调用示例。实现时同时校验 OpenAPI 文档结构、所有本地引用和路由返回的实际样本，防止规范与代码各自演进。

### 实现与发现入口

1. 按定稿实现并测试查询接口，再发布 `/openapi.json`。旧接口及首页继续共用原有榜单查询。首版无需修改 Crawler、D1 表结构或采集排期。
2. 按 [RFC 9727](https://www.rfc-editor.org/rfc/rfc9727.html) 提供 `/.well-known/api-catalog`。GET 返回 `application/linkset+json`，建议带 `profile="https://www.rfc-editor.org/info/rfc9727"`。在 `linkset` 数组中用 `anchor` 标明各 API 的绝对地址，以 `service-desc` 链接规范、`service-doc` 链接说明页。HEAD 返回指向目录的 `Link` 头且无正文。
3. 在首页、榜单页和 API 的响应中追加下列发现链接。保留已有多语言和资源预加载链接，检查根路径重定向及最终页面。同步更新 `llms.txt`，保持关于页原样。

```http
Link: </.well-known/api-catalog>; rel="api-catalog"
Link: </openapi.json>; rel="service-desc"; type="application/json"
```

当前 [`proxy.ts`](../apps/web/src/proxy.ts) 会跳过 API 和带点路径。确保 `/.well-known/`、根目录文件和 API 均无需语言跳转就能访问。不要只在语言中间件中设置所有响应头。用 OpenNext Preview 验证动态路由和静态资源各自的响应。

## 第三阶段　提供原生 Markdown 榜单

直接从同一份榜单数据生成 Markdown，保留名次、标题、积分、原站链接和本站归档链接。只做 HTML 自动转换会受可见列与当前页行数影响，详情见 [Cloudflare Markdown for Agents](https://developers.cloudflare.com/fundamentals/reference/markdown-for-agents/)。

- 支持 `GET /zh?date=2026-12-24&period_type=day` 携带 `Accept: text/markdown`。同时给不能改请求头的工具提供显式地址，例如 `/zh/index.md?date=2026-12-24&period_type=day`，英文同理。
- 正文注明归档日、周期、整榜条数和本页范围，提供前后页、同榜 HTML 与 JSON 链接。建议固定每页 20 条并独立于 Cookie，按实际记录分页，展示原始名次。空榜不生成下一页。
- 按 [HTTP 内容协商规则](https://www.rfc-editor.org/rfc/rfc9110.html#section-12.5.1)处理优先级和 `q=0`。普通浏览器、仅 `*/*` 及 Next.js 服务端组件导航保持现有行为。协商地址追加 `Vary: Accept` 并保留原有 `Vary` 项。Markdown 返回 `text/markdown; charset=utf-8`。
- 转义标题中的竖线、换行、反斜杠和链接语法。缺链接时只输出文字。检查两种格式交替访问、两种语言切换和不同 Cookie 下的结果，避免缓存混用。

## 第四阶段　历史分析

| 能力 | 先确定的业务问题 |
| --- | --- |
| 画廊历史排名 | 按画廊 ID、周期、日期范围查走势。区分榜单缺失、区间缺号、没有收录该画廊，不能一律按零分或跌出榜单处理。 |
| 两期榜单对比 | 用 ID 匹配同一画廊，约定名次升降的正负号，区分新进入指定范围和历史首次上榜。 |
| 新上榜查询 | 确定首次进入某一周期、某个名次范围，还是全库最早出现。首次入库日期不能替代首次上榜。 |
| 标签与上传者统计 | 确定按画廊、上榜次数还是上榜天数计数，说明画廊资料更新会影响历史聚合。 |
| 多月综合榜单 | 先定跨月范围、重复上榜权重、积分缺失和覆盖不齐时的处理，再与待办中的多月榜单共用规则。 |

跨日查询先检查[年度分区和索引](../packages/db/src/schema/toplist-items.ts)，在本地用跨年、缺页和空榜样本验证查询计划与读取量。需要新增索引时另行评估，生产变更遵循[数据库维护窗口](toplist-operations.md#生产数据库维护窗口)。

## 第五阶段　按需求评估 MCP

通过公开 HTTP 和 OpenAPI 能完成的任务继续沿用已有接口。若出现反复组合多次查询的实际需求，再评估只读 MCP 工具、Server Card 或 Agent Skills。暂不引入 WebMCP、OAuth、支付、向量数据库、RAG 或额外的 AI 搜索服务。

## 验证与交付

改动 Web 后，从仓库根目录执行以下检查。扩展[参数测试](../apps/web/test/toplist-params.test.mjs)、[缓存测试](../apps/web/test/toplist-cache.test.mjs)和[榜单回归测试](../apps/web/test/toplist-expansion.test.mjs)，新增规范与发现入口测试。覆盖四周期、归档首日、闰日、跨 UTC 零点及跨年。

```sh
pnpm nx test web
pnpm nx lint web
pnpm nx typecheck web
pnpm nx build web
git diff --check
```

单元测试使用模拟 D1。需要验证 OpenNext 时运行 `pnpm nx preview web`，先检查实际绑定。[Web 开发配置](../apps/web/wrangler.jsonc)启用了远程 D1，预览只做读取，缺号等测试数据放在隔离的本地测试库。发布和 Cloudflare 配置变更按当次任务授权执行，发布后再用公开域名复查。

逐阶段执行以下只读检查。预览期间将 `origin` 改为预览地址。核对响应状态、类型和正文，避免把 HTML 错误页当成成功响应。

```sh
origin='https://ehentai-toplist-archive.com'
board="$origin/zh?date=2026-12-24&period_type=day"

# 第一阶段。核对完整抓取规则、说明、站点地图和 HTML 响应头。
curl -fsS "$origin/robots.txt"
curl -fsS "$origin/llms.txt"
curl -fsS "$origin/sitemap.xml" |
  python3 -c 'import sys, xml.etree.ElementTree as ET; urls = ET.parse(sys.stdin).findall("{*}url/{*}loc"); assert urls; print(len(urls), [url.text for url in urls[:3]])'
curl -fsS -D - -o /dev/null "$board"

# 第二阶段。核对目录 GET、HEAD 和规范，取旧接口作为比对基准。
curl -fsS -i "$origin/.well-known/api-catalog"
curl -fsSI "$origin/.well-known/api-catalog"
curl -fsS "$origin/openapi.json" | jq -e '.openapi, (.paths | keys)'
curl -fsS "$origin/api/data?list_date=2026-12-24&period_type=day" |
  jq '[.[] | select(.rank >= 21 and .rank <= 30) | {rank, gallery_id, points}]'

# 第三阶段。核对 Markdown、HTML 的 Content-Type、Content-Signal 和 Vary。
curl -fsS -H 'Accept: text/markdown' -D - "$board" | awk 'NR <= 35 { print substr($0, 1, 240) }'
curl -fsS -H 'Accept: text/html' -D - -o /dev/null "$board"
```

**最终验收题**　只给联网助手首页地址，要求它「查询 2026 年 12 月 24 日归档的日榜第 21–30 名，列出名次、标题和积分，并附上当天的榜单链接」。

- [x] 助手可从首页发现说明或 API，调用时无需登录、专用请求头或浏览器脚本。
- [x] 与同日 `/api/data` 按 `21 <= rank <= 30` 筛选的结果逐条比对 ID、名次、积分。引用链接带正确的日期与周期。
- [ ] 在本地缺号样本中，区间内缺一名就少返回一条，不拿下一名补位。零分、未知积分、缺链接、空榜和错误参数各有测试。
- [ ] 记录实测正文大小、D1 查询次数、规范校验结果和 HTML、JSON、Markdown 的一致性。未发布的阶段保持未完成。
- [x] 线上复查三个使用信号全部为 `yes`，已核实真实 AI 搜索爬虫访问并在[第一阶段验收记录](#第一阶段验收记录)中注明验证范围。
