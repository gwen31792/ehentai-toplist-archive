import type { TagFilterMode } from './table-preferences'
import type { QueryResponseItem } from './types'
import type { ColumnFiltersState, FilterFn } from '@tanstack/react-table'

// null 表示未限制，即使整榜没有候选值也保留空字段。空集合则表示用户清空了选择。
export function buildColumnFilters(
  tags: Set<string> | null,
  types: Set<string> | null,
  mode: TagFilterMode,
): ColumnFiltersState {
  const filters: ColumnFiltersState = []
  if (tags !== null) filters.push({ id: 'tags', value: { tags, mode } })
  if (types !== null) filters.push({ id: 'gallery_type', value: types })
  return filters
}

export const filterType: FilterFn<QueryResponseItem> = (row, id, types: Set<string>) => {
  const type = row.getValue<string | null>(id)?.trim()
  return !!type && types.has(type)
}

export const filterTags: FilterFn<QueryResponseItem> = (
  row,
  id,
  { tags, mode }: { tags: Set<string>; mode: TagFilterMode },
) => {
  return matchesTags(row.getValue<string[]>(id), tags, mode)
}

// 页面和 API 共用此规则。AND 要求画廊包含全部已选标签，允许有其他标签。
export function matchesTags(galleryTags: string[], selectedTags: Set<string>, mode: TagFilterMode) {
  if (!selectedTags.size || !galleryTags.length) return false
  if (mode === 'or') return galleryTags.some(tag => selectedTags.has(tag))

  if (selectedTags.size > galleryTags.length) return false
  for (const tag of selectedTags) {
    if (!galleryTags.includes(tag)) return false
  }
  return true
}
