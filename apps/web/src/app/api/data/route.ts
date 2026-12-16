import type { NextRequest } from 'next/server'

import { queryToplistItems } from '@/lib/toplist-data'
import { isPeriodType, isValidListDate } from '@/lib/url-params'

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const listDateParam = searchParams.get('list_date')
  const periodTypeParam = searchParams.get('period_type')

  if (!listDateParam || !periodTypeParam) {
    return Response.json({ error: 'Missing required query parameters.' }, { status: 400 })
  }

  if (!isPeriodType(periodTypeParam)) {
    return Response.json({ error: 'Invalid period_type value.' }, { status: 400 })
  }

  // 分表只检查年份，必须先拦截无效日期，避免它和合法的空榜都返回 200。
  if (!isValidListDate(listDateParam)) {
    return Response.json({ error: 'Invalid list_date value.' }, { status: 400 })
  }

  try {
    const result = await queryToplistItems(listDateParam, periodTypeParam)
    return Response.json(result)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unsupported year'
    return Response.json({ error: message }, { status: 400 })
  }
}
