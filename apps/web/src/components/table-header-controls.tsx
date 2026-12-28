'use client'

import React, { useMemo, useState } from 'react'

import { Table, VisibilityState } from '@tanstack/react-table'
import { ExternalLink, Filter, LayoutTemplate, Search, Settings, Tags, X } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { ClickableHoverCard } from '@/components/clickable-hover-card'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { VirtualizedFilterList } from '@/components/virtualized-filter-list'
import { searchTags } from '@/lib/gallery-tags'
import { isTableLayout, TABLE_LAYOUTS, type TableLayout } from '@/lib/table-preferences'
import {
  getSelectedCurrentItemCount,
  getSelectedCurrentTagCount,
  prioritizeSelectedItems,
  prioritizeSelectedTags,
} from '@/lib/table-tag-selection'
import { cn } from '@/lib/utils'

const tagFilterModes = [
  { mode: 'or', label: 'matchAnyShort', hint: 'matchAnyHint' },
  { mode: 'and', label: 'matchAllShort', hint: 'matchAllHint' },
] as const

type TagFilterMode = (typeof tagFilterModes)[number]['mode']

// Radix 根据触发按钮的位置选择上下方向，短屏只给候选列表分配面板剩余的高度。
const panelBounds =
  'max-md:max-h-(--radix-popover-content-available-height) max-md:overflow-y-auto max-md:overscroll-contain'
const filterPanel = cn(
  panelBounds,
  'w-75 bg-zinc-50 max-md:flex max-md:w-[min(22rem,95vw)] max-md:flex-col max-md:p-3 dark:bg-zinc-800',
)

interface TableHeaderControlsProps<TData> {
  table: Table<TData>
  layout: TableLayout
  onLayoutChange: (layout: TableLayout) => void
  children?: React.ReactNode
  filtersDisabled: boolean
  showFilterHints: boolean
  columnVisibility: VisibilityState
  selectedTags: Set<string>
  extractedTags: string[]
  tagFilterMode: TagFilterMode
  preserveTagSelection: boolean
  preserveTypeSelection: boolean
  useExhentaiGalleryLinks: boolean
  onSelectedTagsChange: (tags: Set<string> | null) => void
  onTagFilterModeChange: (mode: TagFilterMode) => void
  onPreserveTagSelectionChange: (preserve: boolean) => void
  onPreserveTypeSelectionChange: (preserve: boolean) => void
  onUseExhentaiGalleryLinksChange: (enabled: boolean) => void
  selectedTypes: Set<string>
  quickTypeActive: boolean
  extractedTypes: string[]
  onSelectedTypesChange: (types: Set<string> | null) => void
}

function LayoutSelect({ layout, onChange }: { layout: TableLayout; onChange: (layout: TableLayout) => void }) {
  const t = useTranslations('components.dataTable')
  return (
    <Select value={layout} onValueChange={value => isTableLayout(value) && onChange(value)}>
      <SelectTrigger
        title={t('layout')}
        className={cn(
          'w-auto bg-zinc-50 font-medium max-sm:gap-1 sm:min-w-48 sm:pl-4 dark:bg-zinc-800',
          layout === 'Archive' && 'max-sm:col-span-2',
        )}
      >
        <LayoutTemplate className={cn('size-4', layout === 'Archive' && 'max-[24rem]:hidden')} />
        <span className="max-sm:sr-only sm:mx-3">{t('layout')}</span>
        <span className="mr-auto text-zinc-500 sm:pr-0.5 dark:text-zinc-400">
          <SelectValue>{layout}</SelectValue>
        </span>
      </SelectTrigger>
      <SelectContent align="end" className="w-(--radix-select-trigger-width) min-w-48 bg-zinc-50 dark:bg-zinc-800">
        {TABLE_LAYOUTS.map(value => (
          <React.Fragment key={value}>
            <SelectItem
              value={value}
              className="focus:bg-zinc-100 data-[state=checked]:bg-zinc-100 dark:focus:bg-zinc-700 dark:data-[state=checked]:bg-zinc-700"
            >
              {value}
              {value === 'Archive' && (
                <span className="absolute right-3 text-xs font-medium text-zinc-500 dark:text-zinc-400">
                  {t('archiveTable')}
                </span>
              )}
            </SelectItem>
            {value === 'Archive' && <SelectSeparator className="mx-1 bg-zinc-200 dark:bg-zinc-700" />}
          </React.Fragment>
        ))}
      </SelectContent>
    </Select>
  )
}

