# 榜单 OpenAPI 扩展实施计划

**2026-12-27，已完成本地验收，随 Web v82 发布并通过[线上复验](#发布验收)。** 基线为 `525c85f`。仓库中的[接口规范](toplist.openapi.yaml)包含两个操作，示例使用模拟数据。

目标是让 AI 通过 HTTP 获得网页已有的榜单资料和筛选结果。调用方只需表达查询条件，无需传递按钮状态、布局、列设置或浏览器偏好。保留同域名、匿名访问和现有 Web Worker，不改变用户看到的页面。

## 实施范围

| 操作 | 用途 | 变化 |
| --- | --- | --- |
| [`GET /api/v1/toplist`](#查询榜单) · `getToplist` | 查指定榜单、筛选、翻页、读取完整资料 | 扩展 v1 |
| [`GET /api/v1/toplist/options`](#查询筛选选项) · `getToplistOptions` | 发现归档范围、可选周期、画廊类型和标签 | 新增 |

[接口说明](agent-readiness.md#榜单-api-范围设计)、[主查询](../apps/web/src/app/api/v1/toplist/route.ts)与[选项路由](../apps/web/src/app/api/v1/toplist/options/route.ts)均已同步。见[本地实施记录](#本地实施记录)和[验收清单](#验收清单)。

**已确认的兼容方式。** 沿用 v1 路径，文档版本升至 `2.0.0`。移除查询参数 `gallery_id` 和游标 `after_rank`，带任一旧参数均返回 400。保留 `items[].gallery_id`，按 ID 查找时由调用方在结果中匹配。改用 `page` 和 `limit`，旧续页链接需从新查询的第一页重新获取。主查询成功响应新增 `page`、`page_size` 和 `page_count`，严格校验旧结构的客户端需要更新。

## 查询榜单

例如，查询指定日榜里排名最高的十条带中文语言标签的 Manga。

```http
GET /api/v1/toplist?list_date=2026-12-24&period_type=day&gallery_type=Manga&tag=l%3Achinese&limit=10&view=full
```

| 查询参数 | 约定 |
| --- | --- |
| `list_date` | 必填，UTC 归档日，格式 `YYYY-MM-DD`。从 `2023-11-15` 到 UTC 昨天，含首尾。按归档日查询无需再减一天。 |
| `period_type` | 必填，`day`、`month`、`year`、`all`，分别对应原站昨日、滚动过去一个月、滚动过去一年、全部时间。 |
| `rank_from`、`rank_to` | 同时传入或同时省略。原始名次闭区间，起点不得超过终点。两端相同可查单名。 |
| `gallery_type` | 可选字符串数组。匹配任一类型，如 `Manga,Doujinshi`。 |
| `tag` | 可选字符串数组。用候选返回的完整标签精确匹配，保留已有前缀，如 `l:chinese,l:japanese`。 |
| `tag_mode` | 多标签匹配方式，默认 `or`。枚举沿用 [`TagFilterMode`](../apps/web/src/lib/table-preferences.ts)，匹配规则与页面共用。`and` 沿用现有行为，非空画廊标签集中的每一项都要在选中集合中。[语义修正](tag-filter-and.md)另行处理。 |
| `locale` | 默认 `en`，按原文标签筛选。`zh` 使用中文标签，译文缺失时沿用网页的原文回退。与选项接口使用同一语言。 |
| `view` | 默认 `compact`，可选 `full`。只影响返回字段，不改变筛选、排序或计数。 |
| `page`、`limit` | 按匹配结果分页，默认第 1 页、每页 20 条。正整数页码超出末页时返回空页。 |

类型和标签两组条件同时生效。省略某组时保留缺少该项资料的记录，指定条件后缺少对应资料的记录无法命中。每个类型和标签去除首尾空白后区分大小写精确匹配。无需额外的全选、清空参数，也无需另设搜索或批量 POST 接口。

### 名次、计数与翻页

按原始名次升序读取整榜，依次限定名次、应用筛选、分页，最后选择返回字段。原榜前十名用 `rank_from=1&rank_to=10`，排名最高的十条匹配记录用 `limit=10`。缺号不补位，筛选后不重新编号。

| 字段 | 计算时点 |
| --- | --- |
| `archived_count` | 整榜实际收录条数 |
| `range_count` | 指定名次内的实际条数，未限定名次时等于整榜条数 |
| `matched_count` | 应用全部筛选后、分页前的条数 |
| `page`、`page_size`、`page_count` | 请求页、每页上限、匹配条数除以页长后向上取整的总页数。零条对应零页。 |
| `next` | 还有下一页时返回绝对 URL，保留全部条件，只递增页码。末页和越界页返回 `null`。 |

`sources.zh` 和 `sources.en` 仍引用同榜网页，只含 `date` 和 `period_type`。复现具体筛选结果使用 API 请求地址。榜单补录或画廊资料更新可能影响后续请求。

### 返回资料

- `compact` 保留 `rank`、`gallery_id`、`gallery_name`、`points`、`gallery_url`。缺详情仍保留名次，空标题回退为 `ID 115` 这样的占位文字。
- `full` 共 18 个字段，完整示例见下文。明确列出对外字段，不直接返回数据库行。标签为完整字符串数组，保留顺序和命名空间，缺标签返回 `[]`。不按页面布局截断。
- 名次和积分属于当期榜单。类型、标题、标签、上传者、页数、发布时间、评分和图片等使用查询时可用的资料。积分与五星评分分别保留真实的 `0` 和未知的 `null`。只有日期的发布时间不补午夜。
- 复用[画廊链接校验](../apps/web/src/lib/gallery-url.ts)和[详情展示规则](../apps/web/src/components/gallery-details.tsx)。校验通过后才生成 ExHentai 画廊地址。上传者主页、种子页和预览图独立校验，缺失或无效时返回 `null`。图片尺寸只对应当前已同步的预览图。

## 查询筛选选项

从指定日期和周期的**未筛选整榜**提取候选。可以先查选项，再把 `gallery_types` 中的类型或 `tags[].value` 中的完整标签交给主查询。已知筛选值时可直接查榜。

| 查询参数 | 约定 |
| --- | --- |
| `list_date`、`period_type` | 可选，分别默认 UTC 昨天和 `day`。显式传入的值沿用主查询校验。响应和 `next` 固定实际日期和周期，避免翻页跨 UTC 零点时换榜。 |
| `locale` | 与主查询相同。按当前语言生成可直接使用的 `value`，不从译文反推唯一原文。 |
| `tag_search` | 单个搜索词。在完整标签中做忽略大小写的子串匹配，逗号属于搜索词。只筛标签候选，不改变类型列表或整榜条数。 |
| `page`、`limit` | 只对标签候选分页，默认第 1 页、每页 20 个。每页返回全部类型。 |

页面和 API 共用[候选提取、搜索和标签分组](../apps/web/src/lib/gallery-tags.ts)。类型和标签各自去空、去重并排序，保留同名但前缀不同的标签。`namespace` 和 `label` 仅用于展示。候选总数在搜索前统计，`matched_tag_count` 和 `page_count` 在搜索后、分页前计算。

`archive.latest_date` 表示日历允许访问的最后一天，即 UTC 昨天。即使该日没有存档，也要保留日期，返回空候选和零计数，不能自动换到有数据的日期。

## 包含逗号的标签

### 基线复现与处理

2026-12-27 核对了 [EhTagTranslation v7.30792.1](https://github.com/EhTagTranslation/Database/releases/tag/v7.30792.1) 的 `db.text.json`。排除 `rows` 后共 45,278 条。原文键中未发现英文逗号，译名中有 2 条含英文逗号，另有 42 条含中文逗号。两条英文逗号样例分别是 [Wake Up, Girls!](https://github.com/EhTagTranslation/Database/blob/v7.30792.1/database/parody.md?plain=1#L1414) 和[逗号后不带空格的译名](https://github.com/EhTagTranslation/Database/blob/v7.30792.1/database/parody.md?plain=1#L2672)。这是词库统计，生产 D1 实际受影响的记录数未知。

| 环节 | 基线行为 | 接口验收要求 |
| --- | --- | --- |
| 数据来源 | 本地模拟 D1 中的 `l:中文, p:Wake Up, Girls!` 按所有英文逗号拆分后得到三个片段，完整标签匹配失败，残片可以误命中。中文逗号 `，` 不会触发拆分。 | 主查询、选项和响应都取得两个完整标签，不产生 `p:Wake Up` 或 `Girls!` 候选。 |
| 首版 v1 | 仅接受单个原文标签，英文逗号即使写成 `%2C` 也会在解码后返回 400。 | 新请求能区分标签内部的 `%2C` 和分隔条目的英文逗号。 |
| 设计预览 | 旧预览直接拆分输入框文本，且读取查询串时先解码，无法区分两类逗号。 | 以本节的原始 HTTP 请求和断言为准。 |

**数据边界。** [Crawler](../apps/crawler/src/tag-translation.ts)按原文顺序写入译文，保留命名空间。原文沿用已有逗号分隔格式。读取译文时，仅把后面跟有命名空间的逗号视为候选边界，保留其他逗号和内部空格。存在原文时逐项核对数量和前缀。缺译或无法对齐时整行回退原文，避免用残片建立候选。只有译文的旧记录沿用带前缀的边界。页面、候选、匹配和完整视图均使用同一套解析结果。

已丢失边界的历史文本无法仅凭 URL 编码还原，尤其是原文自身包含歧义逗号、译文内部恰好模仿下一项前缀等情况。此次没有修改存储结构、历史资料或爬虫，也未统计生产库中的受影响行数。

### 编码和解析顺序

`gallery_type` 和 `tag` 在 OpenAPI 中均为字符串数组，使用 [`style: form`、`explode: false`](https://spec.openapis.org/oas/v3.1.2.html#style-examples)。每个参数名只出现一次，单值写法不变。遵循 [OpenAPI 3.1.2 附录 C.2](https://spec.openapis.org/oas/v3.1.2.html#delimiters-in-parameter-values)。

1. **构造请求。** 客户端从完整值数组出发，逐项做 UTF-8 百分号编码，再用未编码的英文逗号连接。多选控件保留每个候选的完整 `value`。输入 `["p:Wake Up, Girls!", "l:中文"]` 时，列表里只有一个分隔符。
2. **读取请求。** [Worker](../apps/web/custom-worker.ts)在 OpenNext 改写前保留本次请求的原始查询串。[参数解析](../apps/web/src/lib/toplist-query.ts)先按 `&` 和每对的首个 `=` 取出键和值。参数名解码后检查重复。仅对这两个数组参数，先按原始英文逗号分项，再逐项解码一次。直接对 `searchParams.get('tag')` 的结果做 `split(',')` 已经太晚。
3. **校验。** 省略可选参数表示不限。重复参数名、空值、去空白后含空项的列表及无效编码均返回 400。空格可写成 `%20`，按表单约定处理 `+`，字面加号用 `%2B`。原文 `%2C` 编码成 `%252C`，解码一次后仍是三个字符。
4. **生成续页。** 从已解析的数组重新逐项编码，复用请求构造规则。避免整体重编码连接好的列表，导致分隔符也变成 `%2C`。用固定站点域名生成绝对地址。

## 端到端验收样例

假设当前 UTC 日期为 2026-12-27。以下是同一张模拟日榜，名次和资料不代表线上数据。

| 原名次 | ID | 类型 | 原文标签 | 中文界面标签 |
| ---: | ---: | --- | --- | --- |
| 21 | 101 | Manga | `["l:chinese","p:wake up girls"]` | `["l:中文","p:Wake Up, Girls!"]` |
| 23 | 103 | Doujinshi | `["l:japanese","p:wake up girls"]` | `["l:日语","p:Wake Up, Girls!"]` |
| 28 | 108 | Manga | `["l:chinese"]` | `["l:中文"]` |
| 35 | 115 | 缺失 | `[]` | `[]` |

### 第一步　搜索含逗号的候选

```http
GET /api/v1/toplist/options?list_date=2026-12-24&period_type=day&locale=zh&tag_search=Wake%20Up%2C
```

```json
{
  "list_date": "2026-12-24",
  "period_type": "day",
  "locale": "zh",
  "archive": {
    "first_date": "2023-11-15",
    "latest_date": "2026-12-26",
    "period_types": ["day", "month", "year", "all"]
  },
  "archived_count": 4,
  "gallery_types": ["Doujinshi", "Manga"],
  "type_count": 2,
  "tag_count": 3,
  "matched_tag_count": 1,
  "page": 1,
  "page_size": 20,
  "page_count": 1,
  "tags": [{ "value": "p:Wake Up, Girls!", "namespace": "parody", "label": "Wake Up, Girls!" }],
  "next": null
}
```

### 第二步　组合查询并翻页

沿用 `locale=zh`，选 Manga 或 Doujinshi，标签命中上一步的完整候选或 `l:中文` 即可。两种类型和两个标签各组成一个数组。

```http
GET /api/v1/toplist?list_date=2026-12-24&period_type=day&locale=zh&gallery_type=Manga,Doujinshi&tag=p%3AWake%20Up%2C%20Girls%21,l%3A%E4%B8%AD%E6%96%87&tag_mode=or&view=full&limit=1
```

```json
{
  "list_date": "2026-12-24",
  "period_type": "day",
  "rank_from": null,
  "rank_to": null,
  "archived_count": 4,
  "range_count": 4,
  "matched_count": 3,
  "page": 1,
  "page_size": 1,
  "page_count": 3,
  "sources": {
    "zh": "https://ehentai-toplist-archive.com/zh?date=2026-12-24&period_type=day",
    "en": "https://ehentai-toplist-archive.com/en?date=2026-12-24&period_type=day"
  },
  "items": [
    {
      "rank": 21,
      "gallery_id": 101,
      "gallery_name": "Example A",
      "points": 0,
      "gallery_url": "https://e-hentai.org/g/101/abcd/",
      "gallery_type": "Manga",
      "published_time": "2026-12-20 08:57",
      "uploader": "ExampleUploader",
      "gallery_length": 42,
      "rating": 4.51,
      "tags": ["l:chinese", "p:wake up girls"],
      "tags_zh": ["l:中文", "p:Wake Up, Girls!"],
      "exhentai_url": "https://exhentai.org/g/101/abcd/",
      "uploader_url": "https://e-hentai.org/uploader/ExampleUploader",
      "torrents_url": "https://e-hentai.org/gallerytorrents.php?gid=101&t=abcd",
      "preview_url": "https://ehgt.org/example.webp",
      "preview_width": 250,
      "preview_height": 340
    }
  ],
  "next": "https://ehentai-toplist-archive.com/api/v1/toplist?list_date=2026-12-24&period_type=day&locale=zh&gallery_type=Manga,Doujinshi&tag=p%3AWake%20Up%2C%20Girls%21,l%3A%E4%B8%AD%E6%96%87&tag_mode=or&view=full&limit=1&page=2"
}
```

### 第三步　核对结果

| 操作 | 预期 |
| --- | --- |
| 跟随上面的 `next` 到末页 | 依次读到第 21、23、28 名，三页的计数相同。每次都解出两个完整标签，最后 `next` 为 `null`。 |
| 仅筛 `p:Wake Up, Girls!` | 命中 21、23。分别精确筛 `p:Wake Up` 或 `Girls!` 均不命中。 |
| 改为 `view=compact` | ID、顺序、名次和计数不变，每条只保留五个字段。 |
| 仅指定归档日和周期 | 默认页返回全部四条，含缺资料的第 35 名。再限定 21–23 名只返回 21、23，单查第 22 名时 `range_count=0`。 |
| 选项接口搜索 `l%3A`，每页一个 | 两个语言标签分两页返回，每页类型列表相同。搜索不存在的词时保留两种类型，`matched_tag_count=0`。 |
| `tag=a%3Ax,,b%3Ay`、`gallery_type=Manga&gallery_type=Doujinshi`、`tag=%ZZ` | 返回 400，在访问缓存和 D1 前拒绝请求。 |

## 本地实施记录

2026-12-27 使用[同一份模拟榜单](../apps/web/test/toplist-fixture.mjs)做路由测试和 OpenNext 预览，预览使用独立配置、本地 D1 和独立持久化目录。用 OpenNext 的 `preview` 启动本地 Worker，避免直接运行 Wrangler 跳过静态缓存准备。本地验收期间未部署或操作生产 D1。

| 检查 | 结果 |
| --- | --- |
| 请求编码 | 原版 OpenNext 会把裸逗号重写为 `%2C`，把 `%ZZ` 改为 `%25ZZ`。现由 [Worker 入口](../apps/web/custom-worker.ts)通过 `cf.toplistSearch` 把每次请求的原串传给[处理函数](../apps/web/src/lib/toplist-handler.ts)。并发请求、单次解码、非法转义与重复参数均通过实测 |
| 真实 HTTP | 两条正式路径共通过 50 次本地请求。候选中的 `p:Wake Up, Girls!` 完整命中 21、23，两个残片均无命中。两种视图跟随 `next` 均得到 21、23、28。将绝对续页地址的源替换为本地预览地址，保留原始路径和查询串。另测无空格逗号、中文逗号、字面加号、`&`、`%2C` 和译文前缀冲突 |
| 浏览器 | Chromium 拦截图片与外站请求。中英文默认页在 1440 × 980 下的截图与改动前逐字节相同。候选、搜索、单标签、双标签以及叠加类型筛选后的 ID、原始名次与 API 一致。另核对九列资料，缺失类型和未知积分在页面显示为 `—`，接口保留 `null`。没有页面脚本错误或额外的浏览器 API 请求 |
| 缓存与历史样本 | 缓存继续存储原始整榜行，结构、键和 6 小时有效期不变。模拟 D1 中首页和两个操作复用一次查询。另用本地留存的 1,000 行历史样本核对，前缀序列均能对齐，英文和中文分别有 2,841 和 2,843 个标签，各翻 143 页，每种语言抽查 29 个筛选结果。整榜完整视图通过 schema 校验 |
| 契约和发现 | Redocly 严格检查与 Ajv 校验通过。检查 17 个参数示例，逐条执行手册中的 4 个原始 HTTP 示例，核对 7 个成功与 6 个错误响应示例。目录 GET 和 HEAD、两个操作的发现头、双语页面链接、静态文件和 `llms.txt` 的 12 个链接通过本地复验。浏览器禁用外部网络请求时也能打开手册的两个操作 |
| 旧客户端 | 按 ID 查询和旧游标续页均返回 400。用基线规范严格校验新版精简响应，确认新增的三个分页字段会被拒绝。移除这三个字段后，同一精简示例通过旧版校验 |
| 项目检查 | 76 项 Web 测试、lint、类型检查、生产构建、OpenNext 打包、全仓格式检查及 `git diff --check` 通过。手册生成在 `apps/web/dist/toplist-api.html`，与生成的 JSON 一起由 Git 忽略 |

## 发布验收

2026-12-27 北京时间 16:39，Web v82（`189e240d-f0bc-42ee-bf11-26a03e34ae86`）在 `ehentai-toplist-archive.com` 接收 100% 流量。公开 `/BUILD_ID` 与本次构建 `9a7Q5hlCA6Iu4UCOQ6a-h` 一致。D1 和静态资源绑定与 v81 相同。只发布 Web，未修改生产 D1。

- [API 目录](https://ehentai-toplist-archive.com/.well-known/api-catalog) 的 GET 和 HEAD、根路径和双语页面的 HTTP 发现链接通过。[OpenAPI](https://ehentai-toplist-archive.com/openapi.json) 和 [llms.txt](https://ehentai-toplist-archive.com/llms.txt) 与构建产物逐字节一致，说明中的 12 个链接均可访问。
- 2026-12-24 的四个周期各收录 1,000 条。日榜发布前后的全部精简条目逐项一致，完整视图的五个共有字段也相同。中英文候选分别有 2,843 和 2,841 个标签，与整榜提取结果一致。Ajv 校验 36 个线上 API 响应，含 15 个预期的 400，覆盖旧 ID 参数、旧续页链接、重复参数和非法转义。
- 该日榜中文候选实际使用 `l:汉语`。用[含英文逗号的组合查询](https://ehentai-toplist-archive.com/api/v1/toplist?list_date=2026-12-24&period_type=day&locale=zh&gallery_type=Manga,Doujinshi&tag=p%3AWake%20Up%2C%20Girls%21,l%3A%E6%B1%89%E8%AF%AD&tag_mode=or&view=full&limit=70)沿 `next` 读完三页，167 条结果与整榜按相同条件筛选的结果逐项一致。该榜没有含英文逗号的真实候选，线上验证了参数边界和跨页保留。含逗号译名的实际命中与残片排除由隔离样本验证。
- Chromium 在 1440 和 390 像素宽度下核对中英文第二页、切换周期及空榜，未出现应用脚本错误或额外的榜单 API 请求。拦截图片和外站请求，包括统计脚本。

## 验收清单

- [x] [参数测试](../apps/web/test/toplist-params.test.mjs)覆盖四周期、归档首日、闰日、跨 UTC 零点和跨年。两个接口都拒绝未知参数、无效日期和周期。数字只接受十进制正安全整数。
- [x] [榜单回归测试](../apps/web/test/toplist-expansion.test.mjs)覆盖上述流程及英文逗号后有无空格、中文逗号、`%2B`、`%26`、`%252C`、中文、缺译、缺详情、失效链接、零分和未知分。合法空榜、无匹配和空页均返回 200，查询失败返回 500 且不泄露内部错误。
- [x] [缓存测试](../apps/web/test/toplist-cache.test.mjs)验证两个操作与首页按日期和周期复用同一份非空整榜缓存，保留 6 小时有效期。语言、筛选、字段选择和分页在读取整榜后处理。空榜和错误不缓存，缓存记录结构变化时隔离旧版本。
- [x] 更新唯一的 [OpenAPI YAML](toplist.openapi.yaml)，用[生成脚本](../apps/web/scripts/openapi.mjs)和[规范测试](../apps/web/test/toplist-openapi.test.mjs)校验两条路径、三个状态码、精简和完整响应、请求与响应示例。通过实际路由测试核对编码顺序、字段数和分页，避免只验证 JSON 结构。
- [x] 同步 [`llms.txt`](../apps/web/public/llms.txt)、[API 目录](../apps/web/src/app/.well-known/api-catalog/route.ts)、[HTTP 响应头](../apps/web/next.config.ts)、[页面发现链接](../apps/web/src/lib/toplist-links.ts)和[发现测试](../apps/web/test/toplist-discovery.test.mjs)。更新[现行接口说明](agent-readiness.md#榜单-api-范围设计)及核对两条路径的验收命令。页面的同榜 JSON 仍指向主查询。
- [x] 在隔离的本地环境跑通真实请求和 `next` 链接，核对 OpenNext 路由收到的原始查询串。浏览器与 API 使用同一批样本，按相同条件核对候选、命中 ID、原始名次和资料。Web 开发配置启用了远程 D1，模拟数据只写本地测试库。

实施后在仓库根目录执行以下检查。最后一条命令生成可在浏览器中打开的本地 API 手册，便于逐项核对入参和响应。生成的 JSON 和 HTML 不提交。

```sh
pnpm nx test web
pnpm nx lint web
pnpm nx typecheck web
pnpm nx build web
git diff --check
REDOCLY_TELEMETRY=off pnpm --dir apps/web exec redocly build-docs ../../docs/toplist.openapi.yaml --inlineBundle --output dist/toplist-api.html
```
