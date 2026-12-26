# 框架复用与手写代码精简计划

**第一项已发布并通过生产验收。** Crawler 使用 GitHub 固定地址匿名下载标签翻译，临时下载失败时由现有队列延迟重试一次。无需个人访问令牌（PAT）、新队列、额外定时任务或重试库。

**第二项已发布并通过生产验收。** Web 的语言检测和重定向统一由 next-intl 处理。

**第三项已发布并核对生产版本。** Crawler 不再用旧预览图的探测结果覆盖新图尺寸。

2026-12-26 审查，代码基线 `d53feda`。以下记录审查结论、实施进度和验收方法。新对话可以直接指定其中一项。先核对当前实现，完成后在这里勾选进度，记录验证结果及未覆盖的场景。

- [x] [第一项　简化标签翻译下载](#简化标签翻译下载)
- [x] [第二项　统一语言路由](#统一语言路由)
- [x] [第三项　防止旧预览图覆盖新尺寸](#防止旧预览图覆盖新尺寸)
- [ ] [第四项　集中管理表格偏好](#集中管理表格偏好)

四项可以独立实施，均可沿用现有依赖。第四项已有本地复现，先补回归测试。其余候选见[后续评估](#后续评估)。

**取舍原则**　先查平台、框架和已安装依赖提供的公开接口，再考虑维护活跃的成熟库。只写必要的业务适配。若现成方案会改变业务行为、增加部署负担，或比现有实现更难验证，保留项目代码并说明原因。例如 [Sitemap](agent-readiness.md#站点地图更新方式) 由 Next.js 生成 XML 和路由，项目负责判断哪些归档已经开放且非空。

## 简化标签翻译下载

### 下载路径

[定时任务](../apps/crawler/README.md#定时任务)每周日 UTC 13:00（北京时间 21:00）向通用队列 `QUEUE` 投递 `crawl-tags-translation`。[Cloudflare 的星期编号从周日开始](https://developers.cloudflare.com/workers/configuration/cron-triggers/#supported-cron-expressions)，原排期为 `0 13 * * 1`。[下载函数](../apps/crawler/src/crawl-tags-translation.ts)通过 [GitHub 最新附件链接](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases)获取 `db.text.json`。上游发布新版本后，下载地址保持不变。

```text
https://github.com/EhTagTranslation/Database/releases/latest/download/db.text.json
```

审查时本地匿名请求经过两次重定向，先到带版本号的同名附件，再到文件服务器，最终返回 200。正文通过现有 `tagDbSchema` 校验。固定地址省去了 `api.github.com` 查询，不消耗[匿名 REST API 每个 IP 每小时 60 次的配额](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)。这次验证只说明当时的文件可用，无法保证生产 Worker 永远不会遇到限流、超时或上游故障。

- `fetchTagsTranslationDb` 只发起一次匿名 `fetch`，自动跟随重定向，不发送 `Authorization` 或 Cookie。请求和读取正文共用 30 秒超时。
- 已从 [Crawler 配置](../apps/crawler/cloudflare.config.ts)移除 `GITHUB_PAT`，保留 Cloudflare KV 写入凭据。下载不再查询 Release API，无关附件的元数据也不会阻止同步。
- [文件校验](../apps/crawler/src/schemas.ts)沿用 `tagDbSchema`，出错时保留字段路径。校验通过后排除 `rows`，按命名空间生成缩写，跳过译文冲突的键，只将变化的译文写入 KV。下载或校验失败时不访问 KV。

### 只重试临时下载失败

这次只在[队列入口](../apps/crawler/src/index.ts)的翻译消息分支新增[单条消息的延迟重试](https://developers.cloudflare.com/queues/configuration/batching-retries/)。原有 cron、通用队列配置和独立榜单队列 `TOPLIST_QUEUE` 保持不变。

| 结果 | 当前消息如何处理 |
| --- | --- |
| 下载、校验和同步成功 | 确认一次 |
| 首次下载遇到网络中断、超时、HTTP 429 或 5xx | 仅在 `message.attempts === 1` 时调用 `message.retry({ delaySeconds })`，随后 `continue`，跳过末尾的确认，继续处理同批其他消息 |
| 第二次下载仍失败，或收到 404 等非临时错误、JSON 损坏、Zod 校验失败 | 记录原因并确认，等待下次例行同步 |
| KV 读取或写入失败 | 保留现有错误处理，不按下载失败重投。批量写入可能已部分完成 |

[投递次数从 1 开始](https://developers.cloudflare.com/queues/configuration/javascript-apis/)。只在原消息上申请一次重试，避免重新 `send` 重置次数或对整批调用 `retryAll()`。

**默认等待 5 分钟。** [`Retry-After`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Retry-After) 缺失或无效时用默认值。有效时按秒数或 [HTTP 日期](https://www.rfc-editor.org/rfc/rfc9110.html#section-5.6.7)计算剩余秒数，向上取整，与默认值取较大者。若超过[平台单次延迟上限 24 小时](https://developers.cloudflare.com/queues/platform/limits/)，记录原因并结束本轮，不提前重试。这个间隔只适用于 GitHub 下载，不改变榜单限流后的冷却规则。

### 验收记录（2026-12-26）

- **本地测试**　Crawler 的 134 个测试全部通过，lint、类型检查、构建、全仓格式检查和 `git diff --check` 均通过。[翻译任务测试](../apps/crawler/test/crawl-tags-translation.test.mjs)从 `worker.queue()` 验证匿名下载、差量写入、网络中断、请求和正文超时、429、503、两种等待时间格式及延迟上限。404、损坏的 JSON 和 `data[0].data.one.name` 类型错误均未访问 KV，KV 读写失败未触发重投。[其他 URL 校验测试](../apps/crawler/test/schemas.test.mjs)仍通过。
- **公开附件**　本地调用下载函数，匿名获取的文件通过校验，共得到 45,263 个不同的翻译键。此项检查未连接 KV。
- **离线预览**　Miniflare 加载构建产物，模拟外部响应、队列和 KV。首次 429 仅重投当前消息，第二次失败和损坏的 JSON 均直接确认。503 后重试成功只写入变化的译文，同批后续消息均正常确认。
- **生产执行（北京时间）**　18:46 未见触发。重新排期后，v103 于 19:05:21 触发，19:07:27 同步完成。45,263 个键中 45,238 个未变，25 个写入成功。此前缺失的 10 个抽样键均已回读，译文与上游一致。未触发重试。
- **恢复排期**　v104 已恢复原周排期，承接 100% 流量。线上代码与本地构建一致，两个队列均无积压。线上 `GITHUB_PAT` 密钥保留，代码不再读取。

## 统一语言路由

[语言代理](../apps/web/src/proxy.ts)统一使用 [next-intl 中间件](https://next-intl.dev/docs/routing/middleware)选择语言。显式路径优先，其次是有效的 `NEXT_LOCALE`、按权重匹配的 `Accept-Language`，最后回退到英文。根路径的 307 重定向保留完整查询串。已删除手动解析请求头的根页面。

[路由配置](../apps/web/src/i18n/routing.ts)保留 `alternateLinks: false`，代理继续追加[发现链接](../apps/web/src/lib/toplist-links.ts)。[语言布局](../apps/web/src/app/%5Blocale%5D/layout.tsx)检查语言是否合法，调用 `setRequestLocale` 后，服务端的 `NextIntlClientProvider` 直接[继承请求配置](https://next-intl.dev/docs/usage/configuration#nextintlclientprovider)。

[语言选择器](../apps/web/src/components/language-selector.tsx)通过本地化导航切换语言并保留完整查询串。[`localeCookie`](https://next-intl.dev/docs/routing/configuration#localecookie) 将有效期设为一年。浏览器首选语言与页面一致时，next-intl 可能不写 Cookie。选择器只在 Cookie 缺失或与当前语言不符时补写，并独立尝试将偏好存入 `localStorage` 的 `preferred-language`。

### 语言路由验收（2026-12-26）

- **自动检查**　Web 47 项测试、lint、类型检查、生产构建、全仓格式检查和 `git diff --check` 通过。[发现入口测试](../apps/web/test/toplist-discovery.test.mjs)覆盖代理匹配范围、`Location`、`Link` 和 Cookie 有效期。
- **本地 OpenNext 预览**　关闭远程绑定，使用 45 条模拟记录。删除根页面后，17 个 HTTP 请求均符合预期。无 Cookie 且 `Accept-Language: zh;q=0.2,en;q=0.9` 时，根路径跳到英文。设置 `NEXT_LOCALE=zh` 后优先中文，显式访问 `/en` 仍显示英文。
- **[发现规则](agent-readiness.md#让助手从首页找到历史榜单)**　根路径 307 保留查询说明，整榜 canonical 和 hreflang 排除页码，JSON 链接指向同榜。关于页无榜单 JSON 链接，API、`llms.txt`、`robots.txt`、`sitemap.xml` 和 `favicon.ico` 均未发生语言跳转。
- **Chrome**　6 组中英文往返和刷新检查通过，覆盖首次补写、已有 Cookie、禁用存储、拒绝写入、重复及编码参数和关于页。根路径跳转和手动切换均保留 `?date=2024-02-29&period_type=year&page=2`，显示第 21–40 名。英文榜单在 1280×900 下的截图与修改前一致。
- **生产发布**　北京时间 19:35，Web v79（`a24d452b-22c6-4c54-8c44-08c55be4a73b`）承接 100% 流量，DB 和 ASSETS 绑定不变。12 项 HTTP 检查通过，中英文榜单和关于页的 `BUILD_ID` 与本次构建一致。
- **线上 Chrome**　正常及禁用 `localStorage` 两种情况下，中英文往返切换和刷新均保留 2024-02-29 年榜第 2 页，排名和画廊 ID 与 API 的第 21–40 条一致，语言 Cookie 有效期为一年。验收时屏蔽了图片和站外请求。OpenNext 构建仍提示 Node.js 中间件支持处于实验阶段。

## 防止旧预览图覆盖新尺寸

[预览图同步](../apps/crawler/src/preview-assets.ts)在请求前核对画廊 ID 和预览图地址，任务已过期时直接返回 `stale-url`。写入时用 [Drizzle 的 `INSERT … SELECT`](https://orm.drizzle.team/docs/insert) 在同一条 SQL 中再次核对 `galleries.preview_url`。请求期间换图或删除画廊后，旧任务既不能插入缓存，也不能更新已有记录。

探测成功、探测失败和地址无效三种情况共用同一条[写入或更新语句](https://orm.drizzle.team/docs/guides/upsert)。只有 [`RETURNING`](https://www.sqlite.org/lang_returning.html) 返回画廊 ID 时才计入续跑进度。当前地址探测失败或无效时，分别记为 `failed` 或 `skipped`，清空旧尺寸，地址变化后再同步。

### 预览图验收（2026-12-26）

- **回归测试**　[回归用例](../apps/crawler/test/gallery.test.mjs)在[内存 SQLite 测试环境](../apps/crawler/test/gallery-fixture.mjs)中复现了旧任务清空新图尺寸的问题。修复后，`old.webp` 不触发请求，`new.webp` 的 200×300 尺寸、状态和更新时间保持不变，待同步列表仍为空。另覆盖了首次写入、请求中途换图、画廊删除和无效地址在写入前被替换。
- **调度**　[调度测试](../apps/crawler/test/gallery-schedule.test.mjs)确认每批 20 条、并发 3，每小时第 25 分钟停止领取新任务。满批时至少写入一条记录，且延迟 60 秒后仍早于截止时间，才会续跑。
- **自动检查**　Crawler 的 143 项测试、lint、类型检查、构建、全仓格式检查和 `git diff --check` 均通过。
- **离线预览**　Miniflare 加载构建产物，使用本地 D1、模拟队列和图片响应。8 条混合任务中，2 条成功、1 条失败、1 条无效地址已写入，4 条过期任务未写入。另一批 20 条任务全部在请求期间换图，新缓存均保留，未发送续跑消息，再次扫描为空。未连接生产资源。
- **生产发布**　北京时间 21:05:46，Crawler v105（`a1b4e4f7-c0d9-4a21-8299-991f6b8abc9b`）承接 100% 流量。线上代码与本地构建逐字节一致，绑定、四项定时任务和两个队列的消费者均未变，回查时两队列均无积压。未手动触发抓取，换图场景仅在本地验证。

## 集中管理表格偏好

[表格 Store](../apps/web/src/lib/stores/table-store.ts)的 8 个设置方法分别写 Cookie，[DataTable](../apps/web/src/components/data-table.tsx)再逐项决定使用服务端还是客户端的值。为保证禁用存储时仍能切换语言，第二项已为第一种情况添加空存储回退和[回归测试](../apps/web/test/toplist-expansion.test.mjs)。后续重构需保留这项行为。

| 模拟条件 | 审查时的行为 | 验收结果 |
| --- | --- | --- |
| 访问 `localStorage` 时抛出异常 | `persist` 不可用，读取 `hasHydrated()` 报错 | 首屏按 Cookie 或默认值显示，本次会话仍可操作 |
| Cookie 保存每页 10 条，`data-table-store` 是损坏的 JSON | 恢复标记一直为假，改为 100 条后页面仍用 10 条 | 保留初始 10 条，手动改为 100 条立即生效 |

- 参考 [Zustand 的 Next.js 指南](https://zustand.docs.pmnd.rs/learn/guides/nextjs)，在服务端按请求用 Cookie 初始化，浏览器端在切榜会重建的表格上层持有 Store。服务端和客户端首屏用同一份初值，避免不同请求共享偏好。
- 沿用 [`persist`](https://zustand.docs.pmnd.rs/reference/middlewares/persist) 和[字段归一化](../apps/web/src/lib/table-preferences.ts)。挂载后按字段优先读取有效本地值，缺失时沿用 Cookie，再回退到默认值。读取、解析或写入失败时也要完成初始化，不能让首屏值一直盖住后续操作。
- 用[选择性订阅](https://zustand.docs.pmnd.rs/reference/middlewares/subscribe-with-selector)或等价的单一入口同步 Cookie。仅同步需要持久化的偏好，恢复后补齐缺失 Cookie，避免每次会话筛选都重写偏好。筛选集合、快捷分类和当前页码不写入偏好。

**验收**　扩展[表格测试](../apps/web/test/toplist-expansion.test.mjs)。覆盖仅 Cookie、仅本地存储、部分字段冲突、两者均缺失、存储禁用及损坏。保留 `data-table-preferences` 和 `data-table-store` 的兼容性，旧页长 10 仍有效，未设置时默认 20。按[历史榜单访问规则](toplist-operations.md#历史榜单访问规则)检查六种布局、列宽、隐藏列、跨榜筛选、切换语言和前进后退。恢复偏好前不能提前清掉有效的 URL 页码。

## 后续评估

这些项目暂未决定迁移。先衡量能减少的代码、依赖和测试维护成本。

| 候选 | 可复用的能力与限制 |
| --- | --- |
| 封面预加载 | 比较 [Archive 的隐藏图片](../apps/web/src/components/data-table.tsx)和[手动创建 Image](../apps/web/src/components/image-with-skeleton.tsx)，评估 [Next.js getImageProps](https://nextjs.org/docs/app/api-reference/components/image#getimageprops) 配合 [React preload](https://react.dev/reference/react-dom/preload)。保留[相邻封面策略](../apps/web/src/components/gallery-layouts.tsx)，停留 100 毫秒后才低优先级加载本页前后各一张，测量实际请求数。 |
| 重试回执通信 | [榜单任务](../apps/crawler/src/toplist-queue.ts)可用 [Durable Objects RPC](https://developers.cloudflare.com/durable-objects/best-practices/create-durable-object-stubs-and-send-requests/)替代内部回执的虚拟 URL 和 JSON。保留认领校验、跨日冷却及外部请求代理，先评估现有 Node 测试如何加载运行时基类。 |
| Web 集成测试 | 用 [Playwright](https://nextjs.org/docs/app/guides/testing/playwright) 验证真实路由、无脚本发现入口、切语言和分页，减少对 Next.js 内部路径和模块加载拦截的依赖。保留快速的纯函数和 SQL 测试。 |
| Crawler 集成测试 | 评估 [Cloudflare Vitest 测试接口](https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/)替代部分手写绑定。保留[队列测试](../apps/crawler/test/toplist-queue.test.mjs)中的虚拟时钟、重复投递和写入成功但响应丢失等场景。 |
| 周期选择器 | [TypeSelect](../apps/web/src/components/type-select.tsx)可直接遍历[共享周期常量](../packages/db/src/period-type.ts)，结合 [next-intl 类型支持](https://next-intl.dev/docs/workflows/typescript)减少映射。确保中英文任一语言缺少周期键时仍能发现。 |

## 保留现状

- **标签筛选**　[当前 AND 规则](../apps/web/src/lib/table-filters.ts)要求该行所有标签均在选中集合内。实测选中 A、B 时，项目会保留仅含 A 的行，TanStack 的 `arrIncludesAll` 会排除它。仍需区分默认全选、主动清空和跨榜保留。
- **分页与主题**　[页码同步](../apps/web/src/lib/table-pagination.ts)已使用 [Next.js 支持的 History API](https://nextjs.org/docs/app/getting-started/linking-and-navigating#native-history-api)，翻页不重新查榜。[主题偏好](../apps/web/src/lib/stores/theme-store.ts)与 CSS 配合，保留首屏配色和旧偏好迁移。
- **两类缓存**　[榜单缓存](../apps/web/src/lib/toplist-data.ts)只共享非空历史查询结果，保留 6 小时有效期和失败回退。[图片 Worker](../apps/web/custom-worker.ts)提供 30 天缓存，[OpenNext](https://opennext.js.org/cloudflare/howtos/image) 当前不支持通过 `minimumCacheTTL` 等价替换。
- **榜单调度**　沿用[四榜采集规则](toplist-operations.md)。通用重试无法独自保证冻结排期、跨日冷却、重复投递保护和排名与进度一并提交。翻译任务的重试不得改变这些规则。

## 实施后检查

在仓库根目录按变更范围执行。第一、三项检查 Crawler，第二、四项检查 Web。

```sh
pnpm nx test crawler
pnpm nx lint crawler
pnpm nx typecheck crawler
pnpm nx build crawler

pnpm nx test web
pnpm nx lint web
pnpm nx typecheck web
pnpm nx build web

git diff --check
```

测试使用内存数据库和模拟外部响应。两个项目的开发配置都可能连接远程 D1，预览前核对实际绑定，不通过真实队列或生产 KV 验证失败重试。记录本地测试、预览和线上验证各自完成的范围。代码实施与生产发布、线上密钥清理分开处理。
