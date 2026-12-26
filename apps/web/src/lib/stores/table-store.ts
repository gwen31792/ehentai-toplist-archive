import { functionalUpdate, type ColumnSizingState, type OnChangeFn, type VisibilityState } from '@tanstack/react-table'
import { createJSONStorage, persist, type PersistStorage } from 'zustand/middleware'
import { createStore } from 'zustand/vanilla'
import { shallow } from 'zustand/vanilla/shallow'

import {
  normalizeTablePreferences,
  serializeTablePreferences,
  TABLE_PREFERENCES_COOKIE,
  type TableLayout,
  type TablePreferences,
  type TagFilterMode,
} from '@/lib/table-preferences'

export interface TableState extends TablePreferences {
  // 标签是当前语言的展示文本，类型与语言无关。两种选择都只在当前会话中保留。
  tagSelectionIntent: string[] | null
  tagSelectionIntentLocale: string | null
  typeSelectionIntent: string[] | null
  hasHydrated: boolean

  setLayout: (layout: TableLayout) => void
  setPageSize: (pageSize: number) => void
  setColumnVisibility: OnChangeFn<VisibilityState>
  setColumnSizing: OnChangeFn<ColumnSizingState>
  setTagFilterMode: (mode: TagFilterMode) => void
  setPreserveTagSelection: (preserve: boolean) => void
  setPreserveTypeSelection: (preserve: boolean) => void
  setUseExhentaiGalleryLinks: (enabled: boolean) => void
  setTagSelectionIntent: (intent: string[] | null, locale?: string | null) => void
  setTypeSelectionIntent: (intent: string[] | null) => void
}

function pickTablePreferences(state: TableState): TablePreferences {
  return {
    layout: state.layout,
    pageSize: state.pageSize,
    columnVisibility: state.columnVisibility,
    columnSizing: state.columnSizing,
    tagFilterMode: state.tagFilterMode,
    preserveTagSelection: state.preserveTagSelection,
    preserveTypeSelection: state.preserveTypeSelection,
    useExhentaiGalleryLinks: state.useExhentaiGalleryLinks,
  }
}

// persist 每次 set 都会调用 setItem。只在首次恢复或偏好变化时同步两份存储，跳过会话筛选。
function createTableStorage(): PersistStorage<TablePreferences> {
  const local = createJSONStorage<TablePreferences>(() => localStorage)
  let previous: TablePreferences | undefined

  return {
    getItem(name) {
      try {
        return local?.getItem(name) ?? null
      } catch {
        // 读取受限或 JSON 损坏时按无本地记录处理，让 persist 正常完成恢复。
        return null
      }
    },
    setItem(name, value) {
      if (previous && shallow(previous, value.state)) return
      previous = value.state

      try {
        local?.setItem(name, value)
      } catch {
        // 本地存储写满或被禁用时仍尝试更新 Cookie，供下一次服务端渲染使用。
      }
      try {
        const preference = `${TABLE_PREFERENCES_COOKIE}=${serializeTablePreferences(value.state)}`
        document.cookie = `${preference}; path=/; max-age=${60 * 60 * 24 * 365}`
      } catch {
        // 浏览器拒绝 Cookie 时，内存中的设置仍然生效。
      }
    },
    removeItem: name => local?.removeItem(name),
  }
}

// 服务端和浏览器首屏使用当前请求的 Cookie，挂载后仅用有效的本地字段覆盖初值。
export function createTableStore(initialPreferences: TablePreferences) {
  const store = createStore<TableState>()(
    persist(
      set => ({
        ...initialPreferences,
        tagSelectionIntent: null,
        tagSelectionIntentLocale: null,
        typeSelectionIntent: null,
        hasHydrated: false,

        setLayout: layout => set({ layout }),
        setPageSize: pageSize => set({ pageSize }),
        setColumnVisibility: updater =>
          set(state => ({ columnVisibility: functionalUpdate(updater, state.columnVisibility) })),
        setColumnSizing: updater => set(state => ({ columnSizing: functionalUpdate(updater, state.columnSizing) })),
        setTagFilterMode: tagFilterMode => set({ tagFilterMode }),
        setPreserveTagSelection: preserveTagSelection =>
          set({
            preserveTagSelection,
            ...(!preserveTagSelection && { tagSelectionIntent: null, tagSelectionIntentLocale: null }),
          }),
        setPreserveTypeSelection: preserveTypeSelection =>
          set({ preserveTypeSelection, ...(!preserveTypeSelection && { typeSelectionIntent: null }) }),
        setUseExhentaiGalleryLinks: useExhentaiGalleryLinks => set({ useExhentaiGalleryLinks }),
        setTagSelectionIntent: (intent, locale = null) =>
          set({ tagSelectionIntent: intent, tagSelectionIntentLocale: intent === null ? null : locale }),
        setTypeSelectionIntent: typeSelectionIntent => set({ typeSelectionIntent }),
      }),
      {
        name: 'data-table-store',
        storage: createTableStorage(),
        skipHydration: true,
        partialize: pickTablePreferences,
        merge: (saved, current) => ({ ...current, ...normalizeTablePreferences(saved, initialPreferences) }),
      },
    ),
  )

  // 合并完成后再允许表格校正 URL 页码。这次更新也会把完整偏好补写到缺失的存储。
  store.persist.onFinishHydration(() => store.setState({ hasHydrated: true }))
  return store
}
