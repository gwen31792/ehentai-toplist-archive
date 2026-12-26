'use client'

import { createContext, use, useEffect, useState, type ReactNode } from 'react'

import { useStore } from 'zustand'

import { createTableStore } from '@/lib/stores/table-store'

import type { TablePreferences } from '@/lib/table-preferences'

const TableStoreContext = createContext<ReturnType<typeof createTableStore> | null>(null)

// 根布局跨榜单和语言导航保留同一个 Store，服务端每次渲染则独立创建。
export function TableStoreProvider({
  children,
  initialPreferences,
}: {
  children: ReactNode
  initialPreferences: TablePreferences
}) {
  const [store] = useState(() => createTableStore(initialPreferences))
  return <TableStoreContext value={store}>{children}</TableStoreContext>
}

export function useTableStore() {
  const store = use(TableStoreContext)
  if (!store) throw new Error('useTableStore requires TableStoreProvider')

  // 只在首次挂载表格时恢复，避免访问关于页或切榜时重写偏好。
  useEffect(() => {
    if (!store.persist.hasHydrated()) void store.persist.rehydrate()
  }, [store])

  return useStore(store)
}
