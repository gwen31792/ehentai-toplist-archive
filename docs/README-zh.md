# E 站排行榜存档

[English version](../README.md)

这个[网站](https://ehentai-toplist-archive.com/)展示了 E-Hentai 排行榜的历史。本仓库是一个 monorepo，包含 Web 应用、爬虫服务和数据库包。

## API 快速入门

公开 API 支持 HTTP GET 请求，无需登录、密钥或 JavaScript。完整参数见 [OpenAPI 规范（JSON）](https://ehentai-toplist-archive.com/openapi.json)和[查询指南](https://ehentai-toplist-archive.com/llms.txt)。

**已知标签**，从 2026 年 12 月 1 日的日榜中获取排名最高的十条中文作品。

<https://ehentai-toplist-archive.com/api/v1/toplist?list_date=2026-12-01&period_type=day&tag=l%3Achinese&limit=10>

**不确定标签**，先从同一榜单查询完整的标签候选值。

<https://ehentai-toplist-archive.com/api/v1/toplist/options?list_date=2026-12-01&period_type=day&tag_search=l%3Achinese>

将候选结果中的 `tags[].value` 用作 `tag`，两次请求的 `locale` 要保持一致。上面两例都使用默认值 `en`，所以标签是 `l:chinese`。

`limit=10` 取筛选后的前十条，`items[].rank` 保留原榜名次。若只想在原榜前十名中筛选，请用 `rank_from=1&rank_to=10`。

## 项目文档

技术细节请见[此处](./implementation-details.md)。

待实现的功能列表请见[此处](./todo.md)。
