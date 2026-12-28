import { useEffect, useRef, useState } from 'react'

import { useTranslations } from 'next-intl'

import {
  type CategoryFilter,
  GalleryCategory,
  GalleryCover,
  GalleryPages,
  type GalleryProps,
  GalleryRank,
  GalleryRating,
  GalleryTitle,
  GalleryTorrent,
  GalleryUploader,
  type ListPreview,
  PublishedTime,
} from '@/components/gallery-details'
import { CompactTags, ExtendedTags } from '@/components/gallery-tags'
import { preloadCover } from '@/components/image-with-skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { canRenderPreview, getGalleryHref, validGalleryUrl } from '@/lib/gallery-url'
import { cn } from '@/lib/utils'

import type { TableLayout } from '@/lib/table-preferences'
import type { QueryResponseItem } from '@/lib/types'
import type { Row } from '@tanstack/react-table'

interface GalleryLayoutsProps {
  layout: Exclude<TableLayout, 'Archive'>
  rows: Row<QueryResponseItem>[]
  useExhentaiGalleryLinks: boolean
  categoryFilter: CategoryFilter
  highlightedTags: Set<string> | null
  previewSide: ListPreview['side'] | undefined
}

type GalleryRow = GalleryProps & { tags: string[]; highlightedTags: Set<string> | null; categoryFilter: CategoryFilter }

// 仅对停留的预览加载同页前后各一张。跨行、翻页或收起时取消尚未发起的请求。
export function scheduleAdjacentCovers(
  rows: Row<QueryResponseItem>[],
  current: QueryResponseItem,
  requested: Set<string>,
) {
  const index = rows.findIndex(row => row.original === current)
  if (index < 0 || !current.preview_url) return
  requested.add(current.preview_url)
  const timer = setTimeout(() => {
    for (const row of [rows[index - 1], rows[index + 1]]) {
      const item = row?.original
      if (!item || !validGalleryUrl(item.gallery_url, item.gallery_id)) continue
      const url = item.preview_url
      if (!canRenderPreview(url) || requested.has(url)) continue
      requested.add(url)
      preloadCover(url)
    }
  }, 100)
  return () => clearTimeout(timer)
}

// Minimal+ 没有关注标签时与 Minimal 相同。筛选条件并不代表用户关注了这些标签。
function ListRow({
  item,
  href,
  tags,
  categoryFilter,
  highlightedTags,
  compact,
  preview,
}: GalleryRow & { compact: boolean; preview?: ListPreview }) {
  return (
    <TableRow className="border-zinc-200 hover:bg-zinc-200/60 max-md:grid max-md:grid-cols-[auto_minmax(0,1fr)_7rem_minmax(5rem,1fr)] max-md:items-center max-md:gap-x-1.5 max-md:gap-y-1.5 max-md:p-2 dark:border-zinc-700 dark:hover:bg-zinc-800">
      <TableCell className="p-0 text-center max-md:row-start-1 md:border-r md:border-zinc-200 dark:md:border-zinc-700">
        <GalleryRank item={item} />
      </TableCell>
      <TableCell
        className={cn(
          'p-0 max-md:col-span-2 md:border-r md:border-zinc-200 dark:md:border-zinc-700',
          compact ? 'md:h-13' : 'md:h-6.5',
        )}
      >
        <GalleryCategory
          category={item.gallery_type}
          filter={categoryFilter}
          className={compact ? 'mx-auto h-[37px] w-[110px]' : 'mx-auto h-[22px] w-[90px] max-md:h-8'}
        />
      </TableCell>
      <TableCell className="p-0 md:border-r md:border-zinc-200 dark:md:border-zinc-700">
        {compact ? (
          <div className="flex flex-col items-center gap-1.5 max-md:gap-0">
            <PublishedTime item={item} />
            <div className="flex w-27 items-center gap-2.5 max-md:w-28 max-md:gap-0">
              <GalleryRating rating={item.rating} />
              <GalleryTorrent item={item} />
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-1 md:pl-[9px]">
            <PublishedTime item={item} />
            <span className="grid w-6.5 place-items-center max-md:w-8 max-md:shrink-0">
              <GalleryTorrent item={item} />
            </span>
          </div>
        )}
      </TableCell>
      <TableCell
        className={cn(
          'min-w-0 p-0 max-md:row-start-1',
          compact ? 'max-md:col-span-3' : 'max-md:col-span-2',
          compact ? 'md:border-r md:border-zinc-200 md:px-[7px] dark:md:border-zinc-700' : 'md:px-1',
        )}
      >
        <GalleryTitle
          item={item}
          href={href}
          preview={preview}
          titleClassName={cn(
            'max-md:line-clamp-2 max-md:wrap-anywhere md:block md:truncate',
            compact ? 'mb-[3px] text-base leading-5' : 'text-[13.333px] leading-4.5',
          )}
        >
          {compact && <CompactTags tags={tags} highlightedTags={highlightedTags} />}
        </GalleryTitle>
      </TableCell>
      {!compact && (
        <TableCell className="p-0 md:border-r md:border-zinc-200 dark:md:border-zinc-700">
          <div className="flex justify-center">
            <GalleryRating rating={item.rating} />
          </div>
        </TableCell>
      )}
      <TableCell
        className={cn(
          'min-w-0 p-0 md:px-[5px]',
          compact
            ? 'max-md:max-w-full max-md:justify-self-center'
            : 'max-md:col-start-4 max-md:row-start-1 max-md:text-right',
        )}
      >
        <div className={cn('max-w-[120px] truncate', compact && 'mb-1.5 text-center')}>
          <GalleryUploader uploader={item.uploader} />
        </div>
        {compact && (
          <div className="text-center">
            <GalleryPages count={item.gallery_length} />
          </div>
        )}
      </TableCell>
    </TableRow>
  )
}

