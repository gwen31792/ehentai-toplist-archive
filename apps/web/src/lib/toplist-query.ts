import { SITE_ORIGIN, TOPLIST_API_PATH, TOPLIST_OPTIONS_PATH } from '@/lib/site'
import { getLatestListDate } from '@/lib/toplist-date'
import { isPeriodType, isValidListDate } from '@/lib/url-params'

import type { Locale } from '@/i18n/routing'
import type { TagFilterMode } from '@/lib/table-preferences'
import type { PeriodType } from '@ehentai-toplist-archive/db'

const commonParams = ['list_date', 'period_type', 'locale', 'page', 'limit']
const toplistParams = new Set([...commonParams, 'rank_from', 'rank_to', 'gallery_type', 'tag', 'tag_mode', 'view'])
const optionsParams = new Set([...commonParams, 'tag_search'])
const markdownQueryParams = new Set([...toplistParams, ...optionsParams, 'date'])
const numericParams = new Set(['rank_from', 'rank_to', 'page', 'limit'])

export interface BoardQuery {
  listDate: string
  periodType: PeriodType
  locale: Locale
  page: number
  limit: number
  params: Map<string, string[]>
}

export interface ToplistQuery extends BoardQuery {
  rankFrom: number | null
  rankTo: number | null
  view: 'compact' | 'full'
  tagMode: TagFilterMode
  galleryTypes: Set<string>
  tags: Set<string>
}

export interface ToplistOptionsQuery extends BoardQuery {
  latest: string
  tagSearch?: string
}

function decodeFormValue(value: string) {
  return decodeURIComponent(value.replaceAll('+', ' '))
}

// URLSearchParams 会先解码 %2C、替换非法 UTF-8。保留原始查询串，只有数组的裸逗号才是分隔符。
function readParams(search: string, allowed: Set<string>) {
  const params = new Map<string, string[]>()
  if (!search) return params
  try {
    for (const pair of search.slice(1).split('&')) {
      const separator = pair.indexOf('=')
      if (separator < 0) return 'Invalid query parameter.'
      const name = decodeFormValue(pair.slice(0, separator))
      if (!allowed.has(name)) return 'Unknown query parameter.'
      if (params.has(name)) return `Duplicate ${name} parameter.`
      const raw = pair.slice(separator + 1)
      const values =
        name === 'tag' || name === 'gallery_type'
          ? raw.split(',').map(part => decodeFormValue(part).trim())
          : [decodeFormValue(raw)]
      if (values.some(value => !value.trim())) return `Invalid ${name} value.`
      const value = values[0]
      if (
        numericParams.has(name)
        && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)
      ) {
        return `Invalid ${name} value.`
      }
      params.set(name, values)
    }
  } catch {
    return 'Invalid query encoding.'
  }
  return params
}

// 选项请求首次可省略日期和周期，续页必须固定本次解析出的榜单，避免跨 UTC 零点时换榜。
function parseBoard(search: string, allowed: Set<string>, latest?: string): BoardQuery | string {
  const params = readParams(search, allowed)
  if (typeof params === 'string') return params
  const listDate = params.get('list_date')?.[0] ?? latest
  const periodType = params.get('period_type')?.[0] ?? (latest ? 'day' : undefined)
  if (!listDate || !periodType) return 'Missing required query parameters.'
  if (!isValidListDate(listDate)) return 'Invalid list_date value.'
  if (!isPeriodType(periodType)) return 'Invalid period_type value.'
  const locale = params.get('locale')?.[0] ?? 'en'
  if (locale !== 'en' && locale !== 'zh') return 'Invalid locale value.'
  params.set('list_date', [listDate])
  params.set('period_type', [periodType])
  return {
    listDate,
    periodType,
    locale,
    page: Number(params.get('page')?.[0] ?? 1),
    limit: Number(params.get('limit')?.[0] ?? 20),
    params,
  }
}

export function parseToplistQuery(search: string): ToplistQuery | string {
  const board = parseBoard(search, toplistParams)
  if (typeof board === 'string') return board
  const { params } = board
  const from = params.get('rank_from')?.[0]
  const to = params.get('rank_to')?.[0]
  if ((from === undefined) !== (to === undefined)) return 'Supply rank_from and rank_to together.'
  const rankFrom = from ? Number(from) : null
  const rankTo = to ? Number(to) : null
  if (rankFrom !== null && rankTo !== null && rankFrom > rankTo) return 'Invalid rank range.'
  const view = params.get('view')?.[0] ?? 'compact'
  if (view !== 'compact' && view !== 'full') return 'Invalid view value.'
  const tagMode = params.get('tag_mode')?.[0] ?? 'or'
  if (tagMode !== 'or' && tagMode !== 'and') return 'Invalid tag_mode value.'
  return {
    ...board,
    rankFrom,
    rankTo,
    view,
    tagMode,
    galleryTypes: new Set(params.get('gallery_type')),
    tags: new Set(params.get('tag')),
  }
}

export function parseToplistOptionsQuery(search: string): ToplistOptionsQuery | string {
  const latest = getLatestListDate().toISOString().slice(0, 10)
  const board = parseBoard(search, optionsParams, latest)
  if (typeof board === 'string') return board
  return { ...board, latest, tagSearch: board.params.get('tag_search')?.[0].trim() }
}

// 逐项编码保留标签正文中的逗号和加号。encodeURIComponent 默认保留的保留字符也按百分号转义。
function encodeValue(value: string) {
  return encodeURIComponent(value).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())
}

function encodeSearch(params: Map<string, string[]>) {
  return '?' + Array.from(params, ([key, values]) => key + '=' + values.map(encodeValue).join(',')).join('&')
}

function nextPageHref(path: string, query: BoardQuery) {
  const params = new Map(query.params)
  params.set('page', [String(query.page + 1)])
  return SITE_ORIGIN + path + encodeSearch(params)
}

// 从误传给 Markdown 的参数还原 API 请求。只补缺省值，拒绝有歧义的日期或不合法的筛选组合。
export function suggestedApiHref(search: string, date: string, period: PeriodType) {
  const params = readParams(search, markdownQueryParams)
  if (typeof params === 'string' || (params.has('date') && params.has('list_date'))) return null
  const listDate = params.get('list_date') ?? params.get('date') ?? [date]
  params.delete('date')
  const query = encodeSearch(new Map([['list_date', listDate], ['period_type', [period]], ...params]))
  const options = params.has('tag_search')
  const parsed = options ? parseToplistOptionsQuery(query) : parseToplistQuery(query)
  if (typeof parsed === 'string') return null
  return SITE_ORIGIN + (options ? TOPLIST_OPTIONS_PATH : TOPLIST_API_PATH) + query
}

// 两条路径都对匹配结果分页，越界只返回空页，不回退到第一页。
export function paginate<T>(values: T[], query: BoardQuery, path: string) {
  const { page, limit } = query
  const count = Math.ceil(values.length / limit)
  const start = (page - 1) * limit
  return {
    page,
    page_size: limit,
    page_count: count,
    values: values.slice(start, start + limit),
    next: page < count ? nextPageHref(path, query) : null,
  }
}
