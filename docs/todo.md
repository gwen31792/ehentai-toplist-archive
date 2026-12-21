# 待开发事项

## 高优先级

- [ ] [Web 只开放 UTC 昨天及以前的榜单](toplist-history-only.md)。首页默认展示 UTC 昨天的日榜，不展示采集进度。
- [ ] [改进 Web 榜单分页](toplist-pagination.md)。增加首页、末页、数字页码和输入跳转，显示筛选结果数并保留每页条数偏好。
- [ ] 完成桌面网页版设计，再讨论移动端适配。

## 低优先级

- [ ] 多月整合排行榜。
- [ ] 推荐系统。
- [ ] [清理画廊旧积分列 `galleries.points`](gallery-points-removal.md)。等线上版本和回滚版本都不再依赖该列后再处理。
- [ ] 研究 [Cloudflare Agent Readiness](https://blog.cloudflare.com/agent-readiness/)。

## 图片加载优化（低优先级）

后台空闲时预加载已满足大部分需求，之前直连测速的反馈是“速度也还行”。先测量现有方案，再决定是否更换图片来源。

- [ ] 测量当前加载延迟，检查 Next.js Image 的缓存命中情况和 `x-nextjs-cache` 响应头。可调研现有前端性能监测工具。
- [ ] 核实预览图加载时是否仍有尺寸抖动。[骨架屏和图片](../apps/web/src/components/image-with-skeleton.tsx)已共用预留宽高比的容器，缺少尺寸时按 3:4 占位。
- [ ] 按测速结果评估从 Cloudflare R2 读取图片。WebP Cloud Services 仅作备选。
