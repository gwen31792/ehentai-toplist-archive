'use client'

import React, { useState } from 'react'

import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Ellipsis } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getPageItems, parsePageInput } from '@/lib/table-pagination'
import { TABLE_PAGE_SIZES } from '@/lib/table-preferences'
import { cn } from '@/lib/utils'

import type { Table } from '@tanstack/react-table'

interface TablePaginationProps<T> {
  table: Table<T>
  totalCount: number
  matchedCount?: number
}

const arrowProps = {
  variant: 'outline',
  size: 'icon',
  className: 'size-9 bg-zinc-50 disabled:opacity-34 dark:bg-zinc-800',
} as const
const dividerClass = 'h-4 w-px bg-zinc-200 dark:bg-zinc-700'

function PageSizeSelect({
  pageSize,
  onChange,
  top = false,
}: {
  pageSize: number
  onChange: (size: number) => void
  top?: boolean
}) {
  return (
    <Select value={String(pageSize)} onValueChange={value => onChange(Number(value))}>
      <SelectTrigger className={cn('bg-zinc-50 text-foreground dark:bg-zinc-800', top ? 'w-17.5' : 'h-9 w-18')}>
        <SelectValue>{pageSize}</SelectValue>
      </SelectTrigger>
      <SelectContent side={top ? 'bottom' : 'top'} align="start" className="w-22 min-w-0 bg-zinc-50 dark:bg-zinc-800">
        {TABLE_PAGE_SIZES.map(size => (
          <SelectItem
            key={size}
            value={String(size)}
            className="focus:bg-zinc-100 data-[state=checked]:bg-zinc-100 dark:focus:bg-zinc-700 dark:data-[state=checked]:bg-zinc-700"
          >
            {size}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

// 图文布局在筛选器左侧提供快速翻页，和底部分页共用同一份 TanStack 状态。
export function TableQuickPagination<T>({ table }: { table: Table<T> }) {
  const t = useTranslations('components.dataTable.pagination')
  const { pageIndex, pageSize } = table.getState().pagination
  const buttonProps = { ...arrowProps, className: 'size-9 bg-zinc-50 text-foreground sm:w-10.5 dark:bg-zinc-800' }

  return (
    <div className="mr-auto flex flex-wrap items-center justify-between gap-2 text-sm whitespace-nowrap text-zinc-700 max-sm:w-full sm:gap-8 dark:text-zinc-300">
      <div className="flex items-center gap-2">
        <span className="max-sm:sr-only">{t('itemsPerPage')}</span>
        <PageSizeSelect top pageSize={pageSize} onChange={table.setPageSize} />
      </div>
      <div className="flex items-center gap-2">
        <Button
          {...buttonProps}
          title={t('previous')}
          onClick={table.previousPage}
          disabled={!table.getCanPreviousPage()}
        >
          <ChevronLeft />
        </Button>
        {t('quickStatus', { page: pageIndex + 1, pages: table.getPageCount() })}
        <Button {...buttonProps} title={t('next')} onClick={table.nextPage} disabled={!table.getCanNextPage()}>
          <ChevronRight />
        </Button>
      </div>
    </div>
  )
}

// 输入期间只保存草稿，Enter 和按钮共用表单提交逻辑。
function PageJump({ pageCount, onJump }: { pageCount: number; onJump: (page: number) => void }) {
  const t = useTranslations('components.dataTable.pagination')
  const [draft, setDraft] = useState('')
  const page = parsePageInput(draft, pageCount)
  const invalid = draft !== '' && page === null

  return (
    <form
      className="relative flex items-center gap-2"
      onSubmit={event => {
        event.preventDefault()
        if (page !== null) onJump(page)
      }}
    >
      <label className="flex items-center gap-2">
        {t.rich('jump', {
          input: () => (
            <input
              inputMode="numeric"
              autoComplete="off"
              placeholder={`1–${pageCount}`}
              value={draft}
              onChange={event => setDraft(event.target.value)}
              className={cn(
                'h-9 w-17 rounded-md border bg-zinc-50 text-center placeholder:text-muted-foreground focus:outline-none max-md:text-base dark:bg-zinc-800',
                invalid
                  ? 'border-red-700 text-red-700 dark:border-red-400 dark:text-red-400'
                  : 'border-zinc-200 text-foreground focus:border-2 focus:border-primary dark:border-zinc-700 dark:focus:border-primary',
              )}
            />
          ),
        })}
      </label>
      <Button type="submit" size="sm" disabled={page === null} className="w-16 disabled:opacity-36">
        {t('go')}
      </Button>
      {invalid && (
        <span className="absolute top-full right-0 mt-2 text-red-700 dark:text-red-400">
          {t('invalid', { pages: pageCount })}
        </span>
      )}
    </form>
  )
}

// 按钮和输入框统一使用从 1 开始的页码，仅在与 TanStack 交互时转换下标。
export function TablePagination<T>({ table, totalCount, matchedCount }: TablePaginationProps<T>) {
  const t = useTranslations('components.dataTable.pagination')
  const { pageIndex, pageSize } = table.getState().pagination
  const pageCount = table.getPageCount()
  const page = pageIndex + 1
  const goToPage = (target: number) => table.setPageIndex(target - 1)
  const canGoBack = table.getCanPreviousPage()
  const canGoForward = table.getCanNextPage()

  return (
    <div className="mt-4 grid items-center justify-items-center gap-3 pb-9 text-sm whitespace-nowrap text-zinc-700 md:grid-cols-[1fr_1fr] xl:grid-cols-[1fr_auto_1fr] @min-[85rem]:gap-x-6 dark:text-zinc-300">
      <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 sm:gap-x-4 md:justify-start md:justify-self-start @min-[85rem]:flex-nowrap">
        <div className="flex items-center gap-2">
          {matchedCount !== undefined && (
            <>
              <span className="font-medium text-foreground">{t('matched', { count: matchedCount })}</span>
              <span className="font-medium text-muted-foreground">·</span>
            </>
          )}
          {t('total', { count: totalCount })}
        </div>
        <span className={cn(dividerClass, matchedCount === undefined ? 'max-sm:hidden' : '@max-[85rem]:hidden')} />
        <div className="flex items-center gap-2">
          {t('perPage')}
          <PageSizeSelect pageSize={pageSize} onChange={table.setPageSize} />
        </div>
      </div>

      {/* 分两行时把页码放在上方，给跳转框下的校验提示留出空间。 */}
      <nav className="grid grid-cols-2 items-center gap-2 text-foreground sm:flex md:order-first md:col-span-2 xl:order-none xl:col-span-1">
        <div className="flex justify-end gap-1">
          <Button {...arrowProps} title={t('first')} onClick={table.firstPage} disabled={!canGoBack}>
            <ChevronsLeft />
          </Button>
          <Button {...arrowProps} title={t('previous')} onClick={table.previousPage} disabled={!canGoBack}>
            <ChevronLeft />
          </Button>
        </div>
        <div className="col-span-2 row-start-1 flex justify-center gap-0.5 sm:gap-1">
          {getPageItems(page, pageCount).map(item =>
            typeof item === 'number' ? (
              <Button
                key={item}
                variant={item === page ? 'default' : 'ghost'}
                size="icon"
                disabled={item === page}
                className="size-8 hover:bg-zinc-200 disabled:opacity-100 sm:size-9 dark:hover:bg-zinc-700"
                onClick={() => goToPage(item)}
              >
                {item}
              </Button>
            ) : (
              <span key={item} className="grid size-8 place-items-center text-muted-foreground sm:size-9">
                <Ellipsis className="size-4" />
              </span>
            ),
          )}
        </div>
        <div className="flex gap-1">
          <Button {...arrowProps} title={t('next')} onClick={table.nextPage} disabled={!canGoForward}>
            <ChevronRight />
          </Button>
          <Button {...arrowProps} title={t('last')} onClick={table.lastPage} disabled={!canGoForward}>
            <ChevronsRight />
          </Button>
        </div>
      </nav>

      <div className="flex flex-wrap items-center justify-center gap-2 sm:flex-nowrap sm:gap-4 md:justify-self-end">
        <span>{t('status', { page, pages: pageCount })}</span>
        {pageCount > 1 && (
          <>
            <span className={cn(dividerClass, 'max-sm:hidden')} />
            <PageJump pageCount={pageCount} onJump={goToPage} />
          </>
        )}
      </div>
    </div>
  )
}
