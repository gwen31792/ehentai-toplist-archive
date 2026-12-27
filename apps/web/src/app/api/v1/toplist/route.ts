import { buildToplistResponse } from '@/lib/toplist-api'
import { handleToplistRequest } from '@/lib/toplist-handler'
import { parseToplistQuery } from '@/lib/toplist-query'

export function GET(request: Request) {
  return handleToplistRequest(request, parseToplistQuery, buildToplistResponse)
}
