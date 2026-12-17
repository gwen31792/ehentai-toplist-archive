# 用 E-Hentai gdata API 批量更新画廊详情

**待实施** · 调研日期 2026-12-17 · 代码基线 `4301242`

## 给下一次对话的任务

> 请按 `docs/gallery-detail-api.md` 实施画廊详情更新。常规更新优先使用 E-Hentai 的 `gdata` API，每组最多 25 个画廊，保留现有 HTML 解析器用于个别字段补缺和回退。先读[画廊详情抓取与回填](gallery-detail-backfill.md)，确保下架资料得到保留、单条错误不影响其他记录、首次更新失败后仍能补写。完成本地实现和离线测试。只处理详情更新，保持其他抓取任务和 Web 行为不变。

## 为什么改用 API

[现有详情任务](../apps/crawler/src/update-gallery.ts)每小时第 15 分钟入队，每轮最多选取 100 个画廊。它逐个下载详情页，用 Cheerio 解析 HTML，正常处理一页后等待 5 秒。若 100 个画廊都处理成功，单是等待就需要 8 分 20 秒。

根据 [EHWiki 的 API 说明](https://ehwiki.org/wiki/API#Basics)，一次最多可查询 25 个画廊。无重试、无网页补查时，100 个画廊只需 **4 次 API 请求，详情请求数减少 96%**。首版保持现有调度和选取上限，实际耗时和数据质量在切换前单独验证。

2026-12-17 使用 EHWiki 的两个公开示例做了一次匿名批量查询。接口返回 HTTP 200 和两条记录，每条都有 13 个带分类前缀的标签。响应头是 `text/html`，正文可以解析为 JSON。匿名访问其中一个详情页返回 403，尚未验证同一画廊在网页和 API 中的标签、评分和下架状态是否完全一致。

## 一轮更新怎样执行

1. 沿用[现有队列入口](../apps/crawler/src/index.ts)和候选规则。先排除详情链接缺失、格式错误或与 ID 不匹配的记录，再从未更新或上次检查日期严格早于一个月前的画廊中取最多 100 条。保持首次更新优先，计数和取数使用同一条件。
2. 从已校验的 `https://e-hentai.org/g/{gid}/{token}/` 提取正整数 ID 和画廊 token。按 ID 去重后每 25 条分一组，不足 25 条直接发送，没有候选时不请求。链接末尾的斜杠可省略。仅接受 `https://e-hentai.org` 下与当前 ID 匹配的路径，拒绝含用户信息、额外路径、查询参数或片段的链接。
3. 通过[现有 FetchProxy 封装](../apps/crawler/src/utils.ts)的 `cfFetch` 向固定地址 `https://api.e-hentai.org/api.php` 发 JSON POST。使用 `Content-Type: application/json`。样例已验证匿名查询可用，API 请求不附带网页登录 Cookie，避免直接复用会自动加 Cookie 的 `ehentaiFetch`。
4. 顺序请求，建议首版在两组之间等待 5 秒，最后一组后无需额外等待。Wiki 提到连续请求 4～5 次后通常需要等待约 5 秒，这是经验值，实际以限流响应为准。设置请求和读取正文的超时，遇到限流就停发后续请求。

以下为[请求格式](https://ehwiki.org/wiki/API#Gallery_Metadata)示例，ID 和 token 均为虚构测试值。

```json
{
  "method": "gdata",
  "gidlist": [
    [101, "0123456789"],
    [102, "abcdef0123"]
  ],
  "namespace": 1
}
```

### 解析响应

先检查 HTTP 状态和临时封禁提示，再尝试解析正文。即使响应头写着 `text/html`，只要正文是有效的 JSON 且结构正确，仍可继续。真正的 HTML 错误页、空正文和顶层错误对象都不能当作成功返回。

在 [schemas.ts](../apps/crawler/src/schemas.ts) 中为 API 定义独立的 Zod 校验。先确认顶层存在 `gmetadata` 数组，再逐条解析。按 `gid` 与本组请求匹配，禁止按数组下标配对。成功项还要核对 token。先检查整组 ID，再写入有效记录。忽略未请求的 ID，缺失或重复的 ID 单独报错。

例如上面的请求先收到 `gid=102` 的错误项，再收到 `gid=101` 的有效详情。即使顺序颠倒，也应只更新 101，保留 102 的原有资料。

## 字段映射

沿用 [GalleryDetails](../apps/crawler/src/types.ts) 作为 API 和 HTML 两种来源的共同输出，复用校验、翻译和写入逻辑。[EHWiki 字段定义](https://ehwiki.org/wiki/API#Gallery_Metadata_Specification)与实测返回共同支持以下映射。

| 现有字段 | API 来源 | 写入规则 |
| --- | --- | --- |
| `gallery_type` | `category` | 核对 API 与页面分类拼写，归一到现有筛选值。 |
| `published_time` | `posted` | 按 Unix 秒转换为 UTC 的 `YYYY-MM-DD HH:mm`，复用 `publishedTimeForUpdate` 保留时间精度。 |
| `uploader` | `uploader` | 跳过空值和已放弃署名的占位文本，保留原有资料。 |
| `gallery_length` | `filecount` | 源值可能是字符串，严格转为正整数。 |
| `rating` | `rating` | 严格转为 0～5 的有限数值，区分缺失和有效的 0。 |
| `tags`、`tags_zh` | `tags` | 请求带 `namespace: 1`，沿用 `NAMESPACE_ABBREVIATIONS` 缩写前缀，如 `artist:test` 转为 `a:test`。按组去重后[批量读取翻译](../apps/crawler/src/tag-translation.ts)，再分别生成每个画廊的原文和中文标签。 |
| `preview_url` | `thumb` | 沿用 HTTPS 和 `ehgt.org` 校验。缺图保留有效旧地址，尺寸仍交给[预览图任务](../apps/crawler/src/preview-assets.ts)。 |
| `torrents_url` | 无直接对应字段 | `torrents` 和 `torrentcount` 提供种子信息。优先保留已有的原站种子页链接，不拿文件哈希拼接页面地址。 |

**八类详情字段中有七类可直接映射。** [现有抓取逻辑](../apps/crawler/src/crawl-toplist.ts)已能从列表页提取种子页链接。只有确认存在种子、缺少有效链接且确有展示需求时，才对该画廊单独补查 HTML。仅补查校验通过的原站详情链接，补查结果只填缺失字段。种子页链接需满足现有校验规则且 `gid` 与当前画廊一致。没有种子、已有链接或 API 正在限流时跳过补查。

保留当前 `gallery_id`、标题和原始详情链接。即使返回了不同的 `current_gid`，也不自动把历史记录指向新版本。首版不新增日文标题、文件大小、版本关系等字段。

## 失败处理与历史资料保护

`updated_at` 决定下次复查时间，也会影响[列表页能否补写资料](../apps/crawler/src/crawl-toplist.ts#L250)。首次抓取失败时误写日期，可能让后续任务无法补齐缺失信息。不要仅凭 HTTP 200 或有一个 `gid` 就认定详情有效。

| 情况 | 建议处理 |
| --- | --- |
| 返回有效详情 | 只写入通过校验的字段，与 UTC 当天的 `updated_at` 一起提交。没有标签但有有效页数等资料时仍可成功。 |
| 缺少可选字段 | 不用空值覆盖旧资料。缺标签时保留原文和译文。翻译失败时将两者一起保留，安排重试，避免新原文与旧译文混用。 |
| 单条 `error`、无效 token、漏项或整条详情无有效内容 | 保留原资料，不推进该条的 `updated_at`，其他有效项照常写入。错误 token 不能证明画廊已下架。 |
| `expunged` 为真 | 保留历史资料，单独计数。首版将其视为待核实，延后复查，不做删除或版本替换。 |
| 单个详情页明确返回 404、410 或 `Gallery not found.` | 沿用现有处理，只记录检查日期，避免每小时重复访问。API 地址整体返回 404 时不得把整组画廊判为下架。 |
| 超时、5xx 或不可解析的响应 | 这一组保留待更新状态，有限重试。已成功的组不重跑。 |
| 429、明确拒绝访问或临时封禁 | 终止本轮，尊重 `Retry-After` 和临时封禁提示。451 且 trace 为 GB 时沿用 `AbortCrawlError`。禁止把失败的 API 批次立即展开成大量 HTML 请求。 |

单条写库失败也要单独计数，只有提交成功的记录才能算作完成。若网页补查仅为补齐种子链接，补查失败不应撤销已经验证的 API 详情或把画廊判为下架。

[现有队列入口](../apps/crawler/src/index.ts)会捕获异常后确认消息，不能假设抛出异常就会自动重新投递。建议单条失败时记录独立的下次允许尝试时间，候选查询在计数和截取前排除冷却中的记录。这样既保留首次失败记录的 `updated_at = NULL`，也能让排在它们后面的画廊获得更新机会。整组限流时冷却应覆盖后续定时触发，不能只在当前调用内等待。

## 验证与切换

沿用 [gallery.test.mjs](../apps/crawler/test/gallery.test.mjs) 的内存 SQLite 和模拟网络，补充 [schemas.test.mjs](../apps/crawler/test/schemas.test.mjs) 的字段测试。自动测试不访问真实站点或远程 D1。

- [ ] 无重试、无网页补查时，0、1、25、26、100 个有效画廊分别发出 0、1、1、2、4 次 API 请求。核对固定目标、POST 正文、命名空间和无 Cookie。
- [ ] 覆盖乱序、重复、漏项、外来 ID、错误 token 和部分成功。确认合法记录写入正确画廊。
- [ ] 覆盖响应头为 HTML 的有效 JSON、真正的 HTML 错误页、限流和封禁。确认停止后没有批量网页回退。
- [ ] 覆盖时间戳、数字字符串、空标签、命名空间、翻译失败、缺图和种子链接保留。确认不同版本 ID 不会串写。
- [ ] 覆盖首次失败后再次补写、旧画廊下架、连续失败及下一轮候选选择。模拟前 100 条持续失败，验证第 101 条在下一轮有机会更新。

在仓库根目录运行 `pnpm nx test crawler`、`pnpm nx typecheck crawler`、`pnpm nx lint crawler` 和 `pnpm nx build crawler`。

上线前先选少量允许访问的样本，保留原有写入来源，只对比 API 结果。比较归一化后的标签集合、分类、发布时间、评分和预览图，重点检查弱标签、无标签、已更新版本和不可用画廊。按轮记录请求数、成功数、失败类别、网页补查数和耗时，不记录完整链接、token、Cookie 或原始响应。

确认差异可解释后再让 API 承担常规更新。若出现系统性差异，暂停 API 写入并恢复原有 HTML 更新路径，保留已存资料。限流或封禁期间继续遵守冷却约束。
