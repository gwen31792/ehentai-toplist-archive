# 待开发事项
## 高优先级
- [ ] 本次先完成桌面网页版设计，再讨论移动端适配。

## 中优先级
- [x] 爬虫抓取画廊发布时间时保留小时和分钟。榜单页（`crawl-toplist.ts`）的 `.split(' ')[0]` 和详情页（`update-gallery.ts`）的 `.substring(0, 10)` 都只保留了日期。同步调整 `schemas.ts` 的校验，确认 `galleries.published_time` 和 `/api/data` 保留原站提供的时分。历史记录缺少时分时仍只显示日期。

## 低优先级
- [x] 切回同一榜单时客户端可复用页面 5 分钟，首页和 API 共用 6 小时的非空历史榜单缓存。
- [x] 修复点击画廊标题和标签匹配按钮时 Hover Card 闪烁的问题。打开新标签页再切回时，鼠标仍悬停在标题上就保留预览。
- [x] 解决深色模式刷新时的首屏闪烁（FOUC）。服务端从 Cookie 读取手动偏好，未设置时由 CSS 跟随系统。旧版 localStorage 偏好首次迁移时仍可能闪烁一次。
- [x] 修复深色模式下刷新页面触发的 React #418。手动选择深色和跟随系统深色时，确保 `ThemeToggle` 服务端与客户端首次渲染的图标一致。
- [ ] 多月整合的排行榜，推荐系统
- [ ] 集成 Cloudflare Turnstile
- [x] 改用 Oxlint 原生规则和 Oxfmt，完成全仓 lint 和格式检查，取消原 ESLint 10 升级计划。
- [ ] 研究 Cloudflare Agent Readiness: https://blog.cloudflare.com/agent-readiness/

## 不准备做
- [x] 使用 <Activity>: 当前 Web 没有需要隐藏后保留内部状态/DOM 的核心交互；DataTable 作为 always-visible hydration boundary 的收益不确定，暂不引入。see also: https://react.dev/reference/react/Activity

# 专项
## 图片加载速度解决方案
这个其实不急，因为后来想了一下，后台空闲时加载图片已经能解决绝大部分的问题了，响应基本够用，开直连检测了一下，速度也还行

首先要有一个可以检测响应的做法，确定当前的延迟，切换到 WebP Cloud Services 后，切换到 Cloudflare R2 后的速度的变化

可能需要一个前端可观测性的框架，这里没有了解过，可以研究一下，说不定有成熟的库可以用

然后详细研究一下 Nextjs Image 的各种情况，说不定顺便把 skeleton 尺寸抖动的问题也一起解决了，注意 Header `x-nextjs-cache`

WebP Cloud Services 这里感觉可以不做了，公网连接怎么也不会有内网快的

- [ ] WebP Cloud Services
- [ ] 图片从 cloudflare r2 中读取
- [ ] skeleton 尺寸抖动
