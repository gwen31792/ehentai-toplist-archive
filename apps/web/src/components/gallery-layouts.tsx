import { useSyncExternalStore } from 'react'

import { useTranslations } from 'next-intl'

import {
  GalleryCategory,
  GalleryCover,
  GalleryPages,
  type GalleryProps,
  GalleryRating,
  GalleryTitle,
  GalleryTorrent,
} from '@/components/gallery-details'
import { CompactTags, ExtendedTags } from '@/components/gallery-tags'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { getGalleryHref } from '@/lib/gallery-url'
import { cn } from '@/lib/utils'

import type { TableLayout } from '@/lib/table-preferences'
import type { QueryResponseItem } from '@/lib/types'
import type { Row } from '@tanstack/react-table'

interface GalleryLayoutsProps {
  layout: Exclude<TableLayout, 'Archive'>
  rows: Row<QueryResponseItem>[]
  useExhentaiGalleryLinks: boolean
}

type GalleryRow = GalleryProps & { tags: string }

// 与列表的 md 断点保持一致。窄屏标题占据第一行，左右两侧都放不下预览卡。
const narrowList = '(width < 48rem)'
function subscribeToListWidth(notify: () => void) {
  const query = window.matchMedia(narrowList)
  query.addEventListener('change', notify)
  return () => query.removeEventListener('change', notify)
}

function PublishedDate({ item }: { item: QueryResponseItem }) {
  return <span className="whitespace-nowrap">{item.published_time?.slice(0, 10) || '—'}</span>
}

// Minimal+ 没有关注标签时与 Minimal 相同。筛选条件并不代表用户关注了这些标签。
function ListRow({ item, href, tags, compact, narrow }: GalleryRow & { compact: boolean; narrow: boolean }) {
  return (
    <TableRow className="border-zinc-200 hover:bg-zinc-200/60 max-md:grid max-md:grid-cols-[minmax(0,1fr)_108px_minmax(0,1fr)] max-md:items-center max-md:gap-x-1.5 max-md:gap-y-1 max-md:p-2 dark:border-zinc-700 dark:hover:bg-zinc-800">
      <TableCell
        className={cn('p-0 md:border-r md:border-zinc-200 dark:md:border-zinc-700', compact ? 'md:h-13' : 'md:h-6.5')}
      >
        <GalleryCategory
          category={item.gallery_type}
          className={compact ? 'mx-auto h-[37px] w-[110px]' : 'mx-auto h-[22px] w-[90px]'}
        />
      </TableCell>
      <TableCell className="p-0 md:border-r md:border-zinc-200 dark:md:border-zinc-700">
        {compact ? (
          <div className="flex flex-col items-center gap-1.5">
            <PublishedDate item={item} />
            <div className="flex w-27 items-center gap-2.5">
              <GalleryRating rating={item.rating} />
              <GalleryTorrent item={item} />
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 md:pl-[9px]">
            <PublishedDate item={item} />
            <span className="grid w-6.5 place-items-center">
              <GalleryTorrent item={item} />
            </span>
          </div>
        )}
      </TableCell>
      <TableCell
        className={cn(
          'min-w-0 p-0 max-md:row-start-1',
          compact ? 'max-md:col-span-full' : 'max-md:col-span-2',
          compact ? 'md:border-r md:border-zinc-200 md:px-[7px] dark:md:border-zinc-700' : 'md:px-1',
        )}
      >
        <GalleryTitle
          item={item}
          href={href}
          previewSide={narrow ? 'bottom' : 'left'}
          className={cn('block truncate', compact ? 'mb-[3px] text-base leading-5' : 'text-[13.333px] leading-4.5')}
        />
        {compact && <CompactTags tags={tags} />}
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
          compact ? 'max-md:justify-self-center' : 'max-md:col-start-3 max-md:row-start-1 max-md:text-right',
        )}
      >
        <div
          className={cn('max-w-[120px] truncate', compact && 'mb-1.5 text-center')}
          title={item.uploader ?? undefined}
        >
          {item.uploader || '—'}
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

