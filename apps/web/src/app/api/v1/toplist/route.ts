import { buildToplistResponse, parseToplistQuery } from '@/lib/toplist-api'
import { queryToplistItems } from '@/lib/toplist-data'

export async function GET(request: Request) {
  const query = parseToplistQuery(new URL(request.url).searchParams)
  if (typeof query === 'string') return Response.json({ error: query }, { status: 400 })

  // 与首页共享按日期和周期缓存的整榜，筛选条件和游标仅影响本次响应。
  try {
    const rows = await queryToplistItems(query.listDate, query.periodType)
    return Response.json(buildToplistResponse(rows, query))
  } catch (error) {
    console.error('Failed to query toplist', query.listDate, query.periodType, error)
    return Response.json({ error: 'Unable to query the toplist.' }, { status: 500 })
  }
}