function ExtendedRow({ item, href, tags, categoryFilter, highlightedTags }: GalleryRow) {
  return (
    <article className="grid grid-cols-[minmax(0,1fr)_124px] border-b border-zinc-300 last:border-b-0 md:min-h-[355px] md:grid-cols-[263px_124px_minmax(0,1fr)] dark:border-zinc-600">
      <div className="border-r border-zinc-200 px-[5px] pt-1 pb-2 dark:border-zinc-700">
        <div className="mx-auto max-w-[252px]">
          <GalleryCover item={item} href={href} />
        </div>
      </div>
      <div className="flex flex-col items-center pt-2">
        <GalleryRank item={item} />
        <div className="grid h-[50px] place-items-center pt-[5px]">
          <GalleryCategory category={item.gallery_type} filter={categoryFilter} className="h-[37px] w-28" />
        </div>
        <div className="grid h-[30px] place-items-center">
          <PublishedTime item={item} />
        </div>
        <div className="grid h-6 place-items-center">
          <GalleryRating rating={item.rating} />
        </div>
        <div className="w-30 truncate text-center leading-6">
          <GalleryUploader uploader={item.uploader} />
        </div>
        <div className="grid h-5 place-items-center">
          <GalleryPages count={item.gallery_length} />
        </div>
        <div className="grid h-8 place-items-center">
          <GalleryTorrent item={item} />
        </div>
      </div>
      <GalleryTitle
        item={item}
        href={href}
        className="border-zinc-200 px-2 pt-[7px] pb-3 max-md:col-span-full md:border-l dark:border-zinc-700"
        titleClassName="mb-[11px] line-clamp-3 text-base leading-5 wrap-anywhere"
      >
        <ExtendedTags tags={tags} highlightedTags={highlightedTags} />
      </GalleryTitle>
    </article>
  )
}

