# E-Hentai Toplist Archive

[中文版](./docs/README-zh.md)

This [website](https://ehentai-toplist-archive.com/) displays the history of the E-Hentai Toplist. This repository is a monorepo containing the web application, crawler service, and database package.

## API quick start

The API accepts public HTTP GET requests. No login, API key, or JavaScript is required. See the [OpenAPI specification (JSON)](https://ehentai-toplist-archive.com/openapi.json) and the [query guide](https://ehentai-toplist-archive.com/llms.txt) for all parameters.

**Get the ten highest-ranked Chinese-language galleries** on the daily toplist for December 1, 2026.

<https://ehentai-toplist-archive.com/api/v1/toplist?list_date=2026-12-01&period_type=day&tag=l%3Achinese&limit=10>

**Look up the exact tag** on the same list if you’re unsure which value to use.

<https://ehentai-toplist-archive.com/api/v1/toplist/options?list_date=2026-12-01&period_type=day&tag_search=l%3Achinese>

Use `tags[].value` as `tag` and keep `locale` the same in both requests. Both examples use the default `en`, so the tag is `l:chinese`.

`limit=10` returns the first ten matches. `items[].rank` shows each gallery’s rank on the original list. Use `rank_from=1&rank_to=10` to restrict the search to the original top ten before filtering.

## Project documentation

Technical details are shown [here](./docs/implementation-details.md).

The features to be implemented are listed [here](./docs/todo.md).
