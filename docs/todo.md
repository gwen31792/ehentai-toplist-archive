# 待开发事项
## 高优先级
- [ ] 本次先完成桌面网页版设计，再讨论移动端适配。

## 中优先级
- [ ] 切换中英文时保留榜单日期和周期。例如从 `/zh?date=2026-12-13&period_type=month` 切换到英文，应继续显示同一天的月榜，当前会回到默认日榜。
- [ ] 等 @opennextjs/cloudflare 支持 Next 16 Adapters API 后，将 `apps/web/middleware.ts` 迁移为 `proxy.ts`；当前 1.19.4 + Next 16.2.4 使用 `proxy.ts` preview 会报 `File server/middleware.js does not exist`，see also: https://github.com/opennextjs/opennextjs-cloudflare/issues/972, https://github.com/opennextjs/opennextjs-cloudflare/issues/962
- [ ] 好好梳理一下对于 zod 的使用

## 低优先级
- [ ] 对数据库查询的缓存，从 F12 看，相同内容还是会重发请求
- [ ] hover card 点击时会闪烁，用各种 ai 试了，都不行，以后慢慢研究，chakra-ui 的 hover card 似乎点击不会闪烁
- [ ] 解决 dark mode 下刷新的闪烁问题 FOUC
- [ ] 修复深色模式下刷新页面触发的 React #418。手动选择深色和跟随系统深色时，确保 `ThemeToggle` 服务端与客户端首次渲染的图标一致。
- [ ] 多月整合的排行榜，推荐系统
- [ ] 集成 Cloudflare Turnstile
- [ ] 等 eslint-plugin-react 和 eslint-plugin-import 的稳定版原生支持 ESLint 10 后，升级 ESLint 及相关依赖，并验证全仓 lint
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
