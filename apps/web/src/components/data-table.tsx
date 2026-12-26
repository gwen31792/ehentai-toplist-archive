'use client'

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'

import Image from 'next/image'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'

import {
  useReactTable,
  getCoreRowModel,
  getPaginationRowModel,
  getFilteredRowModel,
  createColumnHelper,
  flexRender,
} from '@tanstack/react-table'
import { useLocale, useTranslations } from 'next-intl'

import { ClickableHoverCard } from '@/components/clickable-hover-card'
import { GalleryCategory } from '@/components/gallery-details'
import { GalleryLayouts } from '@/components/gallery-layouts'
import { ImageWithSkeleton } from '@/components/image-with-skeleton'
import { TableHeaderControls } from '@/components/table-header-controls'
import { TablePagination, TableQuickPagination } from '@/components/table-pagination'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { getGalleryHref, validPreviewUrl, validTorrentsUrl } from '@/lib/gallery-url'
import { hydrateTableStoreOnce, useTableStore } from '@/lib/stores/table-store'
import { buildColumnFilters, filterTags, filterType, splitTags } from '@/lib/table-filters'
import { getListPageParam, type ListParams, parsePageInput, writePage } from '@/lib/table-pagination'
import { type TablePreferences } from '@/lib/table-preferences'
import { areAllAndOnlyCurrentItemsSelected, getSelectedCurrentItems } from '@/lib/table-tag-selection'
import { QueryResponseItem } from '@/lib/types'
import { cn } from '@/lib/utils'

interface DataTableProps {
  data: QueryResponseItem[]
  listParams: ListParams
  initialPreferences: TablePreferences
}

// 全选、主动清空和跨榜保留的选择必须区分。只为弹窗展开全选集合，默认不启用列过滤。
function useSelection(
  items: string[],
  preserve: boolean,
  intent: string[] | null,
  save: (values: string[] | null) => void,
  setPreserve: (value: boolean) => void,
) {
  const [local, setLocal] = useState<{ items: string[]; values: Set<string> } | null>(null)
  // 数据集改变时旧选择立即失效，避免短暂按上一份榜单过滤。
  const filter = useMemo(() => {
    if (preserve) return intent === null ? null : new Set(intent)
    return local?.items === items ? local.values : null
  }, [items, preserve, intent, local])
  const selected = useMemo(() => filter ?? new Set(items), [filter, items])

  function change(values: Set<string> | null) {
    const next = values && areAllAndOnlyCurrentItemsSelected(values, items) ? null : values
    if (preserve) save(next ? Array.from(next) : null)
    else setLocal(next ? { items, values: next } : null)
  }

  function toggle(enabled: boolean) {
    if (enabled) save(filter ? Array.from(filter) : null)
    else {
      // 关闭保留时剔除其他榜单的候选值，仍允许用户主动清空。
      const current = getSelectedCurrentItems(selected, items)
      const clear = filter?.size === 0
      const partial = current.length > 0 && current.length < items.length
      setLocal(clear || partial ? { items, values: new Set(current) } : null)
    }
    setPreserve(enabled)
  }
  return { filter, selected, change, toggle }
}

// 隐藏图片预加载组件
const PreloadImage = ({ src, width, height }: { src: string; width: number | null; height: number | null }) => {
  const imageWidth = width && width > 0 ? width : 3
  const imageHeight = height && height > 0 ? height : 4

  return (
    <div className="pointer-events-none absolute opacity-0" style={{ width: 0, height: 0, overflow: 'hidden' }}>
      <Image
        src={src}
        alt="预加载图片"
        width={imageWidth}
        height={imageHeight}
        style={{
          width: '100%',
          height: 'auto',
        }}
        sizes="100vw"
        quality={100}
        className="m-0"
      />
    </div>
  )
}

const columnHelper = createColumnHelper<QueryResponseItem>()

function getLocalizedTags(item: QueryResponseItem, locale: string): string {
  if (locale === 'zh') {
    return item.tags_zh?.trim() || item.tags?.trim() || ''
  }

  return item.tags?.trim() || ''
}

// 只在用户更改筛选时回到第一页，避免恢复本地偏好时覆盖 URL 指定的页码。
function resetPageOnChange<T>(change: (value: T) => void) {
  return (value: T) => {
    change(value)
    writePage(1, 'replace')
  }
}