function Thumbnail({ item, href, categoryFilter }: GalleryProps & { categoryFilter: CategoryFilter }) {
  return (
    <article className="flex flex-col items-center border-r border-b border-zinc-300 px-1 pt-1.5 pb-0.5 dark:border-zinc-600">
      <GalleryTitle
        item={item}
        href={href}
        className="mb-[3px]"
        titleClassName="line-clamp-2 h-8 text-center text-[13.333px] leading-4 wrap-anywhere"
      />
      <div className="w-full max-w-[252px]">
        <GalleryCover item={item} href={href} />
      </div>
      {/* 窄卡片按排名与分类、日期与种子、评分与页数分三行，给种子链接单独留出点击区域。 */}
      <div className="flex h-[46px] gap-2 max-md:grid max-md:h-auto max-md:w-full max-md:grid-cols-[2.875rem_1fr_minmax(2.25rem,1fr)_2rem] max-md:items-center max-md:justify-items-center max-md:gap-0 max-md:py-1">
        <div className="self-center">
          <GalleryRank item={item} />
        </div>
        <div className="flex flex-col items-center gap-[5px] pt-1 max-md:contents">
          <GalleryCategory
            category={item.gallery_type}
            filter={categoryFilter}
            className="h-5 w-28 max-md:col-span-3 max-md:h-8 max-md:w-full"
          />
          <span className="max-md:col-span-3 md:contents">
            <PublishedTime item={item} />
          </span>
        </div>
        <div className="flex flex-col gap-[7px] pt-[5px] max-md:contents">
          <div className="max-md:col-span-2 md:contents">
            <GalleryRating rating={item.rating} small />
          </div>
          <div className="flex items-center max-md:contents">
            <span className="w-[65px] text-center max-md:col-span-2 max-md:w-full">
              <GalleryPages count={item.gallery_length} />
            </span>
            <span className="max-md:col-start-4 max-md:row-start-2 max-md:h-8 md:contents">
              <GalleryTorrent item={item} />
            </span>
          </div>
        </div>
      </div>
    </article>
  )
}

// 从同一页的 TanStack 行读取已本地化的标签，固定布局不受 Archive 隐藏列及列宽影响。
export function GalleryLayouts({
  layout,
  rows,
  useExhentaiGalleryLinks,
  categoryFilter,
  highlightedTags,
  previewSide,
}: GalleryLayoutsProps) {
  const t = useTranslations('components.dataTable')
  const [previewItem, setPreviewItem] = useState<QueryResponseItem | null>(null)
  const requested = useRef(new Set<string>())
  useEffect(() => {
    if (!previewItem || !previewSide) return
    return scheduleAdjacentCovers(rows, previewItem, requested.current)
  }, [rows, previewItem, previewSide])
  const compact = layout === 'Compact'
  const galleries = rows.map(row => ({
    id: row.id,
    item: row.original,
    href: getGalleryHref(row.original, useExhentaiGalleryLinks),
    tags: row.getValue<string[]>('tags'),
    highlightedTags,
    categoryFilter,
  }))

  function getPreview(item: QueryResponseItem): ListPreview | undefined {
    if (!previewSide) return undefined
    return {
      side: previewSide,
      open: previewItem === item,
      onOpenChange(open) {
        // 跨行时只接受当前条目的关闭事件，避免上一行的延迟回调收起新图。
        if (open) setPreviewItem(item)
        else setPreviewItem(current => (current === item ? null : current))
      },
    }
  }

  return (
    <div className="text-xs text-zinc-700 dark:text-zinc-300">
      {layout === 'Thumbnail' ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,262px),1fr))] border-t border-l border-zinc-300 max-md:grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))] dark:border-zinc-600">
          {galleries.map(({ id, item, href }) => (
            <Thumbnail key={id} item={item} href={href} categoryFilter={categoryFilter} />
          ))}
        </div>
      ) : layout === 'Extended' ? (
        <div className="border border-zinc-300 dark:border-zinc-600">
          {galleries.map(({ id, ...gallery }) => (
            <ExtendedRow key={id} {...gallery} />
          ))}
        </div>
      ) : (
        <Table className="table-fixed border border-zinc-300 text-xs max-md:block dark:border-zinc-600">
          <TableHeader className="max-md:hidden">
            <TableRow className="border-zinc-300 hover:bg-transparent dark:border-zinc-600 [&>th]:h-[22px] [&>th]:font-bold [&>th]:text-inherit">
              <TableHead className="w-[54px] px-1 text-center">{t('headers.rank')}</TableHead>
              <TableHead className={compact ? 'w-[121px]' : 'w-[101px]'} />
              <TableHead className={compact ? 'w-[134px] pl-[5px]' : 'w-[154px] pl-[9px]'}>
                {t('publishedDate')}
              </TableHead>
              <TableHead className={compact ? 'pl-[7px]' : 'pl-1'}>{t('title')}</TableHead>
              {!compact && <TableHead className="w-[89px]" />}
              <TableHead className="w-[130px] pl-1">{t('headers.uploader')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="max-md:block">
            {galleries.map(({ id, ...gallery }) => (
              <ListRow key={id} {...gallery} compact={compact} preview={getPreview(gallery.item)} />
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  )
}
