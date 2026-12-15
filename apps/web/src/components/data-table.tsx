'use client'

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'

import Image from 'next/image'
import Link from 'next/link'

import {
  useReactTable,
  getCoreRowModel,
  getPaginationRowModel,
  getFilteredRowModel,
  createColumnHelper,
  flexRender,
  ColumnFiltersState,
} from '@tanstack/react-table'
import { useLocale, useTranslations } from 'next-intl'

import { ImageWithSkeleton } from '@/components/image-with-skeleton'
import { TableHeaderControls } from '@/components/table-header-controls'
import { TablePagination } from '@/components/table-pagination'
import { HoverCard, HoverCardTrigger, HoverCardContent } from '@/components/ui/hover-card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { rewriteGalleryUrlForExhentai } from '@/lib/gallery-url'
import { hydrateTableStoreOnce, useTableStore } from '@/lib/stores/table-store'
import { type TablePreferences } from '@/lib/table-preferences'
import {
  areAllAndOnlyCurrentItemsSelected,
  areAllCurrentItemsSelected,
  areAllAndOnlyCurrentTagsSelected,
  areAllCurrentTagsSelected,
  getSelectedCurrentItems,
  getSelectedCurrentTags,
} from '@/lib/table-tag-selection'
import { QueryResponseItem } from '@/lib/types'

interface DataTableProps {
  data: QueryResponseItem[]
  initialPreferences: TablePreferences
}

function buildColumnFilters({
  selectedTags,
  extractedTags,
  tagFilterMode,
  selectedTypes,
  extractedTypes,
}: {
  selectedTags: Set<string>
  extractedTags: string[]
  tagFilterMode: 'or' | 'and'
  selectedTypes: Set<string>
  extractedTypes: string[]
}): ColumnFiltersState {
  return [
    {
      id: 'tags',
      value: {
        values: Array.from(selectedTags),
        allSelected: areAllCurrentTagsSelected(selectedTags, extractedTags),
        mode: tagFilterMode,
      },
    },
    {
      id: 'gallery_type',
      value: {
        values: Array.from(selectedTypes),
        allSelected: areAllCurrentItemsSelected(selectedTypes, extractedTypes),
      },
    },
  ]
}

