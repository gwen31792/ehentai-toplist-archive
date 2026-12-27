# 待开发事项

## 待修复问题

- [ ] [修正标签筛选的 AND 语义](tag-filter-and.md)，让画廊包含全部已选标签时才匹配，允许有其他标签。

## 榜单 API

- [x] [榜单 OpenAPI 扩展](toplist-api-expansion.md)已通过本地验收，含完整资料、组合筛选、候选查询及含逗号标签的传参与翻页。
- [x] [Web v82 已发布](toplist-api-expansion.md#发布验收)，两条 API 路径、发现入口和分页已完成线上复验。

## 高优先级

- [ ] 完成桌面网页版设计，再讨论移动端适配。

## 低优先级

- [ ] 多月整合排行榜。
- [ ] 推荐系统。
- [ ] 按[面向 LLM 的榜单访问实施计划](agent-readiness.md)提供原生 Markdown 榜单，支持内容协商和独立链接。

## 待评估的技术方案

- 评估用 Durable Objects RPC 传递[榜单重试回执](../apps/crawler/src/toplist-queue.ts)，保留认领校验、跨日冷却和外部请求代理。
- 评估用 Playwright 验证 Web 路由、无脚本发现入口、语言切换和分页，保留快速的纯函数和 SQL 测试。
- 评估用 Cloudflare Vitest 测试接口模拟 Crawler 绑定，保留虚拟时钟、重复投递和写入成功但响应丢失的用例。
- 评估让[周期选择器](../apps/web/src/components/type-select.tsx)复用共享周期常量，并在编译时检查中英文翻译是否齐全。

## 图片加载优化（低优先级）

后台空闲时预加载已满足大部分需求，之前直连测速的反馈是“速度也还行”。先测量现有方案，再决定是否更换图片来源。

- [ ] 测量当前加载延迟，检查 Next.js Image 的缓存命中情况和 `x-nextjs-cache` 响应头。可调研现有前端性能监测工具。
- [ ] 比较隐藏图片、手动创建 Image 和 `getImageProps` 配合 React `preload` 的实际请求数，保留[停留 100 毫秒后只预加载本页相邻封面](../apps/web/src/components/gallery-layouts.tsx)的规则。
- [ ] 核实预览图加载时是否仍有尺寸抖动。[骨架屏和图片](../apps/web/src/components/image-with-skeleton.tsx)已共用预留宽高比的容器，缺少尺寸时按 3:4 占位。
- [ ] 按测速结果评估从 Cloudflare R2 读取图片。WebP Cloud Services 仅作备选。
