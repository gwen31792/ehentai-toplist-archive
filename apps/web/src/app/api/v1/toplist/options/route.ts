import { buildToplistOptions } from '@/lib/toplist-api'
import { handleToplistRequest } from '@/lib/toplist-handler'
import { parseToplistOptionsQuery } from '@/lib/toplist-query'

export function GET(request: Request) {
  return handleToplistRequest(request, parseToplistOptionsQuery, buildToplistOptions)
}
