import type { TagFilterMode } from './table-preferences'
import type { QueryResponseItem } from './types'
import type { ColumnFiltersState, FilterFn } from '@tanstack/react-table'

export function splitTags(tags: string): string[] {
  return tags
    .split(/\s*,\s*/)
    .map(tag => tag.trim())
    .filter(Boolean)
}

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

// 沿用原有 AND 语义，要求这一行的所有标签都在已选集合内。
export const filterTags: FilterFn<QueryResponseItem> = (
  row,
  id,
  { tags, mode }: { tags: Set<string>; mode: TagFilterMode },
) => {
  if (!tags.size) return false
  const values = splitTags(row.getValue<string | null>(id) ?? '')
  if (!values.length) return false
  return mode === 'or' ? values.some(tag => tags.has(tag)) : values.every(tag => tags.has(tag))
}