export function DataTable({ data, listParams, initialPreferences }: DataTableProps) {
  const t = useTranslations('components.dataTable')
  const locale = useLocale()
  const tableViewportRef = useRef<HTMLDivElement>(null)
  const pageParam = getListPageParam(useSearchParams(), listParams)
  const [quickType, setQuickType] = useState<string | null>(null)
  const tagFilterMode = useTableStore(s => s.tagFilterMode)
  const setTagFilterMode = useTableStore(s => s.setTagFilterMode)

  // 来自全局表格偏好的持久化状态
  const layout = useTableStore(s => s.layout)
  const setLayout = useTableStore(s => s.setLayout)
  const pageSize = useTableStore(s => s.pageSize)
  const setPageSize = useTableStore(s => s.setPageSize)
  const columnVisibility = useTableStore(s => s.columnVisibility)
  const setColumnVisibility = useTableStore(s => s.setColumnVisibility)
  const columnSizing = useTableStore(s => s.columnSizing)
  const setColumnSizing = useTableStore(s => s.setColumnSizing)
  const preserveTagSelection = useTableStore(s => s.preserveTagSelection)
  const setPreserveTagSelection = useTableStore(s => s.setPreserveTagSelection)
  const preserveTypeSelection = useTableStore(s => s.preserveTypeSelection)
  const setPreserveTypeSelection = useTableStore(s => s.setPreserveTypeSelection)
  const useExhentaiGalleryLinks = useTableStore(s => s.useExhentaiGalleryLinks)
  const setUseExhentaiGalleryLinks = useTableStore(s => s.setUseExhentaiGalleryLinks)
  const tagSelectionIntent = useTableStore(s => s.tagSelectionIntent)
  const tagSelectionIntentLocale = useTableStore(s => s.tagSelectionIntentLocale)
  const setTagSelectionIntent = useTableStore(s => s.setTagSelectionIntent)
  const typeSelectionIntent = useTableStore(s => s.typeSelectionIntent)
  const setTypeSelectionIntent = useTableStore(s => s.setTypeSelectionIntent)
  const hasHydrated = useTableStore(s => s.hasHydrated)

  // 触发持久化状态水合（skipHydration: true）
  useEffect(() => {
    void hydrateTableStoreOnce(initialPreferences)
  }, [initialPreferences])

  // 在客户端持久化状态恢复前，先使用 server 传下来的首屏偏好，避免默认列闪一下。
  const effectiveLayout = hasHydrated ? layout : initialPreferences.layout
  const effectiveTagFilterMode = hasHydrated ? tagFilterMode : initialPreferences.tagFilterMode
  const effectivePageSize = hasHydrated ? pageSize : initialPreferences.pageSize
  const effectiveColumnVisibility = hasHydrated ? columnVisibility : initialPreferences.columnVisibility
  const effectiveColumnSizing = hasHydrated ? columnSizing : initialPreferences.columnSizing
  const effectivePreserveTagSelection = hasHydrated ? preserveTagSelection : initialPreferences.preserveTagSelection
  const effectivePreserveTypeSelection = hasHydrated ? preserveTypeSelection : initialPreferences.preserveTypeSelection
  const effectiveUseExhentaiGalleryLinks = hasHydrated
    ? useExhentaiGalleryLinks
    : initialPreferences.useExhentaiGalleryLinks

  // 提取当前语言下的唯一标签；中文翻译缺失时回退英文 tags，避免筛选丢行。
  const extractedTags = useMemo(() => {
    const tagSet = new Set<string>()
    data.forEach(item => {
      const tags = getLocalizedTags(item, locale)
      if (tags) {
        tags.split(/\s*,\s*/).forEach(tag => {
          if (tag.trim()) {
            tagSet.add(tag.trim())
          }
        })
      }
    })
    return Array.from(tagSet).sort()
  }, [data, locale])

  // 提取所有唯一类型
  const extractedTypes = useMemo(() => {
    const typeSet = new Set<string>()
    data.forEach(item => {
      if (item.gallery_type && item.gallery_type.trim()) {
        typeSet.add(item.gallery_type.trim())
      }
    })
    return Array.from(typeSet).sort()
  }, [data])

  // 标签选择只在同一语言内复用，类型选择与语言无关。
  useEffect(() => {
    if (tagSelectionIntent !== null && tagSelectionIntentLocale !== locale) setTagSelectionIntent(null)
  }, [locale, tagSelectionIntent, tagSelectionIntentLocale, setTagSelectionIntent])
  const tags = useSelection(
    extractedTags,
    effectivePreserveTagSelection,
    tagSelectionIntentLocale === locale ? tagSelectionIntent : null,
    values => setTagSelectionIntent(values, locale),
    setPreserveTagSelection,
  )
  const types = useSelection(
    extractedTypes,
    effectivePreserveTypeSelection,
    typeSelectionIntent,
    setTypeSelectionIntent,
    setPreserveTypeSelection,
  )
  const highlightedTags = effectiveTagFilterMode === 'or' && tags.filter?.size ? tags.filter : null
  // 快捷筛选只覆盖本榜的显示，保留原选择（包括其他榜单的类型），方便再点一次恢复。
  const typeFilter = useMemo(() => (quickType ? new Set([quickType]) : types.filter), [quickType, types.filter])
  const columnFilters = useMemo(
    () => buildColumnFilters(tags.filter, typeFilter, effectiveTagFilterMode),
    [tags.filter, typeFilter, effectiveTagFilterMode],
  )
  const pageIndex = (parsePageInput(pageParam ?? '', Math.ceil(data.length / effectivePageSize)) ?? 1) - 1

  const CellWrapper = ({ children }: { children: React.ReactNode }) => (
    <div className="text-sm break-all whitespace-normal">{children}</div>
  )

  const scrollResultsToTop = useCallback(() => {
    window.requestAnimationFrame(() => {
      const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

      // 翻页后把表格本体拉回视口顶部，避免用户停留在新一页底部。
      tableViewportRef.current?.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'start',
        inline: 'nearest',
      })
    })
  }, [])

  const categoryFilter = useMemo(
    () => ({
      active: quickType,
      toggle(name: string) {
        setQuickType(current => (current === name ? null : name))
        writePage(1, 'replace')
        scrollResultsToTop()
      },
    }),
    [quickType, scrollResultsToTop],
  )

  const columns = useMemo(
    () => [
      columnHelper.accessor('rank', {
        header: () => t('headers.rank'),
        cell: info => <CellWrapper>{info.getValue()}</CellWrapper>,
        size: 80,
      }),
      columnHelper.accessor('gallery_id', {
        header: () => t('headers.gallery_id'),
        cell: info => <CellWrapper>{info.getValue()}</CellWrapper>,
        size: 100,
      }),
      columnHelper.accessor('preview_url', {
        header: () => t('headers.preview_url'),
        cell: info => {
          const url = info.getValue()
          if (!validPreviewUrl(url)) {
            return (
              <CellWrapper>
                <div className="flex aspect-3/4 w-full items-center justify-center rounded bg-zinc-100 text-xs text-zinc-400 dark:bg-zinc-800">
                  No Preview
                </div>
              </CellWrapper>
            )
          }
          return (
            <CellWrapper>
              <div className="w-full">
                <ImageWithSkeleton
                  src={url}
                  alt="预览图"
                  width={info.row.original.preview_width}
                  height={info.row.original.preview_height}
                  className="w-full rounded"
                />
              </div>
            </CellWrapper>
          )
        },
        size: 120,
      }),
      columnHelper.accessor('gallery_name', {
        header: () => t('headers.gallery_name'),
        cell: info => {
          const isPreviewColumnVisible = info.table.getColumn('preview_url')?.getIsVisible() ?? true
          const previewUrl = info.row.original.preview_url
          const previewWidth = info.row.original.preview_width
          const previewHeight = info.row.original.preview_height
          const galleryHref = getGalleryHref(info.row.original, effectiveUseExhentaiGalleryLinks)
          if (!galleryHref) return <CellWrapper>{info.getValue() || `ID ${info.row.original.gallery_id}`}</CellWrapper>

          if (isPreviewColumnVisible || !validPreviewUrl(previewUrl)) {
            return (
              <CellWrapper>
                <Link href={galleryHref} target="_blank" rel="noopener noreferrer">
                  {info.getValue()}
                </Link>
              </CellWrapper>
            )
          }

          return (
            <CellWrapper>
              <ClickableHoverCard
                openDelay={50}
                side="left"
                className="p-1"
                content={
                  <ImageWithSkeleton
                    src={previewUrl}
                    alt={info.getValue() as string}
                    width={previewWidth}
                    height={previewHeight}
                  />
                }
              >
                <div className="w-full">
                  <Link href={galleryHref} target="_blank" rel="noopener noreferrer" className="block w-full break-all">
                    {info.getValue()}
                  </Link>
                  <PreloadImage src={previewUrl} width={previewWidth} height={previewHeight} />
                </div>
              </ClickableHoverCard>
            </CellWrapper>
          )
        },
        size: 250,
      }),
      columnHelper.accessor('gallery_type', {
        header: () => t('headers.gallery_type'),
        cell: info => (
          <CellWrapper>
            <GalleryCategory category={info.getValue()} filter={categoryFilter} />
          </CellWrapper>
        ),
        size: 100,
        filterFn: filterType,
      }),
      columnHelper.accessor(row => getLocalizedTags(row, locale), {
        id: 'tags',
        header: () => t('headers.tags'),
        cell: info => {
          const tags = info.getValue()
          if (!highlightedTags) {
            return <CellWrapper>{tags}</CellWrapper>
          }

          const tagItems = splitTags(tags)

          // 部分标签 + 任一匹配时，用轻量文本高亮标出当前行真正命中的筛选标签。
          return (
            <CellWrapper>
              {tagItems.map((tag, index) => {
                const isSelected = highlightedTags.has(tag)

                return (
                  <React.Fragment key={`${tag}-${index}`}>
                    {index > 0 ? ', ' : null}
                    {isSelected ? (
                      <span className="font-semibold text-zinc-950 dark:text-zinc-50">{tag}</span>
                    ) : (
                      <span className="text-zinc-600 dark:text-zinc-300">{tag}</span>
                    )}
                  </React.Fragment>
                )
              })}
            </CellWrapper>
          )
        },
        size: 300,
        filterFn: filterTags,
      }),
      columnHelper.accessor('published_time', {
        header: () => t('headers.published_time'),
        cell: info => <CellWrapper>{info.getValue()}</CellWrapper>,
        size: 160,
      }),
      columnHelper.accessor('uploader', {
        header: () => t('headers.uploader'),
        cell: info => <CellWrapper>{info.getValue()}</CellWrapper>,
        size: 120,
      }),
      columnHelper.accessor('gallery_length', {
        header: () => t('headers.gallery_length'),
        cell: info => <CellWrapper>{info.getValue()}</CellWrapper>,
        size: 80,
      }),
      columnHelper.accessor('points', {
        header: () => t('headers.points'),
        cell: info => <CellWrapper>{info.getValue() ?? '—'}</CellWrapper>,
        size: 80,
      }),
      columnHelper.accessor('torrents_url', {
        header: () => t('headers.torrents_url'),
        cell: info => (
          <CellWrapper>
            {validTorrentsUrl(info.getValue(), info.row.original.gallery_id) ? (
              <Link
                href={info.getValue() as string}
                target="_blank"
                rel="noopener noreferrer"
                className="link-hover-underline text-blue-600 dark:text-blue-400"
              >
                {t('viewTorrents')}
              </Link>
            ) : (
              '-'
            )}
          </CellWrapper>
        ),
        size: 150,
      }),
    ],
    [categoryFilter, effectiveUseExhentaiGalleryLinks, highlightedTags, locale, t],
  )

  // oxlint-disable-next-line react/incompatible-library -- TanStack Table's useReactTable returns stable function references
  const table = useReactTable({
    data,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    onPaginationChange: updater => {
      const next = typeof updater === 'function' ? updater({ pageIndex, pageSize: effectivePageSize }) : updater
      if (next.pageSize !== effectivePageSize) {
        setPageSize(next.pageSize)
        writePage(1, 'replace')
      } else if (next.pageIndex !== pageIndex) {
        writePage(next.pageIndex + 1, 'push')
      } else {
        return
      }
      scrollResultsToTop()
    },
    onColumnVisibilityChange: setColumnVisibility,
    onColumnSizingChange: setColumnSizing,
    columnResizeMode: 'onChange',
    state: {
      pagination: { pageIndex, pageSize: effectivePageSize },
      columnVisibility: effectiveColumnVisibility,
      columnSizing: effectiveColumnSizing,
      columnFilters,
    },
    autoResetPageIndex: false,
  })

  // 没有存档时才禁用筛选；有存档但筛选无匹配时，用户仍需调整条件。
  const hasArchive = data.length > 0
  const filteredRowCount = table.getFilteredRowModel().rows.length
  const pageCount = table.getPageCount()
  // 首屏按 Cookie 的页长计算。等本地页长和跨榜筛选都恢复后，再校正历史记录里的无效页码。
  useEffect(() => {
    if (hasHydrated && pageParam != null && !parsePageInput(pageParam, pageCount)) {
      writePage(1, 'replace')
    }
  }, [hasHydrated, pageParam, pageCount])
  const isArchiveLayout = effectiveLayout === 'Archive'
  const emptyMessage = hasArchive ? t('noMatchingGalleries') : t('noData')
  const paginationKey = `${effectivePageSize}-${pageIndex}-${filteredRowCount}`

  return (
    <div
      // 图文布局翻页后保留顶部翻页器，Archive 仍定位到表头。
      ref={isArchiveLayout ? undefined : tableViewportRef}
      className={cn(
        'mx-auto mt-6 w-[95%]',
        !isArchiveLayout && (effectiveLayout === 'Thumbnail' ? 'max-w-[1356px]' : 'max-w-[1180px]'),
      )}
    >
      <TableHeaderControls
        table={table}
        layout={effectiveLayout}
        onLayoutChange={setLayout}
        filtersDisabled={!hasArchive}
        columnVisibility={effectiveColumnVisibility}
        selectedTags={tags.selected}
        extractedTags={extractedTags}
        tagFilterMode={effectiveTagFilterMode}
        preserveTagSelection={effectivePreserveTagSelection}
        preserveTypeSelection={effectivePreserveTypeSelection}
        useExhentaiGalleryLinks={effectiveUseExhentaiGalleryLinks}
        onSelectedTagsChange={resetPageOnChange(tags.change)}
        onTagFilterModeChange={resetPageOnChange(setTagFilterMode)}
        onPreserveTagSelectionChange={tags.toggle}
        onPreserveTypeSelectionChange={types.toggle}
        onUseExhentaiGalleryLinksChange={setUseExhentaiGalleryLinks}
        selectedTypes={typeFilter ?? types.selected}
        quickTypeActive={quickType !== null}
        extractedTypes={extractedTypes}
        onSelectedTypesChange={resetPageOnChange(values => {
          setQuickType(null)
          types.change(values)
        })}
      >
        {!isArchiveLayout && filteredRowCount > 0 && <TableQuickPagination key={paginationKey} table={table} />}
      </TableHeaderControls>

      {isArchiveLayout ? (
        <div ref={tableViewportRef} className="w-full overflow-x-auto">
          <Table className="w-full" style={{ tableLayout: 'fixed' }}>
            <TableHeader>
              {table.getHeaderGroups().map(headerGroup => (
                <TableRow key={headerGroup.id}>
                  {headerGroup.headers.map(header => (
                    <TableHead
                      key={header.id}
                      className="relative whitespace-nowrap select-none"
                      style={{
                        width: header.getSize(),
                      }}
                    >
                      <div className="flex items-center justify-between">
                        <span>
                          {header.isPlaceholder
                            ? null
                            : flexRender(header.column.columnDef.header, header.getContext())}
                        </span>
                        {header.column.getCanResize() && (
                          <div
                            onMouseDown={header.getResizeHandler()}
                            onTouchStart={header.getResizeHandler()}
                            className={`absolute top-0 right-0 h-full w-2 cursor-col-resize bg-transparent transition-colors hover:bg-blue-500 ${
                              header.column.getIsResizing() ? 'bg-blue-500' : ''
                            } z-10`}
                            style={{
                              userSelect: 'none',
                              transform: 'translateX(50%)',
                            }}
                          />
                        )}
                      </div>
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {filteredRowCount === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell
                    colSpan={table.getVisibleLeafColumns().length}
                    className="h-36 text-center text-lg font-medium text-zinc-800 dark:text-zinc-200"
                  >
                    {emptyMessage}
                  </TableCell>
                </TableRow>
              ) : (
                table.getRowModel().rows.map(row => (
                  <TableRow key={row.id} className="dark:hover:bg-zinc-700">
                    {row.getVisibleCells().map(cell => (
                      <TableCell
                        key={cell.id}
                        className="py-2 align-top"
                        style={{
                          width: cell.column.getSize(),
                        }}
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      ) : filteredRowCount === 0 ? (
        <div className="grid h-36 place-items-center text-lg font-medium text-zinc-800 dark:text-zinc-200">
          {emptyMessage}
        </div>
      ) : (
        <GalleryLayouts
          key={`${effectiveLayout}-${paginationKey}`}
          layout={effectiveLayout}
          rows={table.getRowModel().rows}
          categoryFilter={categoryFilter}
          highlightedTags={highlightedTags}
          useExhentaiGalleryLinks={effectiveUseExhentaiGalleryLinks}
        />
      )}

      {filteredRowCount > 0 && (
        // 只按分页器自身宽度换行，避免容器查询改变上方悬浮预览的定位基准。
        <div className="@container">
          <TablePagination
            // 切换页码、页长或筛选范围后丢弃尚未提交的跳转输入。
            key={paginationKey}
            table={table}
            totalCount={data.length}
            matchedCount={columnFilters.length ? filteredRowCount : undefined}
          />
        </div>
      )}
    </div>
  )
}
