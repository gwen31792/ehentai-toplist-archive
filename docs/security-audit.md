# 榜单归档项目安全审计与加固交接

2026-12-28 · `main` · `48bb86c` → `92659ab` · 19 个提交，涉及 79 个文件

**本次审计未发现可确认的 SQL 注入、直接 XSS 或通过公开业务接口越权写库的路径。** 新增标签候选接口存在重复计算。SSH 目录挂载、图片请求策略和 3 条高危依赖公告在更新前已经存在。

**已移除 Web 开发容器的 SSH 目录挂载，已有容器需重建才能生效。** 爬虫已改用 parse5，原有 3 条高危依赖公告均已消除。下载统计与日志告警已加入，尚未限制读取量。以下优先级根据项目实际使用场景给出，与依赖公告的严重程度分开判断。

## 新对话接手清单

| 建议优先级 | 事项 | 验收重点 |
| --- | --- | --- |
| 高，已修复 | 移除开发容器的 SSH 目录挂载 | 重建后以 `node` 用户运行，不挂载宿主机密钥目录，Git 操作仍可用 |
| 高，已加统计与告警 | 根据采样结果评估爬虫读取上限和超时 | 正常采集结果不变，异常响应按既有规则结束或重试，不写入残缺数据 |
| 中，已修复 | 收紧 Web 和爬虫图片请求范围 | 默认端口与跳转策略生效，合法封面可用，图片请求不带登录 Cookie |
| 中 | 复用标签候选集合 | 同榜同语言连续翻页不重复提取整榜标签，不同语言和搜索词的结果正确 |
| 中 | 隔离开发 D1、导出文件和诊断日志 | 本地默认不写生产库，导出文件不会误提交，日志不含完整来源地址 |
| 低 | 核对响应头，明确客户端字段范围，标注外部文本来源 | 检查实际响应、客户端字段集合和机器可读文档 |

接手时先对比当前分支与 `92659ab`，核实哪些项仍然存在，再按新对话指定的范围处理。保留公开访问和批量下载能力，不引入登录、API Key 或 LLM 专属限额。开发环境可能连接生产 D1，回归优先使用本地测试和模拟网络。本次审计不包含部署、生产写入或凭据变更。

## 新功能核查

