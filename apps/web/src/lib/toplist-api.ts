import { TOPLIST_PERIOD_TYPES, type QueryResponseItem } from '@ehentai-toplist-archive/db'

import { getFilterOptions, localizedTags, originalTags, parseTag, searchTags, translatedTags } from '@/lib/gallery-tags'
import { SITE_ORIGIN, TOPLIST_API_PATH, TOPLIST_OPTIONS_PATH } from '@/lib/site'
import { matchesTags } from '@/lib/table-filters'
import { FIRST_LIST_DATE } from '@/lib/toplist-date'
import { compactItem, fullItem } from '@/lib/toplist-item'
import { toplistSearch } from '@/lib/toplist-links'
import { paginate, type ToplistOptionsQuery, type ToplistQuery } from '@/lib/toplist-query'

// 整榜由 SQL 按原始名次升序返回。每次缩小范围后单独计数，末页和越界页仍保留筛选前后的总数。
export function buildToplistResponse(rows: QueryResponseItem[], query: ToplistQuery) {
  const { listDate, periodType, rankFrom, rankTo, galleryTypes, tags, tagMode, locale } = query
  const range =
    rankFrom === null || rankTo === null ? rows : rows.filter(row => row.rank >= rankFrom && row.rank <= rankTo)
  const matches = range.filter(
    row =>
      (!galleryTypes.size || galleryTypes.has(row.gallery_type?.trim() ?? ''))
      && (!tags.size || matchesTags(localizedTags(row, locale), tags, tagMode)),
  )
  const { values, next, ...page } = paginate(matches, query, TOPLIST_API_PATH)
  const search = toplistSearch(listDate, periodType)

  return {
    list_date: listDate,
    period_type: periodType,
    rank_from: rankFrom,
    rank_to: rankTo,
    archived_count: rows.length,
    range_count: range.length,
    matched_count: matches.length,
    ...page,
    sources: { zh: `${SITE_ORIGIN}/zh${search}`, en: `${SITE_ORIGIN}/en${search}` },
    items: values.map(row => {
      if (query.view === 'compact') return compactItem(row)
      const original = originalTags(row.tags)
      return fullItem(row, original, translatedTags(original, row.tags_zh) ?? original)
    }),
    next,
  }
}

// 每页均返回全部类型。命名空间和展示名只在分页后计算，查询始终使用完整 value。
export function buildToplistOptions(rows: QueryResponseItem[], query: ToplistOptionsQuery) {
  const { listDate, periodType, locale, latest, tagSearch } = query
  const { types, tags } = getFilterOptions(rows, locale)
  const matches = searchTags(tags, tagSearch)
  const { values, next, ...page } = paginate(matches, query, TOPLIST_OPTIONS_PATH)
  return {
    list_date: listDate,
    period_type: periodType,
    locale,
    archive: {
      first_date: FIRST_LIST_DATE.toISOString().slice(0, 10),
      latest_date: latest,
      period_types: TOPLIST_PERIOD_TYPES,
    },
    archived_count: rows.length,
    gallery_types: types,
    type_count: types.length,
    tag_count: tags.length,
    matched_tag_count: matches.length,
    ...page,
    tags: values.map(value => ({ value, ...parseTag(value) })),
    next,
  }
}
