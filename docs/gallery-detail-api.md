# 仅用 E-Hentai gdata API 批量更新画廊详情

详情任务只调用 `gdata`，不保留 HTML 详情解析器、字段补查或失败回退。榜单仍从列表页抓取。选取、历史资料保护和失败重试以[画廊详情抓取与回填](gallery-detail-backfill.md)为准。

## 已确定的业务规则

- 接受 API 提供的标签和名称。沿用网页的命名空间顺序，原文和译文一起更新。
- 无论 `expunged` 为真、为假或未返回，都用 API 提供的有效详情更新已有字段。缺失字段保留旧值。收到非空标签时，用本次标签和对应译文替换旧的两列。
- 复查沿用 `galleries.updated_at`。成功取得整组响应后，即使某条没有可用资料，也要为它写入当天检查日期，保留旧字段。请求本身失败时沿用原日期。无需变更数据库结构。

## 迁移前实测

对照基线为 `19ec2fd`。2026-12-17 UTC 15:32–15:40，从 D1 当天检查过的记录里按分类抽取 22 条，包含 2 条缺少多项资料的历史记录。另取 [EHWiki 的两个示例](https://ehwiki.org/wiki/API)和旧版解析器注释中的一个示例。样本特意覆盖不同情况，比例不能推算到整库。

- 网页端使用现有 `ehentaiFetch` 的 Cookie 配置，从本地请求原站。提取所需页面片段，交给旧版 `handleUpdateGallery` 和内存 SQLite 回放。未经过生产 FetchProxy。匿名访问有 9 条 404，按爬虫配置复核后只有 2 条 404，以下以复核结果为准。
- API 端对同一批画廊匿名请求两次 `gdata`，均带 `namespace: 1`。两次都返回 HTTP 200，响应头为 `text/html`，正文是 JSON。25 条的 ID 和 token 全部匹配，两次所比较的字段相同。
- 用同一份 KV 翻译表，逐项比较网页解析值、原任务实际写入内存库的值和 API 按下表转换后的预期值。生产 D1 和 KV 只读。当时 API 一侧按拟定规则换算，迁移后用脱敏样例验证实际写入。

### 23 条可读取详情的画廊

| 现有字段 | API 来源与处理 | 与现有结果比较 |
| --- | --- | --- |
| `gallery_type` | `category`，沿用页面分类拼写 | 9 个分类，23/23 一致 |
| `published_time` | `posted` 按 Unix 秒转成 UTC 的 `YYYY-MM-DD HH:mm`，舍去秒 | 23/23 一致，如 `1797431077` → `2026-12-16 14:24` |
| `uploader` | `uploader`，跳过空值和放弃署名的占位文本 | 23/23 一致，未覆盖放弃署名 |
| `gallery_length` | `filecount` 严格转正整数 | 23/23 一致，如 `"38"` → `38` |
| `rating` | `rating` 转为 0～5 的有限数值，区分缺失和 0 | 23/23 一致，如 `"4.51"` → `4.51` |
| `preview_url` | `thumb`，沿用 HTTPS 和 `ehgt.org` 校验 | 23/23 链接完全一致，未下载图片 |
| `torrents_url` | 用核对过的 `gid` 和 `token` 生成原站种子页链接 | 23/23 完全一致，包括 7 条 `torrentcount = 0` |
| `tags`、`tags_zh` | `tags` 缩写命名空间后按原逻辑翻译 | 按 API 原顺序，5 条完全一致、2 条仅顺序不同、16 条集合不同 |

20 条可读取详情的 D1 样本中，有 14 条旧评分与本次 API 不同，但重新获取的网页评分都和 API 一致。直接拿历史值对比会把评分变化算成接口差异。全部 23 个可访问样本中，有 4 个的 `current_gid` 指向新版，对照时均使用请求的旧版 ID。

### 标签会影响展示和筛选

旧版解析器在每个命名空间内只取首个非空层级，依次为 `.gt`、`.gtl`、`.gtw`。[API](https://ehwiki.org/wiki/API#Gallery_Metadata_Specification) 返回标签字符串，样本中没有层级标记。23 个画廊的标签总数从 **331 个变为 513 个**，不同画廊的同名标签分别计数。

- 其中 182 个新增标签对应网页中被跳过的 `.gtl`。例如一条 38 页的画廊，同一命名空间有 1 个 `.gt` 和 22 个 `.gtl`，整条记录从 10 个标签变为 32 个。
- 还有 1 个标签由 `主名 | 别名` 变为 `主名`，改用主名后能查到中文译文。网页中有 17 个 `.gtw` 未出现在 API 中，旧解析器在这批样本中也没有选中它们。
- 按网页的命名空间顺序做稳定排序，能消除 2 条纯顺序差异。其余 16 条的中英文标签集合仍会改变，可能影响[表格的标签筛选和匹配高亮](../apps/web/src/components/data-table.tsx)。

### 2 条明确下架的画廊

两条网页均返回 404 并提示版权下架。旧版任务只写检查日期，保留历史字段。两条 API 响应却都带有元数据，且 `expunged=false`。按新规则写入会把旧页数占位值 `-1` 分别改成 66 和 30，还会写入预览图地址等资料。**单靠本次 API 返回的字段无法复现网页的下架判断。**

### 种子页链接无需补查

用通过校验且与本次请求一致的 ID 和 token 生成 `https://e-hentai.org/gallerytorrents.php?gid={gid}&t={token}`，再按[现有规则](../apps/crawler/src/schemas.ts)校验。页面入口在没有种子时也存在，因此不依赖 `torrentcount`、种子哈希或新版 ID。

只读核对 D1 的 99,371 条记录，98,984 条已有链接与上述格式逐字相同，其余 387 条为 `unavailable`。这 387 条的详情链接都通过现有格式筛选，同时缺分类、发布时间和预览图。这些记录照常参加复查。抽到的两条版权下架记录属于这一组，不能据此认定其余记录也已下架。

## API 请求与校验

旧版详情任务每小时第 15 分钟入队，每轮最多选取 100 个画廊。它逐个下载详情页，用 Cheerio 解析 HTML，正常处理一页后等待 5 秒。若 100 个画廊都处理成功，单是等待就需要 8 分 20 秒。

根据 [EHWiki 的 API 说明](https://ehwiki.org/wiki/API#Basics)，一次最多可查询 25 个画廊。无重试时，100 个画廊只需 **4 次 API 请求，详情请求数减少 96%**。[当前任务](../apps/crawler/src/update-gallery.ts)保持原调度和选取上限。每组之间等待 5 秒，4 组只需等待 15 秒。该估算不含网络和写库耗时。

### 请求格式

1. 沿用[现有队列入口](../apps/crawler/src/index.ts)和候选规则。先排除详情链接缺失、格式错误或与 ID 不匹配的记录，再从未更新或上次检查日期严格早于一个月前的画廊中取最多 100 条。保持首次更新优先，计数和取数使用同一条件。
2. 从已校验的 `https://e-hentai.org/g/{gid}/{token}/` 提取正整数 ID 和画廊 token。以画廊主键保证 ID 唯一，每组最多 25 条，不足 25 条直接发送，没有候选时不请求。链接末尾的斜杠可省略。仅接受 `https://e-hentai.org` 下与当前 ID 匹配的路径，拒绝含用户信息、额外路径、查询参数或片段的链接。
3. 通过[现有 FetchProxy 封装](../apps/crawler/src/utils.ts)的 `cfFetch` 向固定地址 `https://api.e-hentai.org/api.php` 发 JSON POST。使用 `Content-Type: application/json`。[请求实现](../apps/crawler/src/gallery-api.ts)不附带网页登录 Cookie，也不跟随重定向。
4. 顺序请求，两组之间等待 5 秒，最后一组后无需额外等待。Wiki 提到连续请求 4～5 次后通常需要等待约 5 秒，这是经验值，实际以限流响应为准。请求和正文读取共用 30 秒超时，遇到限流就停发后续请求。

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

[Zod 校验](../apps/crawler/src/schemas.ts)分为顶层、ID 和单条详情三步。先确认顶层存在 `gmetadata` 数组，再逐条解析。按 `gid` 与本组请求匹配，禁止按数组下标配对。成功项还要核对 token。先检查整组 ID，再写入有效记录。忽略未请求的 ID，请求中缺失或重复返回的 ID 只更新检查日期。

例如上面的请求先收到 `gid=102` 的错误项，再收到 `gid=101` 的有效详情。即使顺序颠倒，也能把详情写入 101，102 只更新检查日期，保留原有资料。

## 字段写入

按[字段对照表](#23-条可读取详情的画廊)将 API 数据转换为 [GalleryDetails](../apps/crawler/src/schemas.ts)。仅有 ID、token 和由两者推导的种子页链接不算有效详情。

- 有效详情只写实际取得的字段和当天 UTC 日期 `updated_at`。保留原 `gallery_id`、标题、详情链接和积分。即使 `current_gid` 不同，也不把历史记录改指向新版本。
- 复用 [publishedTimeForUpdate](../apps/crawler/src/utils.ts)，缺失值不覆盖旧值，只有日期时保留同一天已知的时分。缺图或 `unavailable` 不覆盖旧地址，尺寸继续交给[预览图任务](../apps/crawler/src/preview-assets.ts)。
- 标签沿用 `NAMESPACE_ABBREVIATIONS`，如 `artist:test` 转为 `a:test`。实测可按 `language → parody → character → group → artist → cosplayer → female → male → mixed → location → other` 稳定排序，组内保持 API 顺序。未覆盖的命名空间保留原名或既有缩写，不丢标签。
- 即使请求带有 `namespace: 1`，`gdata` 也可能返回无前缀的标签。这类标签按 `temp` 处理，例如 `new group` 和 `temp:new group` 都用 `t:new group` 查询译文并写入原文列。
- 只对[查询翻译](../apps/crawler/src/tag-translation.ts)的键去重，每次最多查 100 个。缺译文时保留原文。无标签但有有效页数时仍可成功，保留旧 `tags` 和 `tags_zh`。若 KV 查询抛错，受影响的画廊整条不写，避免新旧译文错配。
- 单条 `error`、缺项、重复 ID、token 不匹配均不能证明下架。保留该条资料，只更新检查日期，其他有效项照常写。单条写库失败独立处理，只有提交成功才计入完成数。

## 验证

[详情任务测试](../apps/crawler/test/gallery-api.test.mjs)使用模拟响应、可控时钟和内存 SQLite，覆盖批次边界、匿名请求、乱序和缺项、字段转换、占位补写、整轮无有效详情和网络异常。自动测试不连接远程 D1、KV 或原站。

在仓库根目录运行 `pnpm nx build db`、`pnpm nx test crawler`、`pnpm nx typecheck crawler`、`pnpm nx lint crawler` 和 `pnpm nx build crawler`。上线后按轮检查请求数、实际尝试数、成功数、失败数和耗时。日志不记录原始响应、真实链接、token 或 Cookie。