// 隐藏图片预加载组件
const PreloadImage = ({
  src,
  width,
  height,
}: {
  src: string
  width: number | null
  height: number | null
}) => {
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

function splitTags(tags: string): string[] {
  return tags
    .split(/\s*,\s*/)
    .map(tag => tag.trim())
    .filter(tag => tag)
}

export function DataTable({ data, initialPreferences }: DataTableProps) {
  const t = useTranslations('components.dataTable')
  const locale = useLocale()
  const tableViewportRef = useRef<HTMLDivElement>(null)
  const [pageIndex, setPageIndex] = useState(0)
  const tagFilterMode = useTableStore(s => s.tagFilterMode)
  const setTagFilterMode = useTableStore(s => s.setTagFilterMode)

  // 来自全局表格偏好的持久化状态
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
    void hydrateTableStoreOnce()
  }, [])

  // 在客户端持久化状态恢复前，先使用 server 传下来的首屏偏好，避免默认列闪一下。
  const effectiveTagFilterMode = hasHydrated ? tagFilterMode : initialPreferences.tagFilterMode
  const effectivePageSize = hasHydrated ? pageSize : initialPreferences.pageSize
  const effectiveColumnVisibility = hasHydrated
    ? columnVisibility
    : initialPreferences.columnVisibility
  const effectiveColumnSizing = hasHydrated
    ? columnSizing
    : initialPreferences.columnSizing
  const effectivePreserveTagSelection = hasHydrated
    ? preserveTagSelection
    : initialPreferences.preserveTagSelection
  const effectivePreserveTypeSelection = hasHydrated
    ? preserveTypeSelection
    : initialPreferences.preserveTypeSelection
  const effectiveUseExhentaiGalleryLinks = hasHydrated
    ? useExhentaiGalleryLinks
    : initialPreferences.useExhentaiGalleryLinks

  // 提取当前语言下的唯一标签；中文翻译缺失时回退英文 tags，避免筛选丢行。
  const extractedTags = useMemo(() => {
    const tagSet = new Set<string>()
    data.forEach((item) => {
      const tags = getLocalizedTags(item, locale)
      if (tags) {
        tags.split(/\s*,\s*/).forEach((tag) => {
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
    data.forEach((item) => {
      if (item.gallery_type && item.gallery_type.trim()) {
        typeSet.add(item.gallery_type.trim())
      }
    })
    return Array.from(typeSet).sort()
  }, [data])

  const [selectedTags, setSelectedTags] = useState<Set<string>>(() => {
    if (
      effectivePreserveTagSelection
      && tagSelectionIntent !== null
      && tagSelectionIntentLocale === locale
    ) {
      return new Set(tagSelectionIntent)
    }

    return new Set(extractedTags)
  })
  const [selectedTypes, setSelectedTypes] = useState<Set<string>>(() => {
    if (effectivePreserveTypeSelection && typeSelectionIntent !== null) {
      return new Set(typeSelectionIntent)
    }

    return new Set(extractedTypes)
  })
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>(() =>
    buildColumnFilters({
      selectedTags,
      extractedTags,
      tagFilterMode: effectiveTagFilterMode,
      selectedTypes,
      extractedTypes,
    }))

  // 数据集或语言变化时，仅恢复同语言的显式标签意图，否则用当前语言标签重建选择。
  useEffect(() => {
    if (!effectivePreserveTagSelection || tagSelectionIntent === null) {
      setSelectedTags(new Set(extractedTags))
      return
    }

    if (tagSelectionIntentLocale !== locale) {
      setTagSelectionIntent(null)
      setSelectedTags(new Set(extractedTags))
      return
    }

    setSelectedTags(new Set(tagSelectionIntent))
  }, [
    effectivePreserveTagSelection,
    extractedTags,
    locale,
    setTagSelectionIntent,
    tagSelectionIntent,
    tagSelectionIntentLocale,
  ])

  // 数据集变化时，类型筛选按独立 intent 恢复；未开启保留时仍回到当前榜单全选。
  useEffect(() => {
    if (!effectivePreserveTypeSelection || typeSelectionIntent === null) {
      setSelectedTypes(new Set(extractedTypes))
      return
    }

    setSelectedTypes(new Set(typeSelectionIntent))
  }, [effectivePreserveTypeSelection, extractedTypes, typeSelectionIntent])

  // 更新列过滤器（加入模式与全选状态，切换 OR/AND/全选都会触发重算）
  useEffect(() => {
    setColumnFilters(buildColumnFilters({
      selectedTags,
      extractedTags,
      tagFilterMode: effectiveTagFilterMode,
      selectedTypes,
      extractedTypes,
    }))
  }, [selectedTags, extractedTags, effectiveTagFilterMode, selectedTypes, extractedTypes])
  // 数据变化时重置页码，避免跨数据集残留页码
  useEffect(() => {
    setPageIndex(0)
  }, [data])

  const CellWrapper = ({ children }: { children: React.ReactNode }) => (
    <div className="text-sm break-all whitespace-normal">
      {children}
    </div>
  )

  const handleSelectedTagsChange = (tags: Set<string>) => {
    setSelectedTags(tags)

    if (!effectivePreserveTagSelection) {
      return
    }

    const isPlainCurrentAllSelected = areAllAndOnlyCurrentTagsSelected(tags, extractedTags)
    setTagSelectionIntent(isPlainCurrentAllSelected ? null : Array.from(tags), locale)
  }

  const handlePreserveTagSelectionChange = (preserve: boolean) => {
    setPreserveTagSelection(preserve)

    if (!preserve) {
      const currentSelectedTags = getSelectedCurrentTags(selectedTags, extractedTags)
      const hasMissingSelectedTags = currentSelectedTags.length !== selectedTags.size
      setTagSelectionIntent(null)
      if (hasMissingSelectedTags) {
        setSelectedTags(new Set(currentSelectedTags.length > 0 ? currentSelectedTags : extractedTags))
      }
      return
    }

    const isPlainCurrentAllSelected = areAllAndOnlyCurrentTagsSelected(selectedTags, extractedTags)
    setTagSelectionIntent(isPlainCurrentAllSelected ? null : Array.from(selectedTags), locale)
  }

  const handleSelectedTypesChange = (types: Set<string>) => {
    setSelectedTypes(types)

    if (!effectivePreserveTypeSelection) {
      return
    }

    const isPlainCurrentAllSelected = areAllAndOnlyCurrentItemsSelected(types, extractedTypes)
    setTypeSelectionIntent(isPlainCurrentAllSelected ? null : Array.from(types))
  }

  const handlePreserveTypeSelectionChange = (preserve: boolean) => {
    setPreserveTypeSelection(preserve)

    if (!preserve) {
      const currentSelectedTypes = getSelectedCurrentItems(selectedTypes, extractedTypes)
      const hasMissingSelectedTypes = currentSelectedTypes.length !== selectedTypes.size
      setTypeSelectionIntent(null)
      if (hasMissingSelectedTypes) {
        setSelectedTypes(new Set(currentSelectedTypes.length > 0 ? currentSelectedTypes : extractedTypes))
      }
      return
    }

    const isPlainCurrentAllSelected = areAllAndOnlyCurrentItemsSelected(selectedTypes, extractedTypes)
    setTypeSelectionIntent(isPlainCurrentAllSelected ? null : Array.from(selectedTypes))
  }

  const allCurrentTagsSelected = areAllCurrentTagsSelected(selectedTags, extractedTags)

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

  const columns = useMemo(() => ([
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
      cell: (info) => {
        const url = info.getValue() as string
        if (url === 'unavailable') {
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
      cell: (info) => {
        const isPreviewColumnVisible = info.table.getColumn('preview_url')?.getIsVisible() ?? true
        const previewUrl = info.row.original.preview_url
        const previewWidth = info.row.original.preview_width
        const previewHeight = info.row.original.preview_height
        const hasPreview = previewUrl && previewUrl !== 'unavailable'
        const galleryHref = rewriteGalleryUrlForExhentai(
          info.row.original.gallery_url as string,
          effectiveUseExhentaiGalleryLinks,
        )

        if (isPreviewColumnVisible || !hasPreview) {
          return (
            <CellWrapper>
              <Link
                href={galleryHref}
                target="_blank"
                rel="noopener noreferrer"
              >
                {info.getValue()}
              </Link>
            </CellWrapper>
          )
        }

        return (
          <CellWrapper>
            <HoverCard openDelay={50} closeDelay={100}>
              <HoverCardTrigger asChild>
                <div className="w-full">
                  <Link
                    href={galleryHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block w-full break-all"
                  >
                    {info.getValue()}
                  </Link>
                  <PreloadImage src={previewUrl} width={previewWidth} height={previewHeight} />
                </div>
              </HoverCardTrigger>
              <HoverCardContent side="left" className="p-1">
                <ImageWithSkeleton
                  src={previewUrl}
                  alt={info.getValue() as string}
                  width={previewWidth}
                  height={previewHeight}
                />
              </HoverCardContent>
            </HoverCard>
          </CellWrapper>
        )
      },
      size: 250,
    }),
    columnHelper.accessor('gallery_type', {
      header: () => t('headers.gallery_type'),
      cell: info => <CellWrapper>{info.getValue()}</CellWrapper>,
      size: 100,
      filterFn: (row, columnId, filterValue: { values: string[], allSelected: boolean }) => {
        const type = row.getValue(columnId) as string
        if (!type) return false

        const selected = new Set(filterValue.values)

        // 全选：显示所有行；空选：不显示任何行
        if (filterValue.allSelected) return true
        if (selected.size === 0) return false

        return selected.has(type.trim())
      },
    }),
    columnHelper.accessor(row => getLocalizedTags(row, locale), {
      id: 'tags',
      header: () => t('headers.tags'),
      cell: (info) => {
        const tags = info.getValue()
        const shouldEmphasizeSelectedTags = effectiveTagFilterMode === 'or'
          && selectedTags.size > 0
          && !allCurrentTagsSelected

        if (!shouldEmphasizeSelectedTags) {
          return <CellWrapper>{tags}</CellWrapper>
        }

        const tagItems = splitTags(tags)

        // 部分标签 + 任一匹配时，用轻量文本高亮标出当前行真正命中的筛选标签。
        return (
          <CellWrapper>
            {tagItems.map((tag, index) => {
              const isSelected = selectedTags.has(tag)

              return (
                <React.Fragment key={`${tag}-${index}`}>
                  {index > 0 ? ', ' : null}
                  {isSelected
                    ? (
                        <span className="font-semibold text-zinc-950 dark:text-zinc-50">
                          {tag}
                        </span>
                      )
                    : (
                        <span className="text-zinc-600 dark:text-zinc-300">
                          {tag}
                        </span>
                      )}
                </React.Fragment>
              )
            })}
          </CellWrapper>
        )
      },
      size: 300,
      filterFn: (row, columnId, filterValue: { values: string[], allSelected: boolean, mode: 'or' | 'and' }) => {
        const tags = row.getValue(columnId) as string
        if (!tags) return false

        const itemTags = splitTags(tags)

        const selected = new Set(filterValue.values)

        // 全选：显示所有行；空选：不显示任何行
        if (filterValue.allSelected) return true
        if (selected.size === 0) return false

        if (filterValue.mode === 'or') {
          // 这一行的标签里，有任意一个被选中就展示这一行
          for (const t of itemTags) {
            if (selected.has(t)) return true
          }
          return false
        }
        // AND：这一行的标签里，全部被选中才展示这一行
        for (const t of itemTags) {
          if (!selected.has(t)) return false
        }
        return true
      },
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
      cell: info => <CellWrapper>{info.getValue()}</CellWrapper>,
      size: 80,
    }),
    columnHelper.accessor('torrents_url', {
      header: () => t('headers.torrents_url'),
      cell: info => (
        <CellWrapper>
          {info.getValue()
            ? (
                <Link
                  href={info.getValue() as string}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="link-hover-underline text-blue-600 dark:text-blue-400"
                >
                  {t('headers.torrents_url')}
                </Link>
              )
            : '-'}
        </CellWrapper>
      ),
      size: 80,
    }),
  ]), [allCurrentTagsSelected, effectiveTagFilterMode, effectiveUseExhentaiGalleryLinks, locale, selectedTags, t])

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Table's useReactTable returns stable function references
  const table = useReactTable({
    data,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    onPaginationChange: (updater) => {
      const next = typeof updater === 'function'
        ? updater({ pageIndex, pageSize: effectivePageSize })
        : updater
      const shouldScrollToTop = next.pageIndex !== pageIndex || next.pageSize !== effectivePageSize

      if (next.pageSize !== effectivePageSize) {
        setPageSize(next.pageSize)
        setPageIndex(0)
      }
      else {
        setPageIndex(next.pageIndex)
      }

      if (shouldScrollToTop) {
        scrollResultsToTop()
      }
    },
    onColumnVisibilityChange: setColumnVisibility,
    onColumnSizingChange: setColumnSizing,
    onColumnFiltersChange: setColumnFilters,
    columnResizeMode: 'onChange',
    state: {
      pagination: { pageIndex, pageSize: effectivePageSize },
      columnVisibility: effectiveColumnVisibility,
      columnSizing: effectiveColumnSizing,
      columnFilters,
    },
    manualPagination: false,
  })

  // 没有存档时才禁用筛选；有存档但筛选无匹配时，用户仍需调整条件。
  const hasArchive = data.length > 0
  const filteredRowCount = table.getFilteredRowModel().rows.length

  return (
    <div className="mx-auto mt-6 w-full max-w-[95%]">
      <TableHeaderControls
        table={table}
        filtersDisabled={!hasArchive}
        columnVisibility={effectiveColumnVisibility}
        selectedTags={selectedTags}
        extractedTags={extractedTags}
        tagFilterMode={effectiveTagFilterMode}
        preserveTagSelection={effectivePreserveTagSelection}
        preserveTypeSelection={effectivePreserveTypeSelection}
        useExhentaiGalleryLinks={effectiveUseExhentaiGalleryLinks}
        onSelectedTagsChange={handleSelectedTagsChange}
        onTagFilterModeChange={setTagFilterMode}
        onPreserveTagSelectionChange={handlePreserveTagSelectionChange}
        onPreserveTypeSelectionChange={handlePreserveTypeSelectionChange}
        onUseExhentaiGalleryLinksChange={setUseExhentaiGalleryLinks}
        selectedTypes={selectedTypes}
        extractedTypes={extractedTypes}
        onSelectedTypesChange={handleSelectedTypesChange}
      />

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
                          : flexRender(
                              header.column.columnDef.header,
                              header.getContext(),
                            )}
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
            {filteredRowCount === 0
              ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell
                      colSpan={table.getVisibleLeafColumns().length}
                      className="h-36 text-center text-lg font-medium text-zinc-800 dark:text-zinc-200"
                    >
                      {hasArchive ? t('noMatchingGalleries') : t('noData')}
                    </TableCell>
                  </TableRow>
                )
              : (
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

      {filteredRowCount > 0 && (
        <TablePagination<QueryResponseItem>
          // pageSize 变化后强制重建分页组件，避免旧页码和新分页大小短暂串状态。
          key={`${effectivePageSize}-${pageIndex}-${filteredRowCount}`}
          table={table}
          content={{
            itemsPerPage: t('itemsPerPage'),
            page: t('page'),
            of: t('of'),
          }}
        />
      )}
    </div>
  )
}