export function TableHeaderControls<TData>({
  table,
  layout,
  onLayoutChange,
  children,
  filtersDisabled,
  showFilterHints,
  columnVisibility,
  selectedTags,
  extractedTags,
  tagFilterMode,
  preserveTagSelection,
  preserveTypeSelection,
  useExhentaiGalleryLinks,
  onSelectedTagsChange,
  onTagFilterModeChange,
  onPreserveTagSelectionChange,
  onPreserveTypeSelectionChange,
  onUseExhentaiGalleryLinksChange,
  selectedTypes,
  quickTypeActive,
  extractedTypes,
  onSelectedTypesChange,
}: TableHeaderControlsProps<TData>) {
  const t = useTranslations('components.dataTable')

  // Popover 打开状态
  const [typePopoverOpen, setTypePopoverOpen] = useState(false)
  const [tagPopoverOpen, setTagPopoverOpen] = useState(false)
  const [openTargetPopoverOpen, setOpenTargetPopoverOpen] = useState(false)
  const [tagSearch, setTagSearch] = useState('')

  // 类型保留允许存在当前榜单外的历史选择，计数时只把当前榜单内命中的类型算进 current/total。
  const selectedCurrentTypeCount = useMemo(
    () => getSelectedCurrentItemCount(selectedTypes, extractedTypes),
    [extractedTypes, selectedTypes],
  )
  const missingSelectedTypeCount = Math.max(0, selectedTypes.size - selectedCurrentTypeCount)
  const missingSelectedTypeLabel = missingSelectedTypeCount > 0 ? ` +${missingSelectedTypeCount}` : ''
  const hasActiveTypeFilter =
    !filtersDisabled
    && (quickTypeActive || missingSelectedTypeCount > 0 || selectedCurrentTypeCount !== extractedTypes.length)
  const typeFilterButtonLabel = hasActiveTypeFilter
    ? `${t('headers.gallery_type')} ${selectedCurrentTypeCount}/${extractedTypes.length}${missingSelectedTypeLabel}`
    : t('typeFilter')
  const orderedTypes = useMemo(
    () => prioritizeSelectedItems(extractedTypes, selectedTypes),
    [extractedTypes, selectedTypes],
  )

  // 保留标签筛选会带来当前榜单外的标签，这里拆开当前可见选中数和额外保留数用于计数展示。
  const selectedCurrentTagCount = useMemo(
    () => getSelectedCurrentTagCount(selectedTags, extractedTags),
    [extractedTags, selectedTags],
  )
  const missingSelectedTagCount = Math.max(0, selectedTags.size - selectedCurrentTagCount)
  const missingSelectedTagLabel = missingSelectedTagCount > 0 ? ` +${missingSelectedTagCount}` : ''

  // 当前数据存在筛选差异，或有跨数据集保留的缺失标签时，才把筛选数量外显到按钮上。
  const hasActiveTagFilter =
    !filtersDisabled && (missingSelectedTagCount > 0 || selectedCurrentTagCount !== extractedTags.length)
  const tagFilterButtonLabel = hasActiveTagFilter
    ? `${t('headers.tags')} ${selectedCurrentTagCount}/${extractedTags.length}${missingSelectedTagLabel}`
    : t('tagFilter')

  // 搜索只缩小标签弹窗中的可见选项，不改变表格实际筛选条件。
  const filteredTags = useMemo(() => searchTags(extractedTags, tagSearch), [extractedTags, tagSearch])
  const orderedFilteredTags = useMemo(
    () => prioritizeSelectedTags(filteredTags, selectedTags),
    [filteredTags, selectedTags],
  )

  const handleTagPopoverOpenChange = (open: boolean) => {
    setTagPopoverOpen(open)
    if (!open) {
      setTagSearch('')
    }
  }

  const handleGalleryOpenTargetChange = (enabled: boolean) => {
    onUseExhentaiGalleryLinksChange(enabled)
    setOpenTargetPopoverOpen(false)
  }

  return (
    <div className="mb-4 flex flex-wrap items-center justify-end gap-2">
      {children}
      <div
        className={cn(
          'flex flex-wrap items-center justify-end gap-2 max-sm:grid max-sm:w-full max-sm:[&>button]:gap-1.5 max-sm:[&>button]:px-1.5',
          layout === 'Archive' ? 'max-sm:grid-cols-6' : 'max-sm:grid-cols-2',
        )}
      >
        {/* 类型筛选器 */}
        <Popover open={typePopoverOpen} onOpenChange={setTypePopoverOpen}>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              disabled={filtersDisabled}
              className={cn(
                'bg-zinc-50 disabled:opacity-45 dark:bg-zinc-800',
                layout === 'Archive' && 'max-sm:col-span-3',
                hasActiveTypeFilter
                  ? 'border-zinc-400 bg-zinc-100 text-zinc-900 shadow-sm hover:bg-zinc-200 dark:border-zinc-500 dark:bg-zinc-700 dark:text-zinc-100 dark:hover:bg-zinc-700/80'
                  : null,
              )}
            >
              <Filter className="size-4 sm:mr-2" />
              <span className="truncate">{typeFilterButtonLabel}</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" collisionPadding={8} className={filterPanel}>
            <div className="space-y-2 max-md:contents">
              <div className="flex items-center justify-between max-md:[&_button]:h-8 max-md:[&_button]:px-2">
                <h4 className="leading-none font-medium text-zinc-900 dark:text-zinc-100">
                  {t('typeFilter')}
                  <span className="ml-2 text-xs text-zinc-500 dark:text-zinc-400">
                    {selectedCurrentTypeCount}/{extractedTypes.length}
                    {missingSelectedTypeLabel}
                  </span>
                </h4>
                <div className="flex items-center gap-2">
                  <Button variant="ghost" size="sm" onClick={() => onSelectedTypesChange(null)} className="h-6 text-xs">
                    {t('selectAll')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onSelectedTypesChange(new Set())}
                    className="h-6 text-xs"
                  >
                    {t('clear')}
                  </Button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 px-1">
                <div className="min-w-0">
                  <label
                    htmlFor="preserve-type-selection"
                    className="block cursor-pointer text-xs leading-none font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    {t('preserveTypeSelection')}
                  </label>
                  {missingSelectedTypeCount > 0 ? (
                    <div className="mt-0.5 text-[11px] leading-none text-zinc-500 dark:text-zinc-400">
                      {t('preservedMissingTypes', { count: missingSelectedTypeCount })}
                    </div>
                  ) : null}
                </div>
                <Switch
                  id="preserve-type-selection"
                  checked={preserveTypeSelection}
                  onCheckedChange={onPreserveTypeSelectionChange}
                  className="h-4 w-8 shrink-0 data-[state=checked]:bg-zinc-900 dark:data-[state=checked]:bg-zinc-100 [&>span]:size-3 data-[state=checked]:[&>span]:translate-x-4"
                />
              </div>

              <VirtualizedFilterList
                items={orderedTypes}
                selectedItems={selectedTypes}
                onSelectionChange={onSelectedTypesChange}
                idPrefix="type"
              />
            </div>
          </PopoverContent>
        </Popover>

        {/* 标签筛选器 */}
        <Popover open={tagPopoverOpen} onOpenChange={handleTagPopoverOpenChange}>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              disabled={filtersDisabled}
              className={cn(
                'bg-zinc-50 disabled:opacity-45 dark:bg-zinc-800',
                layout === 'Archive' && 'max-sm:col-span-3',
                hasActiveTagFilter
                  ? 'border-zinc-400 bg-zinc-100 text-zinc-900 shadow-sm hover:bg-zinc-200 dark:border-zinc-500 dark:bg-zinc-700 dark:text-zinc-100 dark:hover:bg-zinc-700/80'
                  : null,
              )}
            >
              <Tags className="size-4 sm:mr-2" />
              <span className="truncate">{tagFilterButtonLabel}</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" collisionPadding={8} className={filterPanel}>
            <div className="space-y-2 max-md:contents">
              <div className="flex items-center justify-between max-md:[&_button]:h-8 max-md:[&_button]:px-2">
                <h4 className="leading-none font-medium text-zinc-900 dark:text-zinc-100">
                  {t('tagFilter')}
                  <span className="ml-2 text-xs text-zinc-500 dark:text-zinc-400">
                    {selectedCurrentTagCount}/{extractedTags.length}
                    {missingSelectedTagLabel}
                  </span>
                </h4>
                <div className="flex items-center gap-2">
                  <Button variant="ghost" size="sm" onClick={() => onSelectedTagsChange(null)} className="h-6 text-xs">
                    {t('selectAll')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onSelectedTagsChange(new Set())}
                    className="h-6 text-xs"
                  >
                    {t('clear')}
                  </Button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 px-1">
                <div className="min-w-0">
                  <label
                    htmlFor="preserve-tag-selection"
                    className="block cursor-pointer text-xs leading-none font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    {t('preserveTagSelection')}
                  </label>
                  {missingSelectedTagCount > 0 ? (
                    <div className="mt-0.5 text-[11px] leading-none text-zinc-500 dark:text-zinc-400">
                      {t('preservedMissingTags', { count: missingSelectedTagCount })}
                    </div>
                  ) : null}
                </div>
                <Switch
                  id="preserve-tag-selection"
                  checked={preserveTagSelection}
                  onCheckedChange={onPreserveTagSelectionChange}
                  className="h-4 w-8 shrink-0 data-[state=checked]:bg-zinc-900 dark:data-[state=checked]:bg-zinc-100 [&>span]:size-3 data-[state=checked]:[&>span]:translate-x-4"
                />
              </div>

              {/* 标签匹配模式只影响标签筛选，因此放在标签弹窗内部。 */}
              <div className="inline-flex self-start rounded-md border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-700 dark:bg-zinc-800">
                {tagFilterModes.map(({ mode, label, hint }) => (
                  <ClickableHoverCard
                    key={mode}
                    disabled={!showFilterHints}
                    openDelay={80}
                    side="bottom"
                    align="start"
                    sideOffset={6}
                    className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1.5 text-xs leading-tight text-zinc-700 shadow-sm dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                    content={t(hint)}
                  >
                    <Button
                      variant={tagFilterMode === mode ? 'default' : 'ghost'}
                      size="sm"
                      className={cn(
                        'h-7 px-2.5 text-xs max-md:h-8',
                        tagFilterMode !== mode && 'text-zinc-700 dark:text-zinc-300',
                      )}
                      onClick={() => onTagFilterModeChange(mode)}
                    >
                      {t(label)}
                    </Button>
                  </ClickableHoverCard>
                ))}
              </div>

              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-zinc-400" />
                <input
                  type="search"
                  value={tagSearch}
                  onChange={event => setTagSearch(event.target.value)}
                  placeholder={t('tagSearchPlaceholder')}
                  className="h-8 w-full rounded-md border border-input bg-zinc-50 pr-8 pl-7 text-xs text-zinc-900 ring-offset-background transition-colors outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-none max-md:h-9 max-md:text-base dark:bg-zinc-800 dark:text-zinc-100 [&::-webkit-search-cancel-button]:appearance-none"
                />
                {tagSearch ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setTagSearch('')}
                    className="absolute top-1/2 right-1 size-6 -translate-y-1/2 p-0 text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                  >
                    <X className="size-3.5" />
                  </Button>
                ) : null}
              </div>

              <VirtualizedFilterList
                items={orderedFilteredTags}
                selectedItems={selectedTags}
                onSelectionChange={onSelectedTagsChange}
                idPrefix="tag"
                emptyMessage={t('noMatchingTags')}
              />
            </div>
          </PopoverContent>
        </Popover>

        {/* 画廊打开方式 */}
        <Popover open={openTargetPopoverOpen} onOpenChange={setOpenTargetPopoverOpen}>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              title={t('galleryOpenTargetTitle')}
              className={cn('bg-zinc-50 dark:bg-zinc-800', layout === 'Archive' && 'max-sm:col-span-2')}
            >
              <ExternalLink className="size-4 sm:mr-2" />
              <span className="max-sm:sr-only">{t('galleryOpenTarget')}</span>
              <span className="text-zinc-500 sm:ml-1 dark:text-zinc-400">
                {useExhentaiGalleryLinks ? t('galleryOpenTargetExhentai') : t('galleryOpenTargetEHentai')}
              </span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-55 bg-zinc-50 dark:bg-zinc-800">
            <div className="space-y-2">
              <h4 className="leading-none font-medium text-zinc-900 dark:text-zinc-100">
                {t('galleryOpenTargetTitle')}
              </h4>
              <div className="inline-flex w-full rounded-md border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-700 dark:bg-zinc-800">
                <Button
                  variant={useExhentaiGalleryLinks ? 'ghost' : 'default'}
                  size="sm"
                  className={`h-8 flex-1 px-2.5 text-xs ${useExhentaiGalleryLinks ? 'text-zinc-700 dark:text-zinc-300' : ''}`}
                  onClick={() => handleGalleryOpenTargetChange(false)}
                >
                  {t('galleryOpenTargetEHentai')}
                </Button>
                <Button
                  variant={useExhentaiGalleryLinks ? 'default' : 'ghost'}
                  size="sm"
                  className={`h-8 flex-1 px-2.5 text-xs ${useExhentaiGalleryLinks ? '' : 'text-zinc-700 dark:text-zinc-300'}`}
                  onClick={() => handleGalleryOpenTargetChange(true)}
                >
                  {t('galleryOpenTargetExhentai')}
                </Button>
              </div>
            </div>
          </PopoverContent>
        </Popover>

        {/* 只有 Archive 使用用户设置的列，切换到固定布局时保留原设置。 */}
        {layout === 'Archive' && (
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" className="bg-zinc-50 max-sm:col-span-2 dark:bg-zinc-800">
                <Settings className="size-4 sm:mr-2" />
                {t('columns')}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              collisionPadding={8}
              className={cn(panelBounds, 'w-50 bg-zinc-50 dark:bg-zinc-800')}
            >
              <div className="space-y-2">
                <h4 className="leading-none font-medium text-zinc-900 dark:text-zinc-100">{t('toggleColumns')}</h4>
                <div className="space-y-2">
                  {table
                    .getAllColumns()
                    .filter(column => column.getCanHide())
                    .map(column => (
                      <div key={column.id} className="flex items-center space-x-2 max-md:min-h-8">
                        <Switch
                          id={`col-toggle-${column.id}`}
                          checked={columnVisibility[column.id] ?? true}
                          onCheckedChange={value => column.toggleVisibility(!!value)}
                          className="data-[state=checked]:bg-zinc-900 dark:data-[state=checked]:bg-zinc-100"
                        />
                        <label
                          htmlFor={`col-toggle-${column.id}`}
                          className="cursor-pointer text-sm font-normal text-zinc-700 max-md:flex-1 max-md:py-1.5 dark:text-zinc-300"
                        >
                          {t(`headers.${column.id}`) || column.id}
                        </label>
                      </div>
                    ))}
                </div>
              </div>
            </PopoverContent>
          </Popover>
        )}
        <LayoutSelect layout={layout} onChange={onLayoutChange} />
      </div>
    </div>
  )
}
