import type { ColumnSizingState, VisibilityState } from '@tanstack/react-table'

export type TagFilterMode = 'or' | 'and'

export const TABLE_LAYOUTS = ['Archive', 'Minimal', 'Minimal+', 'Compact', 'Extended', 'Thumbnail'] as const
export type TableLayout = (typeof TABLE_LAYOUTS)[number]

export function isTableLayout(value: unknown): value is TableLayout {
  return TABLE_LAYOUTS.some(layout => layout === value)
}

export interface TablePreferences {
  layout: TableLayout
  pageSize: number
  columnVisibility: VisibilityState
  columnSizing: ColumnSizingState
  tagFilterMode: TagFilterMode
  preserveTagSelection: boolean
  preserveTypeSelection: boolean
  useExhentaiGalleryLinks: boolean
}

// 让 server render 也能拿到表格偏好，避免首屏先按默认列渲染再闪回用户配置。
export const TABLE_PREFERENCES_COOKIE = 'data-table-preferences'
export const TABLE_PAGE_SIZES = [10, 20, 50, 100]

export const defaultColumnVisibility: VisibilityState = {
  rank: true,
  gallery_id: false,
  preview_url: true,
  gallery_name: true,
  gallery_type: false,
  tags: true,
  published_time: false,
  uploader: false,
  gallery_length: false,
  points: false,
  torrents_url: false,
}

export const defaultTablePreferences: TablePreferences = {
  layout: 'Archive',
  pageSize: 20,
  columnVisibility: defaultColumnVisibility,
  columnSizing: {},
  tagFilterMode: 'or',
  preserveTagSelection: false,
  preserveTypeSelection: false,
  useExhentaiGalleryLinks: false,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function normalizeTablePreferences(value: unknown, defaults = defaultTablePreferences): TablePreferences {
  if (!isRecord(value)) {
    return defaults
  }

  const pageSize =
    typeof value.pageSize === 'number' && TABLE_PAGE_SIZES.includes(value.pageSize) ? value.pageSize : defaults.pageSize

  // 旧记录可能只保存了部分列。逐列合并，损坏的值不覆盖 Cookie 中有效的宽度或显隐设置。
  const columnVisibility = { ...defaults.columnVisibility }
  const columnSizing = { ...defaults.columnSizing }
  const visibility = isRecord(value.columnVisibility) ? value.columnVisibility : {}
  const sizing = isRecord(value.columnSizing) ? value.columnSizing : {}
  for (const id of Object.keys(defaultColumnVisibility)) {
    const visible = visibility[id]
    const width = sizing[id]
    if (typeof visible === 'boolean') columnVisibility[id] = visible
    if (typeof width === 'number' && Number.isFinite(width) && width >= 0) columnSizing[id] = width
  }

  const tagFilterMode =
    value.tagFilterMode === 'and' || value.tagFilterMode === 'or' ? value.tagFilterMode : defaults.tagFilterMode

  const preserveTagSelection =
    typeof value.preserveTagSelection === 'boolean' ? value.preserveTagSelection : defaults.preserveTagSelection

  const preserveTypeSelection =
    typeof value.preserveTypeSelection === 'boolean' ? value.preserveTypeSelection : defaults.preserveTypeSelection

  const useExhentaiGalleryLinks =
    typeof value.useExhentaiGalleryLinks === 'boolean'
      ? value.useExhentaiGalleryLinks
      : defaults.useExhentaiGalleryLinks

  // 读取旧 cookie / 非完整对象时，缺失字段自动回退到默认值，避免配置升级后炸掉。
  return {
    layout: isTableLayout(value.layout) ? value.layout : defaults.layout,
    pageSize,
    columnVisibility,
    columnSizing,
    tagFilterMode,
    preserveTagSelection,
    preserveTypeSelection,
    useExhentaiGalleryLinks,
  }
}

export function serializeTablePreferences(preferences: TablePreferences): string {
  // cookie 里只放轻量偏好，不放当前筛选结果和数据本身。
  return encodeURIComponent(JSON.stringify(preferences))
}

export function deserializeTablePreferences(value: string | undefined): TablePreferences {
  if (!value) {
    return defaultTablePreferences
  }

  try {
    return normalizeTablePreferences(JSON.parse(decodeURIComponent(value)))
  } catch {
    return defaultTablePreferences
  }
}
