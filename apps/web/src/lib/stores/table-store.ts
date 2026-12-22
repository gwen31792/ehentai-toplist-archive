'use client'

import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'

import {
  defaultTablePreferences,
  normalizeTablePreferences,
  serializeTablePreferences,
  TABLE_PREFERENCES_COOKIE,
  type TablePreferences,
  type TagFilterMode,
} from '@/lib/table-preferences'

import type { ColumnSizingState, VisibilityState } from '@tanstack/react-table'

interface TableState {
  // 持久化偏好
  pageSize: number
  columnVisibility: VisibilityState
  columnSizing: ColumnSizingState
  tagFilterMode: TagFilterMode
  preserveTagSelection: boolean
  preserveTypeSelection: boolean
  useExhentaiGalleryLinks: boolean

  // 会话内状态，不进入 localStorage/cookie，避免把用户选择的大量标签写进持久化偏好。
  tagSelectionIntent: string[] | null
  // intent 保存的是当前语言下的展示文本，恢复前必须确认语言一致。
  tagSelectionIntentLocale: string | null
  // gallery_type 不随语言变化，只需要在当前会话中保留用户显式选择。
  typeSelectionIntent: string[] | null

  // 水合标记（避免 SSR 与客户端初始值不一致）
  hasHydrated: boolean

  // actions
  setPageSize: (pageSize: number) => void
  setColumnVisibility: (updaterOrValue: VisibilityState | ((old: VisibilityState) => VisibilityState)) => void
  setColumnSizing: (updaterOrValue: ColumnSizingState | ((old: ColumnSizingState) => ColumnSizingState)) => void
  setTagFilterMode: (mode: TagFilterMode) => void
  setPreserveTagSelection: (preserve: boolean) => void
  setPreserveTypeSelection: (preserve: boolean) => void
  setUseExhentaiGalleryLinks: (enabled: boolean) => void
  setTagSelectionIntent: (intent: string[] | null, locale?: string | null) => void
  setTypeSelectionIntent: (intent: string[] | null) => void
  setHasHydrated: (hydrated: boolean) => void
}

function pickTablePreferences(
  state: Pick<
    TableState,
    | 'pageSize'
    | 'columnVisibility'
    | 'columnSizing'
    | 'tagFilterMode'
    | 'preserveTagSelection'
    | 'preserveTypeSelection'
    | 'useExhentaiGalleryLinks'
  >,
): TablePreferences {
  return {
    pageSize: state.pageSize,
    columnVisibility: state.columnVisibility,
    columnSizing: state.columnSizing,
    tagFilterMode: state.tagFilterMode,
    preserveTagSelection: state.preserveTagSelection,
    preserveTypeSelection: state.preserveTypeSelection,
    useExhentaiGalleryLinks: state.useExhentaiGalleryLinks,
  }
}

function writeTablePreferencesCookie(preferences: TablePreferences) {
  if (typeof document === 'undefined') {
    return
  }

  // localStorage 负责客户端持久化，cookie 负责把同一份偏好带回 server render。
  document.cookie = `${TABLE_PREFERENCES_COOKIE}=${serializeTablePreferences(preferences)}; path=/; max-age=${60 * 60 * 24 * 365}`
}

