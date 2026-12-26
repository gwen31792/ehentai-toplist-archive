import { getGalleryHref } from '@/lib/gallery-url'
import { SITE_ORIGIN, TOPLIST_API_PATH } from '@/lib/site'
import { splitTags } from '@/lib/table-filters'
import { toplistSearch } from '@/lib/toplist-links'
import { isPeriodType, isValidListDate } from '@/lib/url-params'

import type { PeriodType, QueryResponseItem } from '@ehentai-toplist-archive/db'

const numericParams = new Set(['rank_from', 'rank_to', 'gallery_id', 'limit', 'after_rank'])
const allowedParams = new Set(['list_date', 'period_type', 'gallery_type', 'tag', ...numericParams])

interface ToplistQuery {
  listDate: string
  periodType: PeriodType
  rankFrom: number | null
  rankTo: number | null
  galleryIds: Set<number>
  galleryType?: string
  tag?: string
  limit: number
  afterRank: number
  params: URLSearchParams
}

// 拒绝未知参数和重复的单值参数，避免拼写错误或有歧义的过滤条件被静默忽略。
export function parseToplistQuery(params: URLSearchParams): ToplistQuery | string {
  const seen = new Set<string>()
  for (const [name, value] of params) {
    if (!allowedParams.has(name)) return 'Unknown query parameter.'
    if (seen.has(name) && name !== 'gallery_id') return `Duplicate ${name} parameter.`
    seen.add(name)
    if (!value.trim()) return `Invalid ${name} value.`
    if (
      numericParams.has(name)
      && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)
    ) {
      return `Invalid ${name} value.`
    }
  }

  const listDate = params.get('list_date')
  const periodType = params.get('period_type')
  if (!listDate || !periodType) return 'Missing required query parameters.'
  if (!isValidListDate(listDate)) return 'Invalid list_date value.'
  if (!isPeriodType(periodType)) return 'Invalid period_type value.'

  if (params.has('rank_from') !== params.has('rank_to')) return 'Supply rank_from and rank_to together.'
  const rankFrom = params.has('rank_from') ? Number(params.get('rank_from')) : null
  const rankTo = params.has('rank_to') ? Number(params.get('rank_to')) : null
  if (rankFrom !== null && rankTo !== null && rankFrom > rankTo) return 'Invalid rank range.'
  const tag = params.get('tag')?.trim()
  if (tag?.includes(',')) return 'Supply a single tag.'

  return {
    listDate,
    periodType,
    rankFrom,
    rankTo,
    galleryIds: new Set(params.getAll('gallery_id').map(Number)),
    galleryType: params.get('gallery_type')?.trim(),
    tag,
    limit: Number(params.get('limit') ?? 20),
    afterRank: Number(params.get('after_rank') ?? 0),
    params,
  }
}

// URL 只沿用已校验的查询串，保留重复的 ID。域名固定为本站，不能从请求头推断。
function nextPageHref(params: URLSearchParams, rank: number) {
  const url = new URL(TOPLIST_API_PATH, SITE_ORIGIN)
  url.search = params.toString()
  url.searchParams.set('after_rank', String(rank))
  return url.href
}

// 原榜按 rank 升序且可能缺页。先限定原始名次、再筛选，最后应用游标，保证翻页不影响计数。
export function buildToplistResponse(rows: QueryResponseItem[], query: ToplistQuery) {
  const { listDate, periodType, rankFrom, rankTo, galleryIds, galleryType, tag, afterRank, limit } = query
  const range =
    rankFrom === null || rankTo === null ? rows : rows.filter(row => row.rank >= rankFrom && row.rank <= rankTo)
  const matches = range.filter(
    row =>
      (!galleryIds.size || galleryIds.has(row.gallery_id))
      && (!galleryType || galleryType === row.gallery_type?.trim())
      && (!tag || splitTags(row.tags ?? '').includes(tag)),
  )
  const remaining = matches.filter(row => row.rank > afterRank)
  const page = remaining.slice(0, limit)
  const last = page.at(-1)
  const search = toplistSearch(listDate, periodType)

  return {
    list_date: listDate,
    period_type: periodType,
    rank_from: rankFrom,
    rank_to: rankTo,
    archived_count: rows.length,
    range_count: range.length,
    matched_count: matches.length,
    sources: { zh: `${SITE_ORIGIN}/zh${search}`, en: `${SITE_ORIGIN}/en${search}` },
    // 显式选择公开字段，避免后续数据库或页面增加资料时改变 v1 响应。
    items: page.map(row => ({
      rank: row.rank,
      gallery_id: row.gallery_id,
      gallery_name: row.gallery_name?.trim() || `ID ${row.gallery_id}`,
      points: row.points,
      gallery_url: getGalleryHref(row, false),
    })),
    next: last && remaining.length > limit ? nextPageHref(query.params, last.rank) : null,
  }
}
