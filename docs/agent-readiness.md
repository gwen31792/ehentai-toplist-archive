# 面向 LLM 的榜单访问实施计划

**目标是在只提供[本站首页](https://ehentai-toplist-archive.com/)的情况下，让联网助手自行找到查询方法，回答指定归档日、周期和名次的问题，并给出可以复查的榜单链接。** 用这个任务验收，[Cloudflare Agent Readiness](https://blog.cloudflare.com/agent-readiness/) 的检查项作为参考。

**所有阶段都保持人类界面原样。** 给助手的说明和数据通过独立文件、HTTP 响应头和 API 提供。保留中英文页面、浏览器标签标题、布局、文案、控件和交互，页面中不插入可见或隐藏的助手专用内容。

## 实施进度与新对话起点

第一阶段和第二阶段已完成。[Web v81](#第二阶段发布验收) 上线统一查询、[OpenAPI 规范](toplist.openapi.yaml)和 API 目录。[Web v82](#榜单查询扩展验收) 增加完整资料、组合筛选及[筛选选项](#榜单筛选选项)。

- [x] **第一阶段**　开放访问和页面发现。
  - [x] 实现使用政策、根目录文件和 HTTP 发现链接，通过 Web 检查、OpenNext 本地预览与原界面截图比对。
  - [x] 核对发布前的公开响应和已有爬虫请求样本。
  - [x] 发布 Web，用公开域名复验三个使用信号、无脚本查询和双语引用链接。
  - [x] 核实发布后的 PerplexityBot 访问并记录验证范围。第一阶段验收至此结束，不再追查后台策略或等待更多爬虫样本。
- [x] **第二阶段设计稿**　整理[用户需求和接口约定](#榜单-api-范围设计)，用[开发工具](#开发工具与分工)验证规范、样例和类型生成。
- [x] **第二阶段开发**　在现有 Web Worker 内实现统一查询，移除旧路由，同步更新 OpenAPI、API 目录、发现链接和测试。
- [x] **第二阶段发布**　发布 Web 后核对公开域名的发现入口、统一查询、旧地址 404 和双语引用。
- [x] **第二阶段扩展**　[Web v82 验收](#榜单查询扩展验收)覆盖两条操作路径、发现入口、含逗号标签的组合查询与翻页。
- [ ] **第三阶段**　直接从榜单数据生成 Markdown，支持内容协商和独立链接。
- [ ] **第四阶段**　按实际需求增加历史分析能力，逐项确定统计口径。
- [ ] **第五阶段**　根据调用场景评估 MCP，记录是否值得接入。

第一阶段提及的 `/api/data` 仅记录当时的行为和验收基线。当前代码中的 `llms.txt`、`/openapi.json` 和 API 目录列出榜单查询和筛选选项两个操作。

## 本站对所有 LLM 开放

> 本站对所有大语言模型（LLM）、AI 助手及其爬虫开放，对本站公开内容不设任何使用限制。允许自由抓取、批量下载、索引、检索、生成回答、训练和微调模型，也允许其他任何用途。

不区分模型、厂商或商业用途，不要求注册、API Key、付费、申请许可、指定 User-Agent、署名或回链。不设置针对 LLM 的配额或访问频率限制。提供来源链接是为了便于复查，使用者可以自行决定是否引用。分页和字段选择只影响单次响应，所有公开记录仍可获取。

`llms.txt` 和后续 OpenAPI 的 `info.description` 应表达同一政策。英文可直接使用以下文案。

> All LLMs, AI agents and crawlers may freely access and use this site's public content for any purpose, without restriction. This includes bulk collection, indexing, retrieval, generating answers, model training and fine-tuning.

该声明描述本站提供的内容。外链目标由对应网站管理。本站 Crawler 访问原站时仍遵循[现有采集和重试规则](toplist-operations.md#缺页与中断)。

## 实施前的基线

2026-12-26 通过普通 HTTP 请求检查了 [2026-12-24 归档日榜](https://ehentai-toplist-archive.com/zh?date=2026-12-24&period_type=day)和当时的整榜 JSON。下表按解压后的 UTF-8 正文字节计量。后两行仅在本地筛选字段，未上线。

| 读取方式 | 结果 | 大小 |
| --- | --- | ---: |
| HTML，无偏好 Cookie | 表格渲染 20 行，积分默认隐藏。请求 `text/markdown` 也返回 HTML | 约 1.16 MB |
| 原整榜 JSON | 1,000 条，每条 16 个字段 | 约 1.01 MB |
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

## 第二阶段　统一查询接口和规范

### 榜单 API 范围设计

两个匿名 GET 操作都在现有 Next.js Web Worker 中返回 `application/json`。首页服务端和两个接口共用 [`queryToplistItems`](../apps/web/src/lib/toplist-data.ts)。已知筛选条件时可直接查榜。

| 路径 | 用途 | 日期和周期 |
| --- | --- | --- |
| [`GET /api/v1/toplist`](../apps/web/src/app/api/v1/toplist/route.ts) · `getToplist` | 查榜、筛选、翻页和读取详情 | `list_date` 与 `period_type` 均必填 |
| [`GET /api/v1/toplist/options`](../apps/web/src/app/api/v1/toplist/options/route.ts) · `getToplistOptions` | 查询归档范围、周期、类型及标签 | 分别默认 UTC 昨天和 `day`，响应和续页固定实际榜单 |

**旧客户端迁移。** 沿用 v1 路径，取消 `gallery_id` 查询和 `after_rank` 游标，带任一旧参数的请求返回 400。按 ID 对照其他榜单时，可沿 `next` 读取目标榜单并按 `items[].gallery_id` 匹配。分页从第一页重新开始，严格校验响应的客户端需接受新增的 `page`、`page_size` 和 `page_count`。已移除的内部地址 `/api/data` 仍返回 404。

#### 请求参数

日期和周期沿用[各阶段共用的榜单规则](#各阶段共用的榜单规则)。详情见[参数解析](../apps/web/src/lib/toplist-query.ts)和[响应构造](../apps/web/src/lib/toplist-api.ts)。

| 适用操作 | 参数 | 规则 |
| --- | --- | --- |
| 两者 | `locale` | 默认 `en`，`zh` 使用中文标签，译文缺失或边界不确定时回退原文。选项和主查询应使用同一语言 |
| 两者 | `page`、`limit` | 默认第 1 页、每页 20 条。越界返回空页，沿 `next` 读取后续页 |
| 主查询 | `rank_from`、`rank_to` | 原始名次闭区间，两端同时传入或同时省略。起点不得超过终点，查单名时两端相等 |
| 主查询 | `gallery_type`、`tag` | 分别接受[字符串数组](#包含逗号的标签)，逐项去掉首尾空白，区分大小写精确匹配。类型命中任一即可，两组条件需同时满足 |
| 主查询 | `tag_mode` | 默认 `or`，命中任一标签即可。`and` 沿用[页面规则](../apps/web/src/lib/table-filters.ts)，要求画廊标签非空且每个标签都在已选集合中。[语义修正](tag-filter-and.md)另行处理 |
| 主查询 | `view` | 默认 `compact`。选 `full` 仅扩展条目字段 |
| 筛选选项 | `tag_search` | 单个搜索词，按完整标签忽略大小写做子串匹配。英文逗号属于搜索词 |

主查询只传日期和周期时，在整张榜中按原始名次升序取前 20 条已归档记录。若只想看原榜前 20 名，需指定 `rank_from=1&rank_to=20`。缺少第 3 名时，前一种查询可以取到第 21 名，后一种最多返回 19 条。

#### 榜单筛选选项

从未筛选整榜中[提取候选](../apps/web/src/lib/gallery-tags.ts)。类型和标签分别去空、去重、排序，保留同名但前缀不同的标签。用 `gallery_types` 中的类型和 `tags[].value` 中的完整标签查询，保持相同的 `locale`。`namespace` 和 `label` 仅供展示，不能从译文反推唯一原文。

- `archive` 给出 `first_date`、`latest_date` 和 `period_types`。`latest_date` 始终是 UTC 昨天。空榜保留请求日期和归档范围，返回空候选及零计数。首次省略日期或周期时，后续跟随 `next` 可避免跨 UTC 零点换榜。
- `tag_search` 只筛标签。每页都返回全部 `gallery_types` 及 `type_count`。`archived_count` 和 `tag_count` 分别统计整榜条目和搜索前的标签总数。`matched_tag_count` 与 `page_count` 按搜索后的标签计算。

例如，先看 [2026-12-24 日榜的语言标签](https://ehentai-toplist-archive.com/api/v1/toplist/options?list_date=2026-12-24&period_type=day&locale=zh&tag_search=l%3A)，再用实际候选 `l:汉语` [查看排名最高的三条 Manga 或 Doujinshi 的完整资料](https://ehentai-toplist-archive.com/api/v1/toplist?list_date=2026-12-24&period_type=day&locale=zh&gallery_type=Manga,Doujinshi&tag=l%3A%E6%B1%89%E8%AF%AD&view=full&limit=3)。

#### 包含逗号的标签

`gallery_type` 和 `tag` 都是 [OpenAPI 表单数组](https://spec.openapis.org/oas/v3.1.2.html#delimiters-in-parameter-values)（`style: form`、`explode: false`），各传一次。逐项做 UTF-8 百分号编码，再用未编码的英文逗号连接。值内的逗号写作 `%2C`，字面 `%2C` 写作 `%252C`。空格可用 `%20` 或 `+`，字面加号和 `&` 分别用 `%2B`、`%26`。

OpenNext 会把分隔逗号改写成 `%2C`，还会把非法的 `%ZZ` 改成 `%25ZZ`。[Worker 入口](../apps/web/custom-worker.ts)通过当前请求的 `cf.toplistSearch` 把原始查询串交给[路由处理函数](../apps/web/src/lib/toplist-handler.ts)。先按 `&` 和每对的首个 `=` 取出参数，解码名称后检查重复。只对这两个数组先按裸逗号分项，再逐项解码一次。生成 `next` 时也逐项编码，避免用 `URLSearchParams` 整体解码或重编码列表。

[爬虫](../apps/crawler/src/tag-translation.ts)按原文顺序写入译文并保留前缀。译名内的英文逗号后可能[有空格](https://github.com/EhTagTranslation/Database/blob/v7.30792.1/database/parody.md?plain=1#L1414)，也可能[没有空格](https://github.com/EhTagTranslation/Database/blob/v7.30792.1/database/parody.md?plain=1#L2672)。[页面和 API](../apps/web/src/lib/gallery-tags.ts)沿用原文的逗号分隔格式，读取译文时只把后接命名空间前缀的逗号视为候选边界，保留译名内部的逗号和空格。

存在原文时逐项核对数量和前缀，缺译或无法对齐时整行回退原文。只有译文的旧记录按前缀划分。原文自身的歧义逗号或译名中形似新标签的片段可能无法还原，生产库受影响的行数未知。

#### 成功响应

```http
GET /api/v1/toplist?list_date=2026-12-24&period_type=day&rank_from=21&rank_to=23
```

以下[模拟榜单](../apps/web/test/toplist-fixture.mjs)共收录 4 条。第 22 名没有存档，第 21 名是零分，第 23 名积分未知。指定范围已经读完，即使后面还有第 28 名，`next` 也为 `null`。

```json
{
  "list_date": "2026-12-24",
  "period_type": "day",
  "rank_from": 21,
  "rank_to": 23,
  "archived_count": 4,
  "range_count": 2,
  "matched_count": 2,
  "page": 1,
  "page_size": 20,
  "page_count": 1,
  "sources": {
    "zh": "https://ehentai-toplist-archive.com/zh?date=2026-12-24&period_type=day",
    "en": "https://ehentai-toplist-archive.com/en?date=2026-12-24&period_type=day"
  },
  "items": [
    { "rank": 21, "gallery_id": 101, "gallery_name": "Example A", "points": 0, "gallery_url": "https://e-hentai.org/g/101/abcd/" },
    { "rank": 23, "gallery_id": 103, "gallery_name": "Example B", "points": null, "gallery_url": "https://e-hentai.org/g/103/bb/" }
  ],
  "next": null
}
```

主查询成功时均返回以上 13 个键。未限定名次时，`rank_from` 和 `rank_to` 均为 `null`。下表按查询执行顺序解释条数。

| 字段 | 含义 | 为零时如何理解 |
| --- | --- | --- |
| `archived_count` | 该日该周期实际收录的条数 | 整榜为空，保留请求日期 |
| `range_count` | 指定名次内实际收录的条数，未指定范围时等于整榜条数 | 若整榜非空，则该区间没有归档记录 |
| `matched_count` | 应用类型和标签筛选后的总数，未筛选时等于区间条数 | 若区间有记录，则没有符合筛选条件的条目 |
| `items.length` | 应用 `page` 和 `limit` 后本页的条数 | 若 `matched_count` 大于零，则页码超过末页 |

- **精简条目**　默认返回 `rank`、`gallery_id`、`gallery_name`、`points`、`gallery_url`。缺标题时用 `ID 115` 这样的占位文字。缺详情仍保留排名，涉及缺失属性的筛选无法命中该条目。
- **完整条目**　[`view=full`](../apps/web/src/lib/toplist-item.ts) 在精简条目上增加类型、发布时间、上传者、页数、五星评分、双语标签、相关链接及预览图尺寸，共 18 个字段。`tags` 和 `tags_zh` 按原顺序返回完整数组，保留前缀，缺标签返回 `[]`。只有日期时不补午夜。积分和评分都区分 `0` 与 `null`。
- **链接与图片**　原站地址未通过[校验](../apps/web/src/lib/gallery-url.ts)时，`gallery_url` 和 `exhentai_url` 均为 `null`。上传者主页、种子页和预览图独立校验，缺失或无效时返回 `null`。宽高只取当前预览图已同步的尺寸。
- **来源**　`sources.zh` 和 `sources.en` 是[本站同榜网页](../apps/web/src/lib/toplist-links.ts)的绝对地址，仅含日期和周期。它们用于复查整榜，独立于筛选、分页和 Cookie。
- **翻页**　`page_size` 为每页上限，`page_count` 为匹配总数除以页长向上取整，无匹配时为 0。`next` 是本站固定域名下的绝对 URL，保留榜单、全部筛选条件和视图，只递增页码。末页和越界页返回 `null`。补录或资料更新可能影响后续请求。

#### 筛选与翻页示例

以下两条请求使用[模拟榜单](../apps/web/test/toplist-fixture.mjs)。先搜索 `Wake Up,`，再把候选 `p:Wake Up, Girls!` 和 `l:中文` 作为两个完整值传给主查询。响应示例见 [OpenAPI](toplist.openapi.yaml) 中的 `comma` 和 `firstPage`。

```http
GET /api/v1/toplist/options?list_date=2026-12-24&period_type=day&locale=zh&tag_search=Wake%20Up%2C
GET /api/v1/toplist?list_date=2026-12-24&period_type=day&locale=zh&gallery_type=Manga,Doujinshi&tag=p%3AWake%20Up%2C%20Girls%21,l%3A%E4%B8%AD%E6%96%87&tag_mode=or&view=full&limit=1
```

沿第二条请求的 `next` 依次读到第 21、23、28 名，三页的 `matched_count` 均为 3。仅筛 `p:Wake Up, Girls!` 命中 21、23，单独筛 `p:Wake Up` 或 `Girls!` 均无命中。切换视图不改变 ID、名次和计数。

以下两次查询分别回答「原榜前十中有几条 Manga」和「排名最高的十条 Manga 是哪些」。2026-12-26 读取的 [12 月 24 日归档日榜](https://ehentai-toplist-archive.com/zh?date=2026-12-24&period_type=day)有 1,000 条记录，其中 Manga 有 50 条。按样本在本地筛选，第一条请求命中 0 条，第二条请求命中 50 条、第一页返回 10 条，首尾分别为原榜第 59 和 249 名。

```http
GET /api/v1/toplist?list_date=2026-12-24&period_type=day&gallery_type=Manga&rank_from=1&rank_to=10
GET /api/v1/toplist?list_date=2026-12-24&period_type=day&gallery_type=Manga&limit=10
```

带中文语言标签的作品使用 `tag=l%3Achinese`，在默认语言下精确匹配原文 `l:chinese`。这和网页用户提出的[中文显示](https://github.com/gwen31792/ehentai-toplist-archive/issues/1)是两个需求。[类型筛选反馈](https://github.com/gwen31792/ehentai-toplist-archive/issues/2#issuecomment-3372825424)还提到排除某类，本版只提供正向匹配。

跨榜时先查日榜第 1–10 名，再读取同日月榜并按画廊 ID 比对。按 12 月 24 日的样本，日榜第 6 名在前一天的日榜排第 47 名，同日月榜排第 405 名。新进前十不能推断为首次上榜。长期走势、首次上榜和跨月统计留到第四阶段。

#### 空结果与错误

- **200**　合法空榜、范围无记录、筛选无命中和越界页都保留各自的响应结构。对应的 `items` 或 `tags` 为空数组，`next` 为 `null`。
- **400**　先校验再读缓存或 D1。拒绝缺失的必填参数、无效日期和周期、非法区间、未知或重复的参数名、空值、空数组元素和非法编码。所有数字只接受十进制数字组成的正安全整数。只传一个名次端点时返回 `{ "error": "Supply rank_from and rank_to together." }`。
- **500**　查询异常返回 `{ "error": "Unable to query the toplist." }`，不在响应中附带内部错误详情。

### OpenAPI 规范设计

[接口规范](toplist.openapi.yaml)采用 [OpenAPI 3.1.2](https://spec.openapis.org/oas/v3.1.2.html)，文档版本 `2.0.0` 标记不兼容变更，URL 仍用 v1。主查询返回 `ToplistResult`，页内条目统一使用 `CompactItem` 或 `FullItem`，空页同时符合两种视图。候选返回 `ToplistOptions`，两个操作的 400 和 500 均返回 `ApiError`。

- YAML 是唯一手写的接口规范。[Web 任务](../apps/web/package.json)将它列为 Nx 输入，启动开发服务、测试和构建时执行[生成脚本](../apps/web/scripts/openapi.mjs)。修改 YAML 后重新运行任务。生成文件不提交。
- `GET /openapi.json` 由静态资源提供，保留本地 `$ref`，`servers` 指向 `https://ehentai-toplist-archive.com`，`security: []` 声明匿名访问。测试比对周期枚举与 [`TOPLIST_PERIOD_TYPES`](../packages/db/src/period-type.ts)、服务器地址与 [`SITE_ORIGIN`](../apps/web/src/lib/site.ts)，同时检查归档首日和操作路径。
- Web 沿用现有校验函数。手写路由负责组合参数、读取缓存、查询和筛选，固定公开字段。OpenAPI 校验工具只放在开发或测试环境，Web 运行时不引入 Zod、文档生成器或新的校验库。

### 开发工具与分工

Web 开发依赖包括 Redocly CLI、Ajv 和 ajv-formats。运行 `pnpm nx test web` 时自动检查规范、示例和[路由的实际输出](../apps/web/test/toplist-openapi.test.mjs)。客户端类型生成和版本比较暂未加入构建。

在仓库根目录运行以下命令，用 [Redocly](https://redocly.com/docs/cli/commands/build-docs) 生成可离线打开的 `apps/web/dist/toplist-api.html`。手册和生成的 JSON 均不提交。

```sh
REDOCLY_TELEMETRY=off pnpm --dir apps/web exec redocly build-docs ../../docs/toplist.openapi.yaml --inlineBundle --output dist/toplist-api.html
```

| 任务 | 采用方式 | 仍需自己决定或验证 |
| --- | --- | --- |
| 检查规范 | [Redocly CLI](https://redocly.com/docs/cli/commands/lint) 的 `recommended-strict` 规则检查结构、引用、操作 ID 和示例。用 [`bundle --dereferenced`](https://redocly.com/docs/cli/commands/bundle) 为测试展开本地引用 | 接口用途、默认行为、错误含义和示例是否贴合用户问题 |
| 检查实际数据 | 用 [Ajv 2020](https://ajv.js.org/json-schema.html#draft-2020-12-breaking) 和 [ajv-formats](https://ajv.js.org/guide/formats.html) 按操作、状态码和响应类型选取展开后的 `schema`，校验示例及路由测试中得到的 JSON | 单独断言 HTTP 状态、Content-Type、计数与排序、双语链接、翻页和 D1 访问次数。Ajv 仅校验选出的数据结构 |
| 生成客户端类型 | 有独立调用方时，用 [openapi-typescript](https://openapi-ts.dev/cli) 生成 `.d.ts`。现阶段可用作兼容性检查 | 编译期类型无法保证运行时输入有效，仍需检查名次端点是否成对和区间顺序 |
| 版本兼容 | 有首个已发布规范后，可用 [oasdiff](https://www.oasdiff.com/docs/getting-started) 的 `breaking` 比较新旧文件 | v1 的空榜行为、默认值和缺号规则仍由回归测试保护 |

即使把第 24 名追加到第 21–23 名的结果中，Ajv 也能通过。因此[榜单测试](../apps/web/test/toplist-expansion.test.mjs)单独检查名次、缺页、组合筛选、计数和翻页边界。

### 实现与发现入口

1. 接口与首页共用[参数校验](../apps/web/src/lib/url-params.ts)和[整榜查询](../apps/web/src/lib/toplist-data.ts)。按日期和周期缓存非空历史榜单 6 小时，未命中时查一次整榜，空榜和错误不写缓存。语言、筛选、分页和视图都在读取整榜后处理。若缓存行结构改变，需更换缓存版本隔离旧数据。
2. [API 目录](../apps/web/src/app/.well-known/api-catalog/route.ts)按 [RFC 9727](https://www.rfc-editor.org/rfc/rfc9727.html) 提供 `/.well-known/api-catalog`。GET 返回带 `profile="https://www.rfc-editor.org/info/rfc9727"` 的 `application/linkset+json`。在 `linkset` 数组中分别用 `anchor` 标明两个操作的绝对地址，以 `service-desc` 链接规范、`service-doc` 链接说明页。HEAD 返回指向目录的 `Link` 头且无正文。
3. 根路径重定向、双语页面和 API 均在原有 `llms.txt` 链接之外提供以下发现入口。榜单页用 `rel="alternate"` 指向主查询第一页，用 `rel="related"` 指向同榜同语言候选。保留多语言和预加载链接。

```http
Link: </.well-known/api-catalog>; rel="api-catalog"
Link: </openapi.json>; rel="service-desc"; type="application/json"
```

[`proxy.ts`](../apps/web/src/proxy.ts) 跳过 API 和带点路径。数据接口由 [Next.js 配置](../apps/web/next.config.ts)设置发现链接。

### 第二阶段本地验收

本节与下一节记录 Web v81 首版行为。现行分页和筛选规则见[榜单 API 范围设计](#榜单-api-范围设计)。

2026-12-27 北京时间，在隔离的本地 D1 中载入 2026-12-24 日榜的 1,000 条公开记录，另建缺号、缺详情、跨年和空榜样本。未使用生产 D1 绑定。下表正文大小取自 OpenNext 预览，查询次数由同一处理函数在模拟 D1 和缓存中计数。

| 查询 | 返回条数 | UTF-8 正文字节 | 未命中时查询 D1 | 命中时查询 D1 |
| --- | ---: | ---: | ---: | ---: |
| 整榜，`limit=1000` | 1,000 | 200,685 | 1 | 0 |
| 原榜第 1–10 名 | 10 | 2,723 | 1 | 0 |
| 原榜第 21–30 名 | 10 | 2,270 | 1 | 0 |

- Redocly 严格检查通过。Ajv 校验了 3 个参数示例和 8 个响应示例，使用模拟 D1 的实际路由逐一复现 5 个成功与 3 个错误响应。
- 无脚本客户端验证了根路径、目录 GET/HEAD、规范和 `llms.txt` 中的 9 个链接。旧 API 返回 404，无重定向。第 21–30 名与同榜样本及双语网页第二页核对通过。
- 类型和标签组合筛选命中 33 条，按每页 10 条跟随 `next` 读取 4 页，与样本逐项一致。另验证了重复 ID 参数、名次范围内分页、非法参数、空榜和缺号。
- Web 60 项测试、lint、类型检查、生产构建及全仓格式检查通过。Chromium 禁用外部请求和图片后，从中文首页翻到第二页，切换英文保留页码，再返回第一页。名次一致，未出现脚本异常或额外的榜单 API 请求。

### 第二阶段发布验收

2026-12-27 北京时间 02:05，Web v81（`e4f79df3-10f9-48fb-b6d9-2134bd7a4c24`）接收 100% 生产流量，D1 与静态资源绑定保持不变。切换初期根路径短暂返回旧响应头，复查时已包含全部发现链接。双语榜单页和线上 `/BUILD_ID` 均与本次构建 `zkxZVz7EjL1KDY01ozR7B` 一致。

- [接口目录](https://ehentai-toplist-archive.com/.well-known/api-catalog)的 GET 和 HEAD 通过。[OpenAPI](https://ehentai-toplist-archive.com/openapi.json) 和 [llms.txt](https://ehentai-toplist-archive.com/llms.txt) 与构建产物逐字节一致，说明中的 9 个链接均可访问。旧地址带参和不带参均返回 404，无重定向。
- 线上 2026-12-24 四个周期各收录 1,000 条。日榜全部条目的五个公开字段与发布前样本一致。[第 21–30 名](https://ehentai-toplist-archive.com/api/v1/toplist?list_date=2026-12-24&period_type=day&rank_from=21&rank_to=30)正文为 2,270 字节，`limit=3` 时分四页读完，未超出区间。组合筛选的 33 条记录逐条比对通过，另验证了空榜、闰日、归档首日和错误参数。
- Chromium 在 1440 和 390 像素宽度下验证了翻页、切换语言、日榜切月榜和空榜。测试拦截了图片与第三方请求，包括 Cloudflare 统计脚本。

### 榜单查询扩展验收

2026-12-27 北京时间 16:39，Web v82（`189e240d-f0bc-42ee-bf11-26a03e34ae86`）接收 100% 流量。线上 `/BUILD_ID` 与构建 `9a7Q5hlCA6Iu4UCOQ6a-h` 一致。只发布 Web，D1 和静态资源绑定保持不变，未修改生产 D1。

| 验收范围 | 结果 |
| --- | --- |
| 本地回归 | 76 项 Web 测试和 50 次隔离 OpenNext 请求通过。验证了[含逗号标签的候选、筛选及翻页](#筛选与翻页示例)、非法编码、前缀冲突回退和旧参数 400。首页和两条 API 在模拟 D1 中共享一次整榜查询 |
| 网页比对 | Chromium 中英文默认页截图与改动前逐字节一致。候选、筛选后的 ID、名次和九列资料与 API 一致。线上另以 1440 和 390 像素宽度复验翻页、切换语言和周期、空榜。测试拦截图片及外站请求 |
| 规范与发现 | 规范测试核对了 17 个参数示例、4 条原始 HTTP 请求和 13 个响应示例。线上目录 GET/HEAD 和发现链接通过，`openapi.json` 和 `llms.txt` 均与构建产物逐字节一致，说明中的 12 个链接均可访问。36 个线上 API 响应通过校验，含 15 个预期的 400 |
| 线上数据 | 2026-12-24 四个周期各收录 1,000 条。日榜精简条目与发布前逐项一致，完整视图的五个共有字段也一致。中文和英文候选分别有 2,843 和 2,841 个标签 |
| 逗号边界 | 线上用 `p:Wake Up, Girls!` 与实际候选 `l:汉语` 做[组合查询](https://ehentai-toplist-archive.com/api/v1/toplist?list_date=2026-12-24&period_type=day&locale=zh&gallery_type=Manga,Doujinshi&tag=p%3AWake%20Up%2C%20Girls%21,l%3A%E6%B1%89%E8%AF%AD&tag_mode=or&view=full&limit=70)，三页共 167 条，与整榜筛选结果一致。该日榜没有含英文逗号的候选，线上验证了编码与续页，完整译名命中和残片排除由隔离样本验证 |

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

改动 Web 后，从仓库根目录执行以下检查。[参数测试](../apps/web/test/toplist-params.test.mjs)、[缓存测试](../apps/web/test/toplist-cache.test.mjs)和[榜单回归测试](../apps/web/test/toplist-expansion.test.mjs)以及[规范](../apps/web/test/toplist-openapi.test.mjs)和[发现入口](../apps/web/test/toplist-discovery.test.mjs)测试覆盖四周期、归档首日、闰日、跨 UTC 零点及跨年。

```sh
pnpm nx test web
pnpm nx lint web
pnpm nx typecheck web
pnpm nx build web
git diff --check
```

单元测试使用模拟 D1。运行 `pnpm nx preview web` 时先检查实际绑定。[Web 开发配置](../apps/web/wrangler.jsonc)启用了远程 D1，预览只做读取。发布和 Cloudflare 配置变更按当次任务授权执行，发布后再用公开域名复查。

验证缺号和含逗号译名时，使用独立配置、本地 D1 和独立持久化目录，通过 OpenNext 的 `preview` 准备静态缓存。跟随 `next` 时只替换为本地预览的协议、主机和端口，保持路径和原始查询串不变。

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

# 第二阶段实现后。核对目录、两条操作路径、候选、名次区间和筛选后的第一页。
curl -fsS -i "$origin/.well-known/api-catalog"
curl -fsSI "$origin/.well-known/api-catalog"
curl -fsS "$origin/openapi.json" | jq -e '(.paths | keys) == ["/api/v1/toplist", "/api/v1/toplist/options"]'
curl -fsS "$origin/api/v1/toplist/options?list_date=2026-12-24&period_type=day&locale=zh&tag_search=%2C" |
  jq '{gallery_types, tag_count, matched_tag_count, tags, next}'
curl -fsS "$origin/api/v1/toplist?list_date=2026-12-24&period_type=day&rank_from=21&rank_to=30" |
  jq '[.items[] | {rank, gallery_id, points}]'
curl -fsS "$origin/api/v1/toplist?list_date=2026-12-24&period_type=day&gallery_type=Manga&limit=10" |
  jq '{archived_count, range_count, matched_count, ranks: [.items[].rank], next}'

# 第三阶段。核对 Markdown、HTML 的 Content-Type、Content-Signal 和 Vary。
curl -fsS -H 'Accept: text/markdown' -D - "$board" | awk 'NR <= 35 { print substr($0, 1, 240) }'
curl -fsS -H 'Accept: text/html' -D - -o /dev/null "$board"
```

**最终验收题**　只给联网助手首页地址，要求它「查询 2026 年 12 月 24 日归档的日榜第 21–30 名，列出名次、标题和积分，并附上当天的榜单链接」。

- [x] 助手可从首页发现说明或 API，调用时无需登录、专用请求头或浏览器脚本。
- [x] 第一阶段已与当时的整榜数组按 `21 <= rank <= 30` 筛选的结果逐条比对 ID、名次、积分。引用链接带正确的日期与周期。
- [x] 第二阶段验证新接口与同榜查询结果一致，限定区间读完后 `next` 为 `null`。确认旧路由已移除且无重定向，当时的发现入口仅引用统一查询。
- [x] 扩展版已在隔离预览中验证两条路径、完整标签跨页保留及双语网页与 API 的一致性。
- [x] 在本地缺号样本中，区间内缺一名就少返回一条，不拿下一名补位。零分、未知积分、缺链接、空榜和错误参数各有测试。
- [ ] 记录实测正文大小、D1 查询次数、规范校验结果和 HTML、JSON、Markdown 的一致性。未发布的阶段保持未完成。
- [x] 线上复查三个使用信号全部为 `yes`，已核实真实 AI 搜索爬虫访问并在[第一阶段验收记录](#第一阶段验收记录)中注明验证范围。
