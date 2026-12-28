'use client'

import { useState, useEffect, useMemo, useRef, useCallback, useSyncExternalStore } from 'react'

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
import { GalleryCategory, type ListPreview } from '@/components/gallery-details'
import { GalleryLayouts } from '@/components/gallery-layouts'
import { ArchiveTags } from '@/components/gallery-tags'
import { ImageWithSkeleton } from '@/components/image-with-skeleton'
import { TableHeaderControls } from '@/components/table-header-controls'
import { TablePagination, TableQuickPagination } from '@/components/table-pagination'
import { useTableStore } from '@/components/table-store-provider'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { getFilterOptions, localizedTags } from '@/lib/gallery-tags'
import { canRenderPreview, getGalleryHref, validTorrentsUrl } from '@/lib/gallery-url'
import { buildColumnFilters, filterTags, filterType } from '@/lib/table-filters'
import { getListPageParam, type ListParams, parsePageInput, writePage } from '@/lib/table-pagination'
import { areAllAndOnlyCurrentItemsSelected, getSelectedCurrentItems } from '@/lib/table-tag-selection'
import { QueryResponseItem } from '@/lib/types'
import { cn } from '@/lib/utils'

interface DataTableProps {
  data: QueryResponseItem[]
  listParams: ListParams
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

const narrowList = '(width < 48rem)'
const touchOnly = '(pointer: coarse) and (any-hover: none)'

// 表格和筛选共用一次监听。纯触屏直接响应点击，窄屏有鼠标时将图片预览放在标题下方。
function getPreviewSide(): ListPreview['side'] | undefined {
  if (window.matchMedia(touchOnly).matches) return undefined
  return window.matchMedia(narrowList).matches ? 'bottom' : 'left'
}

function subscribeToPreviewMedia(notify: () => void) {
  const queries = [narrowList, touchOnly].map(query => window.matchMedia(query))
  for (const query of queries) query.addEventListener('change', notify)
  return () => {
    for (const query of queries) query.removeEventListener('change', notify)
  }
}

// 窄屏下前三行留给排名、名称和标签。隐藏预览列时，左侧的 auto 轨道随内容一起收窄到零。
const archiveCellClasses: Record<string, string> = {
  preview_url:
    'max-md:col-start-1 max-md:row-span-3 max-md:row-start-1 max-md:mr-3 max-md:[&>div]:w-[clamp(4.75rem,24vw,7rem)]',
  rank: "max-md:col-start-2 max-md:font-medium max-md:text-muted-foreground max-md:tabular-nums max-md:[&>div]:before:content-['#']",
  gallery_name: 'max-md:col-start-2 max-md:font-semibold max-md:[&_a]:block',
  tags: 'max-md:col-start-2',
}

// 只在用户更改筛选时回到第一页，避免恢复本地偏好时覆盖 URL 指定的页码。
function resetPageOnChange<T>(change: (value: T) => void) {
  return (value: T) => {
    change(value)
    writePage(1, 'replace')
  }
}

export function DataTable({ data, listParams }: DataTableProps) {
  const t = useTranslations('components.dataTable')
  const locale = useLocale()
  const previewSide = useSyncExternalStore(subscribeToPreviewMedia, getPreviewSide, () => 'left' as const)
  const tableViewportRef = useRef<HTMLDivElement>(null)
  const pageParam = getListPageParam(useSearchParams(), listParams)
  const [quickType, setQuickType] = useState<string | null>(null)
  const {
    tagFilterMode,
    setTagFilterMode,
    layout,
    setLayout,
    pageSize,
    setPageSize,
    columnVisibility,
    setColumnVisibility,
    columnSizing,
    setColumnSizing,
    preserveTagSelection,
    setPreserveTagSelection,
    preserveTypeSelection,
    setPreserveTypeSelection,
    useExhentaiGalleryLinks,
    setUseExhentaiGalleryLinks,
    tagSelectionIntent,
    tagSelectionIntentLocale,
    setTagSelectionIntent,
    typeSelectionIntent,
    setTypeSelectionIntent,
    hasHydrated,
  } = useTableStore()

  // 与 API 共用整榜候选，防止把译名内部的逗号当成分隔符。
  const { tags: extractedTags, types: extractedTypes } = useMemo(() => getFilterOptions(data, locale), [data, locale])

  // 标签选择只在同一语言内复用，类型选择与语言无关。
  useEffect(() => {
    if (tagSelectionIntent !== null && tagSelectionIntentLocale !== locale) setTagSelectionIntent(null)
  }, [locale, tagSelectionIntent, tagSelectionIntentLocale, setTagSelectionIntent])
  const tags = useSelection(
    extractedTags,
    preserveTagSelection,
    tagSelectionIntentLocale === locale ? tagSelectionIntent : null,
    values => setTagSelectionIntent(values, locale),
    setPreserveTagSelection,
  )
  const types = useSelection(
    extractedTypes,
    preserveTypeSelection,
    typeSelectionIntent,
    setTypeSelectionIntent,
    setPreserveTypeSelection,
  )
  const highlightedTags = tagFilterMode === 'or' && tags.filter?.size ? tags.filter : null
  // 快捷筛选只覆盖本榜的显示，保留原选择（包括其他榜单的类型），方便再点一次恢复。
  const typeFilter = useMemo(() => (quickType ? new Set([quickType]) : types.filter), [quickType, types.filter])
  const columnFilters = useMemo(
    () => buildColumnFilters(tags.filter, typeFilter, tagFilterMode),
    [tags.filter, typeFilter, tagFilterMode],
  )
  const pageIndex = (parsePageInput(pageParam ?? '', Math.ceil(data.length / pageSize)) ?? 1) - 1

  const CellWrapper = ({ children }: { children: React.ReactNode }) => (
    <div className="text-sm break-all whitespace-normal max-md:break-normal max-md:wrap-anywhere">{children}</div>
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
          if (!canRenderPreview(url)) {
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
          const galleryHref = getGalleryHref(info.row.original, useExhentaiGalleryLinks)
          if (!galleryHref) return <CellWrapper>{info.getValue() || `ID ${info.row.original.gallery_id}`}</CellWrapper>

          if (isPreviewColumnVisible || !previewSide || !canRenderPreview(previewUrl)) {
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
                side={previewSide}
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
                  <Link
                    href={galleryHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block w-full md:break-all"
                  >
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
      columnHelper.accessor(row => localizedTags(row, locale), {
        id: 'tags',
        header: () => t('headers.tags'),
        cell: info => <ArchiveTags tags={info.getValue()} selectedTags={tags.filter} mode={tagFilterMode} />,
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
    [categoryFilter, useExhentaiGalleryLinks, previewSide, tags.filter, tagFilterMode, locale, t],
  )

  // oxlint-disable-next-line react/incompatible-library -- TanStack Table's useReactTable returns stable function references
  const table = useReactTable({
    data,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    onPaginationChange: updater => {
      const next = typeof updater === 'function' ? updater({ pageIndex, pageSize }) : updater
      if (next.pageSize !== pageSize) {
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
      pagination: { pageIndex, pageSize },
      columnVisibility,
      columnSizing,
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
  const isArchiveLayout = layout === 'Archive'
  const emptyMessage = hasArchive ? t('noMatchingGalleries') : t('noData')
  const paginationKey = `${pageSize}-${pageIndex}-${filteredRowCount}`

  return (
    <div
      // 图文布局翻页后保留顶部翻页器，Archive 仍定位到表头。
      ref={isArchiveLayout ? undefined : tableViewportRef}
      className={cn(
        'mx-auto mt-6 w-[95%] max-sm:mt-0',
        !isArchiveLayout && (layout === 'Thumbnail' ? 'max-w-[1356px]' : 'max-w-[1180px]'),
      )}
    >
      <TableHeaderControls
        table={table}
        layout={layout}
        onLayoutChange={setLayout}
        filtersDisabled={!hasArchive}
        showFilterHints={previewSide !== undefined}
        columnVisibility={columnVisibility}
        selectedTags={tags.selected}
        extractedTags={extractedTags}
        tagFilterMode={tagFilterMode}
        preserveTagSelection={preserveTagSelection}
        preserveTypeSelection={preserveTypeSelection}
        useExhentaiGalleryLinks={useExhentaiGalleryLinks}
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
          <Table className="w-full max-md:block max-md:border-t" style={{ tableLayout: 'fixed' }}>
            <TableHeader className="max-md:hidden">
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
            <TableBody className="max-md:block">
              {filteredRowCount === 0 ? (
                <TableRow className="hover:bg-transparent max-md:block">
                  <TableCell
                    colSpan={table.getVisibleLeafColumns().length}
                    className="h-36 text-center text-lg font-medium text-zinc-800 max-md:grid max-md:place-items-center dark:text-zinc-200"
                  >
                    {emptyMessage}
                  </TableCell>
                </TableRow>
              ) : (
                table.getRowModel().rows.map(row => (
                  <TableRow
                    key={row.id}
                    className="max-md:grid max-md:grid-cols-[auto_minmax(0,1fr)] max-md:grid-rows-[auto_auto_1fr] max-md:items-start max-md:px-1 max-md:py-3 dark:hover:bg-zinc-700"
                  >
                    {row.getVisibleCells().map(cell => {
                      const primary = archiveCellClasses[cell.column.id]
                      return (
                        <TableCell
                          key={cell.id}
                          className={cn(
                            'py-2 align-top max-md:w-auto! max-md:min-w-0 max-md:p-0',
                            primary ?? 'max-md:order-last max-md:col-span-full max-md:mt-1 max-md:flex max-md:gap-2',
                          )}
                          style={{ width: cell.column.getSize() }}
                        >
                          {!primary && (
                            <span className="w-20 shrink-0 text-muted-foreground md:hidden">
                              {t(`headers.${cell.column.id}`)}
                            </span>
                          )}
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </TableCell>
                      )
                    })}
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
          key={`${layout}-${paginationKey}`}
          layout={layout}
          rows={table.getRowModel().rows}
          categoryFilter={categoryFilter}
          highlightedTags={highlightedTags}
          previewSide={previewSide}
          useExhentaiGalleryLinks={useExhentaiGalleryLinks}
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