export const useTableStore = create<TableState>()(
  persist(
    set => ({
      pageSize: defaultTablePreferences.pageSize,
      columnVisibility: defaultTablePreferences.columnVisibility,
      columnSizing: defaultTablePreferences.columnSizing,
      tagFilterMode: defaultTablePreferences.tagFilterMode,
      preserveTagSelection: defaultTablePreferences.preserveTagSelection,
      preserveTypeSelection: defaultTablePreferences.preserveTypeSelection,
      useExhentaiGalleryLinks: defaultTablePreferences.useExhentaiGalleryLinks,
      tagSelectionIntent: null,
      tagSelectionIntentLocale: null,
      typeSelectionIntent: null,
      hasHydrated: false,

      setPageSize: pageSize =>
        set(state => {
          const nextPreferences = pickTablePreferences({
            ...state,
            pageSize,
          })
          writeTablePreferencesCookie(nextPreferences)
          return { pageSize }
        }),
      setColumnVisibility: updaterOrValue =>
        set(state => {
          const columnVisibility =
            typeof updaterOrValue === 'function' ? updaterOrValue(state.columnVisibility) : updaterOrValue
          writeTablePreferencesCookie(
            pickTablePreferences({
              ...state,
              columnVisibility,
            }),
          )
          return { columnVisibility }
        }),
      setColumnSizing: updaterOrValue =>
        set(state => {
          const columnSizing =
            typeof updaterOrValue === 'function' ? updaterOrValue(state.columnSizing) : updaterOrValue
          writeTablePreferencesCookie(
            pickTablePreferences({
              ...state,
              columnSizing,
            }),
          )
          return { columnSizing }
        }),
      setTagFilterMode: mode =>
        set(state => {
          writeTablePreferencesCookie(
            pickTablePreferences({
              ...state,
              tagFilterMode: mode,
            }),
          )
          return { tagFilterMode: mode }
        }),
      setPreserveTagSelection: preserve =>
        set(state => {
          writeTablePreferencesCookie(
            pickTablePreferences({
              ...state,
              preserveTagSelection: preserve,
            }),
          )
          return {
            preserveTagSelection: preserve,
            tagSelectionIntent: preserve ? state.tagSelectionIntent : null,
            tagSelectionIntentLocale: preserve ? state.tagSelectionIntentLocale : null,
          }
        }),
      setPreserveTypeSelection: preserve =>
        set(state => {
          writeTablePreferencesCookie(
            pickTablePreferences({
              ...state,
              preserveTypeSelection: preserve,
            }),
          )
          return {
            preserveTypeSelection: preserve,
            typeSelectionIntent: preserve ? state.typeSelectionIntent : null,
          }
        }),
      setUseExhentaiGalleryLinks: enabled =>
        set(state => {
          writeTablePreferencesCookie(
            pickTablePreferences({
              ...state,
              useExhentaiGalleryLinks: enabled,
            }),
          )
          return { useExhentaiGalleryLinks: enabled }
        }),
      setTagSelectionIntent: (intent, locale = null) =>
        set({
          tagSelectionIntent: intent,
          tagSelectionIntentLocale: intent === null ? null : locale,
        }),
      setTypeSelectionIntent: intent => set({ typeSelectionIntent: intent }),
      setHasHydrated: hydrated => set({ hasHydrated: hydrated }),
    }),
    {
      name: 'data-table-store',
      storage: createJSONStorage(() => localStorage),
      partialize: state => pickTablePreferences(state),
      onRehydrateStorage: () => state => {
        if (state) {
          // 首次从 localStorage 恢复后，立刻补写 cookie，后续刷新才能让 SSR 直接命中用户偏好。
          writeTablePreferencesCookie(pickTablePreferences(state))
        }
        state?.setHasHydrated(true)
      },
      // 避免在 SSR 期间访问 localStorage
      skipHydration: true,
    },
  ),
)

let tableStoreHydrationPromise: Promise<void> | undefined

// DataTable 会因查询条件变化而 remount；这里把持久化状态恢复收敛为客户端一次，避免重复读写 storage。
export function hydrateTableStoreOnce(initialPreferences: TablePreferences): Promise<void> {
  if (useTableStore.persist.hasHydrated()) {
    return tableStoreHydrationPromise ?? Promise.resolve()
  }

  if (tableStoreHydrationPromise) return tableStoreHydrationPromise

  // 优先恢复 localStorage，缺失的偏好沿用首屏 cookie，避免把已保存的每页 10 条覆盖成新默认值。
  useTableStore.persist.setOptions({
    merge: (saved, current) => ({ ...current, ...normalizeTablePreferences(saved, initialPreferences) }),
  })
  tableStoreHydrationPromise = Promise.resolve(useTableStore.persist.rehydrate()).finally(() => {
    tableStoreHydrationPromise = undefined
  })

  return tableStoreHydrationPromise
}