function ExtendedRow({ item, href, tags }: GalleryRow) {
  return (
    <article className="grid grid-cols-[minmax(0,1fr)_124px] border-b border-zinc-300 last:border-b-0 md:min-h-[355px] md:grid-cols-[263px_124px_minmax(0,1fr)] dark:border-zinc-600">
      <div className="border-r border-zinc-200 px-[5px] pt-1 pb-2 dark:border-zinc-700">
        <div className="mx-auto max-w-[252px]">
          <GalleryCover item={item} href={href} />
        </div>
      </div>
      <div className="flex flex-col items-center">
        <div className="grid h-[50px] place-items-center pt-[5px]">
          <GalleryCategory category={item.gallery_type} className="h-[37px] w-28" />
        </div>
        <div className="grid h-[30px] place-items-center">
          <PublishedDate item={item} />
        </div>
        <div className="grid h-6 place-items-center">
          <GalleryRating rating={item.rating} />
        </div>
        <div className="w-30 truncate text-center leading-6" title={item.uploader ?? undefined}>
          {item.uploader || '—'}
        </div>
        <div className="grid h-5 place-items-center">
          <GalleryPages count={item.gallery_length} />
        </div>
        <div className="grid h-8 place-items-center">
          <GalleryTorrent item={item} />
        </div>
      </div>
      <div className="min-w-0 border-zinc-200 px-2 pt-[7px] pb-3 max-md:col-span-full md:border-l dark:border-zinc-700">
        <GalleryTitle item={item} href={href} className="mb-[11px] line-clamp-3 text-base leading-5 wrap-anywhere" />
        <ExtendedTags tags={tags} />
      </div>
    </article>
  )
}

function Thumbnail({ item, href }: GalleryProps) {
  return (
    <article className="flex flex-col items-center border-r border-b border-zinc-300 px-1 pt-1.5 pb-0.5 dark:border-zinc-600">
      <GalleryTitle
        item={item}
        href={href}
        className="mb-[3px] line-clamp-2 h-8 text-center text-[13.333px] leading-4 wrap-anywhere"
      />
      <div className="w-full max-w-[252px]">
        <GalleryCover item={item} href={href} />
      </div>
      <div className="flex h-[46px] gap-2">
        <div className="flex flex-col items-center gap-[5px] pt-1">
          <GalleryCategory category={item.gallery_type} className="h-5 w-28" />
          <PublishedDate item={item} />
        </div>
        <div className="flex flex-col gap-[7px] pt-[5px]">
          <GalleryRating rating={item.rating} />
          <div className="flex items-center">
            <span className="w-[65px] text-center">
              <GalleryPages count={item.gallery_length} />
            </span>
            <GalleryTorrent item={item} />
          </div>
        </div>
      </div>
    </article>
  )
}

// 从同一页的 TanStack 行读取已本地化的标签，固定布局不受 Archive 隐藏列及列宽影响。
export function GalleryLayouts({ layout, rows, useExhentaiGalleryLinks }: GalleryLayoutsProps) {
  const t = useTranslations('components.dataTable')
  const narrow = useSyncExternalStore(
    subscribeToListWidth,
    () => window.matchMedia(narrowList).matches,
    () => false,
  )
  const compact = layout === 'Compact'
  const galleries = rows.map(row => ({
    id: row.id,
    item: row.original,
    href: getGalleryHref(row.original, useExhentaiGalleryLinks),
    tags: row.getValue<string>('tags'),
  }))

  return (
    <div className="text-xs text-zinc-700 dark:text-zinc-300">
      {layout === 'Thumbnail' ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,262px),1fr))] border-t border-l border-zinc-300 dark:border-zinc-600">
          {galleries.map(({ id, item, href }) => (
            <Thumbnail key={id} item={item} href={href} />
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
              <ListRow key={id} {...gallery} compact={compact} narrow={narrow} />
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  )
}
