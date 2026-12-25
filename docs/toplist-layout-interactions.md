# 榜单布局交互优化计划

[原站首页](https://e-hentai.org/)提供[五种展示模式](https://ehwiki.org/wiki/Galleries#Modes)，[原站日榜](https://e-hentai.org/toplist.php?tl=15)固定使用 Compact。预览和点击范围参考首页对应布局，名次、积分和分页参考榜单。保留归档站的 Archive 表格和现有筛选规则。

## 后续改进

### 更贴近原站的操作

- [ ] **P1 相邻封面预加载。** 在 Minimal、Minimal+ 和 Compact 中，悬停后预加载相邻条目的封面。[原站预览脚本](https://e-hentai.org/z/0381/ehg_index.c.js)延迟约 100 毫秒加载相邻图片。对比首次预览耗时、连续扫行等待时间和请求量，避免一次加载整榜。
- [ ] **预览信息。** 三种列表的浮层补充分类、发布时间、评分和页数。Extended、Thumbnail 悬停封面时显示完整标题。
- [ ] **标签提示。** Compact 和 Extended 悬停标签时显示所属分组和完整标签名，例如 `artist:hiroshige`。保留中文翻译、缺译回退及未知前缀。
- [ ] **发布时间。** 数据有时分时保留到分钟，仅有日期时不补造时间。窄屏可在详情提示中补全。
- [ ] **种子入口。** 评估原站的小窗交互，保留可直接打开的普通链接。文案建议用“查看种子页”。[画廊详情规则](./gallery-detail-backfill.md)允许零种子记录保留入口，不能根据链接推断有种子可下载。

### 归档站特有的优化

- [ ] **分类快捷筛选。** 原站首页的分类可点击，原站日榜的分类没有跳转。归档站可尝试点击分类后只看本榜该类，再点一次恢复之前的类型选择，与顶部筛选器同步。
- [ ] **标签命中提示。** 沿用 Archive 在部分选中且使用“任一匹配”时的高亮。Compact 优先展示命中标签，再补齐其余标签，最多 12 个。Extended 保留分组。筛选始终使用完整标签集。
- [ ] **顶部跳页。** 点击顶部页码即可输入目标页，复用底部跳页校验和分页状态，单页时无需跳转。
- [ ] **刷新与返回。** 已复现从第 2 页切换布局仍停在第 2 页，刷新却回到第 1 页。建议将页码写入 URL，保留日期、周期和语言，验证刷新、前进、后退及越界页码。筛选条件和每页条数会影响结果，不承诺仅凭页码复现他人的筛选结果。
- [ ] **触屏预览。** 桌面交互稳定后再评估单独的预览入口。点标题仍直接打开画廊，查看封面和完整标题无需离开榜单。

## 暂缓或保留现状

- **Minimal+ 与关注标签。** 原站 Minimal+ 额外展示用户关注的标签。当前没有关注数据，Minimal+ 与 Minimal 相同。可先在布局菜单解释差异，后续单独评估本地关注功能。不要把本次筛选等同于长期关注。
- **点击发布时间收藏。** [原站收藏](https://ehwiki.org/wiki/Favorites)依赖用户登录状态，暂不接入。
- **画廊打开方式。** 原站普通点击默认在当前页打开，归档站建议继续使用新标签页，方便连续查榜。标题、封面和扩大的链接区域共用现有 E-Hentai / ExHentai 站点偏好。

## 实施入口与回归验证

| 涉及内容 | 相关文件 |
| --- | --- |
| 布局、预览、链接和标签 | [gallery-layouts.tsx](../apps/web/src/components/gallery-layouts.tsx)、[gallery-details.tsx](../apps/web/src/components/gallery-details.tsx)、[gallery-tags.tsx](../apps/web/src/components/gallery-tags.tsx)、[gallery-url.ts](../apps/web/src/lib/gallery-url.ts) |
| 共享浮层和图片 | [clickable-hover-card.tsx](../apps/web/src/components/clickable-hover-card.tsx)、[image-with-skeleton.tsx](../apps/web/src/components/image-with-skeleton.tsx) |
| 筛选、分页和偏好 | [data-table.tsx](../apps/web/src/components/data-table.tsx)、[table-header-controls.tsx](../apps/web/src/components/table-header-controls.tsx)、[table-pagination.tsx](../apps/web/src/components/table-pagination.tsx)、[table-preferences.ts](../apps/web/src/lib/table-preferences.ts) |
| 自动化测试 | [toplist-expansion.test.mjs](../apps/web/test/toplist-expansion.test.mjs) |

- 修改预览时，检查快速跨行、图片慢加载、种子链接、键盘操作和切回标签页。改动共享浮层时，同时检查 Archive 隐藏预览列后的标题预览和顶部标签筛选提示。
- 切换布局时保留筛选、页码、每页条数及 Archive 列设置。遵守[历史榜单访问规则](./toplist-operations.md#历史榜单访问规则)，区分无存档和无匹配，保留原始[排名和积分](./toplist-operations.md#排名和积分)。
- 调整发布时间或标签展示时，同步更新测试中隐藏时分和 Compact 截取前 12 个标签的断言，保留默认状态与缺失数据的测试。验证中英文、浅深色主题和窄屏。