| 范围 | 核查结果 | 代码依据 |
| --- | --- | --- |
| 榜单、候选和 Markdown | 年份只能映射到预声明的表。日期和周期用参数绑定，分类、标签、搜索、名次和分页均在查询后处理。 | [参数校验](../apps/web/src/lib/toplist-query.ts#L43) · [年度表](../packages/db/src/schema/toplist-items.ts#L52) · [查询](../apps/web/src/lib/toplist-data.ts#L104) |
| 动态站点地图和爬虫写入 | 站点地图按固定年份集合构造 SQL，日期来自服务端。写入使用 Drizzle 的结构化操作和参数化模板。离线迁移只接受匹配四位年份的本地分区名。 | [站点地图](../apps/web/src/lib/toplist-data.ts#L72) · [榜单写入](../apps/crawler/src/toplist-storage.ts#L125) · [迁移](../packages/db/sql/migrate-toplist.mjs#L10) |
| 页面与 Markdown | 标题、标签通过 React 文本节点展示。Markdown 转义换行、表格、链接和 HTML 语法，响应类型为 `text/markdown`。未发现直接执行外部 HTML 的路径。 | [标签](../apps/web/src/components/gallery-tags.tsx#L10) · [转义](../apps/web/src/lib/toplist-markdown.ts#L16) · [测试](../apps/web/test/toplist-markdown.test.mjs#L112) |
| 完整视图、链接和缓存 | JSON 明确选取 5 或 18 个字段，错误响应隐藏内部异常。日期和周期确定整榜缓存键，不混入 Cookie。Markdown 直链禁用存储，协商响应保留 `Vary: Accept`。 | [字段](../apps/web/src/lib/toplist-item.ts#L5) · [链接](../apps/web/src/lib/gallery-url.ts#L21) · [缓存](../apps/web/src/lib/toplist-data.ts#L41) · [协商](../apps/web/src/lib/toplist-negotiation.ts#L82) |
| 写权限与凭据 | Web 榜单路由只读，爬虫的普通 HTTP 入口返回 403。采集写入由后台任务处理。翻译下载已改为匿名，携带 Cookie 的榜单请求禁用自动跳转。 | [爬虫入口](../apps/crawler/src/index.ts#L20) · [翻译下载](../apps/crawler/src/crawl-tags-translation.ts#L57) · [榜单请求](../apps/crawler/src/crawl-toplist.ts#L222) |

后续若把筛选下推到 D1，仍要绑定参数值，并用固定映射选择列名和排序方向。[D1 参数绑定](https://developers.cloudflare.com/d1/worker-api/prepared-statements/)

## 建议按以下顺序加固

### 1. 移除开发容器的 SSH 目录挂载（已修复）

旧配置将宿主机整个 `~/.ssh` 挂到容器，容器内进程可能读写密钥和 SSH 配置。没有证据表明密钥已经泄露。[Web 开发容器](../apps/web/.devcontainer/devcontainer.json)已删除该挂载，改用[镜像中的 `node` 用户](../apps/web/.devcontainer/Dockerfile)执行 `pnpm install`，不再覆盖 Git 身份或 `origin`。

已有容器请在 VS Code 中执行 `Dev Containers: Rebuild Container`。旧版脚本设置的 [`github-gwen` 别名](../apps/web/.devcontainer/github.conf)在容器内指向 [`ssh.github.com:443`](https://docs.github.com/en/authentication/troubleshooting-ssh/using-ssh-over-the-https-port)。需要远程认证时，SSH 可使用仅加载所需密钥的 agent，HTTPS 可使用凭据助手。详见 [VS Code 凭据共享](https://code.visualstudio.com/remote/advancedcontainers/sharing-git-credentials)。

用 Dev Containers CLI 在临时仓库重建后，`docker inspect` 确认只挂载了工作区。容器内以 `node` 用户完成初始化、本地克隆和抓取，通过 HTTPS 匿名读取了 GitHub 上的 `HEAD`。用 `ssh -G` 核对了别名和端口，未使用个人密钥验证 SSH 登录。

### 2. 限制爬虫下载和解析的开销

[榜单 HTML](../apps/crawler/src/crawl-toplist.ts#L218)、[详情 JSON](../apps/crawler/src/gallery-api.ts#L101) 和[翻译文件](../apps/crawler/src/crawl-tags-translation.ts#L57)设有超时，但未限制实际读取的字节数。[预览图探测](../apps/crawler/src/preview-assets.ts#L96)还缺少独立超时。当前 [image-dimensions 2.5.0](../pnpm-lock.yaml#L5723) 的 `imageDimensionsFromStream` 在识别出尺寸前会不断拼接已读数据。异常响应可能拖慢采集或耗尽内存。同一 Cloudflare Workers 隔离实例中的请求共享 128 MB 内存。[Workers 资源限制](https://developers.cloudflare.com/workers/platform/limits/)

**当前先观察，不拦截。** 四类请求按实际读取的字节计数，详见[下载统计与告警](../apps/crawler/README.md#下载统计与告警)。2026-12-28 在本地 workerd 用 [v7.30810.1](https://github.com/EhTagTranslation/Database/releases/tag/v7.30810.1) 的 `db.text.json` 验证。原文件 4,299,768 字节，前置 3 MiB JSON 空白后为 7,445,496 字节。放大样本触发一次告警，两个样本与原读取方式返回的 45,284 个键值对逐项一致。空白填充只验证文件大小，未模拟词条数量增长。

| 翻译库本地回放，每组 3 次 | 读取和解析耗时 | 进程内存峰值增量 |
| --- | ---: | ---: |
| 原文件，直接调用 `response.json()` | 85–97 ms | 40.6–41.3 MiB |
| 原文件，开启统计 | 99–106 ms | 39.8–41.1 MiB |
| 放大样本，开启统计 | 111–124 ms | 52.6–53.2 MiB |

每次启动独立的 workerd 进程，预热后以本地文件模拟下载，运行到翻译键值对生成，不访问 KV。内存增量取处理后的进程峰值 `VmHWM` 减去请求前的 `VmRSS`，包括运行时开销，不能直接与线上单个隔离实例的 128 MB 限制比较。

[榜单解析](../apps/crawler/src/crawl-toplist.ts#L123)已直接使用 parse5，按文档顺序遍历节点，排名、画廊资料和拒绝页判断共用同一棵树。迁移前后在本地 workerd 回放 110 个模拟样例，解析结果和失败分类一致。[回归测试](../apps/crawler/test/toplist-queue.test.mjs#L1257)覆盖省略闭合标签、实体解码、模板内容和纯文本拒绝页。解析仍需读取整页并建树。

**待评估。** 收集正常样本并预留增长空间后，再决定各类读取上限和超时。若启用硬上限，超限时取消流并丢弃不完整数据。保留[采集与重试规则](toplist-operations.md#缺页与中断)，按[画廊详情抓取与回填](gallery-detail-backfill.md)检查已有资料和检查日期。

### 3. 收紧图片出站范围（已修复）

Web 和爬虫只向 `https://ehgt.org` 的默认端口请求远程封面，不跟随跳转，不发送登录 Cookie。原先只校验初始地址，跳转后可能访问其他主机。审计未证实线上存在可访问内网的 SSRF。

- [Next.js 配置](../apps/web/next.config.ts#L22)已移除本地 IP 放行，设置 `port: ''` 和 [`maximumRedirects: 0`](https://nextjs.org/docs/app/api-reference/components/image#maximumredirects)。[Web Worker](../apps/web/custom-worker.ts)在查缓存前检查图片地址，并拒绝进入 OpenNext 的 `/cdn-cgi/image/` 开发代理。[页面和预加载](../apps/web/src/lib/gallery-url.ts)跳过 [Next.js 会让浏览器直接请求的 SVG](https://nextjs.org/docs/app/api-reference/components/image#dangerouslyallowsvg)，JSON API 保留原始合法链接。
- [预览图探测](../apps/crawler/src/preview-assets.ts#L102)和[内部代理](../apps/crawler/src/index.ts#L135)均使用 [`redirect: 'manual'`](https://developers.cloudflare.com/workers/runtime-apis/request/#redirect-handling)。代理只允许榜单、预览图和地区检查使用 GET，详情接口使用 POST。仅原站 `/toplist.php` 的 GET 请求可携带 Cookie。图片跳转按探测失败处理。

用匿名 HEAD 检查仓库中的一个封面样本，直接返回 `200 image/webp`。本地 workerd 模拟上游返回 302 时，Web 返回 508，爬虫收到 302，均未请求跳转目标。正常图片第二次请求命中 30 天缓存。

2026-12-28 发布后，Web v86 和爬虫 v108 均接收 100% 流量。线上图片入口对合法封面返回 200，对非默认端口和重复的 `url` 参数返回 400。爬虫脚本与本地构建逐字节一致。只读核对时没有待同步的预览图，未手动触发抓取。

### 4. 降低新候选接口的重复计算

[候选接口](../apps/web/src/lib/toplist-api.ts#L44)在分页前[提取、去重并排序整榜标签](../apps/web/src/lib/gallery-tags.ts#L67)。本地模拟 1,000 条记录、1,001 个不同标签，整榜缓存命中时，`limit=1` 和 `limit=20` 均读取了 1,000 行标签。这 1,000 次是内存中的字段读取，未追加 D1 查询。尚无线上过载数据。

按归档日、周期、语言及整榜版本复用未筛选的候选集合，再执行搜索和分页。沿用现有空榜和错误不缓存规则。验证不同搜索词不会互相影响，更新整榜时同步失效。分页参数已要求正安全整数，主榜按实际结果切片。后续若要控制单次响应体积，应先评估兼容性并更新 OpenAPI，保留批量访问能力。

### 5. 隔离开发数据，减少意外外泄

- [Web](../apps/web/wrangler.jsonc#L18) 与 [Crawler](../apps/crawler/cloudflare.config.ts#L28) 的开发配置连接同一远程 D1。建议默认使用本地或独立测试库，显式选择远程环境。爬虫离线模式只关闭远程绑定，测试仍需模拟网络。[Cloudflare 开发绑定](https://developers.cloudflare.com/workers/local-development/bindings-per-env/)
- [生成样本的脚本](../apps/web/scripts/generate-mock.sh#L1)先导出完整远程数据库，再筛选少量数据。`dump.sql`、`1.sql`、`2.sql` 均未被 Git 忽略。本次工作树中没有这些导出文件。优先复用已有的内存测试样本，确需导出时使用仓库外的受限临时目录。
- [预览图错误日志](../apps/crawler/src/preview-assets.ts#L252)会写入完整来源地址及错误消息。建议只记录画廊 ID、状态码和错误类别。核对 KV 写入令牌的权限范围，确认旧 GitHub 令牌是否仍在使用，再清理闲置凭据。[Cloudflare 令牌权限](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/)

## 依赖审计

2026-12-28 分别对各版本的锁文件执行 `pnpm audit --prod` 和 `pnpm audit`，按 GitHub 公告 ID 去重。全量包含生产依赖，旧版一条公告可能命中多个依赖版本。公告数量不能直接推算线上可利用的漏洞数量。

| 范围 | 更新前 `48bb86c` | 更新后 `92659ab` | 改用 parse5 后 |
| --- | ---: | ---: | ---: |
| 生产依赖 | 28 | 11（3 高、8 中） | 1（中） |
| 全部依赖 | 76 | 16（3 高、12 中、1 低） | 6（5 中、1 低） |

爬虫已移除 Cheerio 1.2.0，直接依赖 [parse5 8.1.1](../pnpm-lock.yaml#L90)。锁文件中不再有 `domutils` 和 `css-what`。两次变更均未新增公告。以下记录原有 3 条高危公告及迁移前的影响。

| 公告 | 与本项目的关系 | 修复版本 |
| --- | --- | --- |
| [domutils 的节点处理](https://github.com/advisories/GHSA-42h4-gpjh-8xhf) | 旧版爬虫在外部 HTML 上使用 Cheerio 的 `.find()`，涉及该调用链，可能增加 CPU 开销。 | 3.2.2 → 4.1.0 及以上 |
| [parse5 的解析异常](https://github.com/advisories/GHSA-wp8c-jm64-5g84) | 使用了解析器，输入经 `Response.text()` 解码，解析处还有异常处理。未证实公告所述崩溃能在此路径发生。 | 7.3.0 → 8.1.1 及以上 |
| [domutils 的订阅源解析](https://github.com/advisories/GHSA-67qx-9g9r-35qr) | 未找到业务调用 `getFeed` 或 `parseFeed`。 | 3.2.2 → 4.1.0 及以上 |

迁移后唯一仍命中的生产依赖公告是 Web 的 OpenNext 工具链引入的 [Terser 公告](https://github.com/advisories/GHSA-6jpm-p5cq-9q44)。它涉及构建时的源码映射，需结合发布产物判断，未确认有源码外泄。

### 其余公告明细

下表保留 `92659ab` 的其余 13 条公告。迁移后前两行共 7 条中危公告已消除。处理依赖前先复核当前公告及上游兼容范围。

| 范围 | 依赖及版本 | 等级 | 公告 |
| --- | --- | --- | --- |
| 生产依赖 | `css-what@6.2.2` | 中 | [GHSA-2xp8-p559-r942](https://github.com/advisories/GHSA-2xp8-p559-r942)、[GHSA-4x64-245j-54h4](https://github.com/advisories/GHSA-4x64-245j-54h4)、[GHSA-9j36-46c5-8qff](https://github.com/advisories/GHSA-9j36-46c5-8qff) |
| 生产依赖 | `domutils@3.2.2` | 中 | [GHSA-5pwf-qwq7-cwxj](https://github.com/advisories/GHSA-5pwf-qwq7-cwxj)、[GHSA-f3vc-4w2g-4762](https://github.com/advisories/GHSA-f3vc-4w2g-4762)、[GHSA-pvqx-4ghw-x6gp](https://github.com/advisories/GHSA-pvqx-4ghw-x6gp)、[GHSA-qx47-vpjg-465w](https://github.com/advisories/GHSA-qx47-vpjg-465w) |
| 生产依赖 | `terser@5.46.0` | 中 | [GHSA-6jpm-p5cq-9q44](https://github.com/advisories/GHSA-6jpm-p5cq-9q44) |
| 仅开发 | `esbuild@0.18.20` | 中 | [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99) |
| 仅开发 | `glob@10.5.0` | 中 | [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) |
| 仅开发 | `minimatch@9.0.9` | 中 | [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4)、[GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) |
| 仅开发 | `minimatch@11.0.8` | 低 | [GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w) |

仅开发环境命中的 `esbuild` 来自 Drizzle Kit，`glob` 和 `minimatch` 来自 Nx 相关依赖。

## 后续防护

- 在[共享查询](../apps/web/src/lib/toplist-data.ts#L110)中显式列举要传给客户端的字段。现在排除了内部时间戳，但未来新增列可能自动进入页面数据。加一项字段集合回归测试。
- 核对线上响应头。如果边缘层未配置，建议添加 `X-Content-Type-Options: nosniff` 和适合站点的 `Referrer-Policy`。如不需要嵌入，使用 CSP 的 `frame-ancestors 'none'`。静态资源的 `_headers` 不覆盖动态 Worker 响应。[Cloudflare 响应头规则](https://developers.cloudflare.com/workers/static-assets/headers/) [Next.js 安全响应头](https://nextjs.org/docs/app/api-reference/config/next-config-js/headers)
- 在 `llms.txt` 和 OpenAPI 中说明外站标题、标签和上传者均为不可信数据，供下游助手按数据处理。Markdown 转义保护表格结构，无法消除自然语言对下游模型的影响。本站代码未发现执行模型指令的逻辑。[OWASP 间接提示注入](https://genai.owasp.org/llmrisk/llm01-prompt-injection/)

## 验证记录

审计环境为 Node.js v26.15.0、pnpm 12.5.1、Next.js 16.5.1、OpenNext Cloudflare 1.21.0。以下是 `92659ab` 的本地记录。复查时如版本变化，应重新运行测试并记录新的结果。

### 仓库测试和依赖检查

从仓库根目录运行以下命令。依赖审计会访问软件包注册表，结果可能随新公告发布而变化。

```sh
pnpm nx run-many -t test --skipNxCache --output-style=static
pnpm audit --prod --json
pnpm audit --json
```

| 项目 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: |
| Web | 89 | 0 | 0 |
| Crawler | 143 | 0 | 0 |
| DB | 4 | 0 | 0 |
| 合计 | 236 | 0 | 0 |

下列两组补充检查在审计时单独运行，没有计入 236 项仓库测试。

### SQL 参数绑定

使用[测试样本](../apps/web/test/toplist-fixture.mjs)、内存 SQLite 和模拟 D1，在 `prepare` 与 `bind` 处记录查询模板和实参。6 次同年有效请求全部返回 200，仅生成 1 个 SQL 模板。条件和排序片段如下。

```sql
WHERE ("toplist_items_2026"."list_date" = ? and "toplist_items_2026"."period_type" = ?) order by "toplist_items_2026"."rank"
```

每次的第一个绑定值为预览图同步状态 `synced`，其余两个值见下表。主榜和候选用 `list_date`，Markdown 用 `date`。筛选、搜索和分页参数均未拼入 SQL。

| 入口 | 附加参数 | 绑定日期 | 绑定周期 |
| --- | --- | --- | --- |
| 主榜 | 无 | 2026-12-24 | `day` |
| 主榜 | `locale=zh`、`tag=l:中文`、`gallery_type=Manga`、`rank_from=10`、`rank_to=32`、`limit=2`、`view=full` | 2026-12-24 | `day` |
| 候选 | `tag_search=artist`、`limit=1` | 2026-12-24 | `day` |
| Markdown | `page=2` | 2026-12-24 | `day` |
| 主榜 | 无 | 2026-12-23 | `month` |
| 候选 | `locale=zh` | 2026-12-24 | `all` |

在主榜和候选接口分别以 `list_date=2026-12-24`、`period_type=day` 为基准，单独设置 `list_date=2026-02-29`、`period_type=week`、`page=0`、`locale=de`。这 8 次请求均返回 400，调用 `prepare` 的次数均为 0。可结合[参数测试](../apps/web/test/toplist-params.test.mjs#L225)复查。

### 候选接口的计算量

模拟整榜缓存命中，设置 1,000 行数据。每行含一个公共标签和一个独有标签，共 1,001 个不同标签。固定日期、周期和语言，仅改变页长，在每行的 `tags` 属性上统计读取次数。

| 请求页长 | 返回标签数 | 整榜标签字段读取次数 | 新增 D1 查询 |
| ---: | ---: | ---: | ---: |
| 1 | 1 | 1,000 | 0 |
| 20 | 20 | 1,000 | 0 |

优化后可用相同数据复测，检查第二次分页请求是否复用候选集合。还要验证中文和英文分别计算、更新整榜后候选同步刷新，并保留[原有的缓存行为](../apps/web/test/toplist-cache.test.mjs#L101)。

### 未验证的范围

本次覆盖源码、配置、锁文件及本地模拟行为，未访问生产站点或远程 D1，未触发实际抓取，未读取私钥。线上 Worker 版本、WAF、最终响应头、令牌权限及历史日志均未核实。没有证据表明已发生入侵、凭据泄露或线上过载。
