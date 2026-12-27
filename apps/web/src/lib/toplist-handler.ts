import { getCloudflareContext } from '@opennextjs/cloudflare'

import { queryToplistItems } from '@/lib/toplist-data'

import type { BoardQuery } from '@/lib/toplist-query'
import type { QueryResponseItem } from '@ehentai-toplist-archive/db'

// OpenNext 保留 Worker 写入的 cf 数据。单独运行 Next 或直接测试路由时可能没有 Cloudflare 上下文。
export function toplistRequestUrl(request: Request) {
  const url = new URL(request.url)
  try {
    const { cf } = getCloudflareContext<{ toplistSearch?: string }>()
    if (cf?.toplistSearch !== undefined) url.search = cf.toplistSearch
  } catch {
    // 无 Worker 时沿用原生 URL，合法请求若缺少数据库绑定，仍由下方的查询错误处理返回 500。
  }
  return url
}

// 两个操作先校验，后读取与页面相同的整榜。仅在服务端日志记录内部错误。
export async function handleToplistRequest<T extends BoardQuery>(
  request: Request,
  parse: (search: string) => T | string,
  build: (rows: QueryResponseItem[], query: T) => unknown,
) {
  const query = parse(toplistRequestUrl(request).search)
  if (typeof query === 'string') return Response.json({ error: query }, { status: 400 })
  try {
    const rows = await queryToplistItems(query.listDate, query.periodType)
    return Response.json(build(rows, query))
  } catch (error) {
    console.error('Failed to query toplist', query.listDate, query.periodType, error)
    return Response.json({ error: 'Unable to query the toplist.' }, { status: 500 })
  }
}
