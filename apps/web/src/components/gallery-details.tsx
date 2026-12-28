import type { ReactNode } from 'react'

import Link from 'next/link'

import { CircleArrowDown, Star } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { ClickableHoverCard } from '@/components/clickable-hover-card'
import { COVER_SIZES, ImageWithSkeleton } from '@/components/image-with-skeleton'
import { canRenderPreview, getUploader, validTorrentsUrl } from '@/lib/gallery-url'
import { cn } from '@/lib/utils'

import type { QueryResponseItem } from '@/lib/types'

export interface GalleryProps {
  item: QueryResponseItem
  href: string | null
}

const categoryColors = new Map([
  ['Image Set', 'bg-[#e5ecff] text-[#304f96] dark:bg-blue-950 dark:text-blue-200'],
  ['Non-H', 'bg-[#d9f3f5] text-[#146074] dark:bg-cyan-950 dark:text-cyan-200'],
  ['Doujinshi', 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200'],
  ['Manga', 'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200'],
  ['Artist CG', 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200'],
  ['Game CG', 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'],
  ['Western', 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200'],
  ['Cosplay', 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200'],
  ['Asian Porn', 'bg-pink-100 text-pink-800 dark:bg-pink-950 dark:text-pink-200'],
])

export interface CategoryFilter {
  active: string | null
  toggle: (name: string) => void
}

// 浮层和缺失分类只展示文本。Archive 的类型列保留原来的纯文本样式。
export function GalleryCategory({
  category,
  className,
  filter,
}: {
  category: string | null
  className?: string
  filter?: CategoryFilter
}) {
  const t = useTranslations('components.dataTable')
  const name = category?.trim() || '—'
  const classes =
    className
    && cn(
      'grid max-w-full items-center rounded text-center text-xs font-bold tracking-[0.75px]',
      categoryColors.get(name) ?? 'bg-zinc-200 text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200',
      className,
    )
  const content = className ? <span className="truncate">{name}</span> : name
  if (!filter || !category?.trim()) return <span className={classes}>{content}</span>

  const active = filter.active === name
  return (
    <button
      type="button"
      title={active ? t('restoreTypes') : t('onlyType', { name })}
      onClick={() => filter.toggle(name)}
      className={cn(classes, 'cursor-pointer hover:underline', active && 'ring-1 ring-current ring-inset')}
    >
      {content}
    </button>
  )
}

// 旧记录只有日期，沿用原有精度，不把未知时间补成午夜。
export function PublishedTime({ item }: { item: QueryResponseItem }) {
  const value = item.published_time?.trim().slice(0, 16)
  return (
    <span className="text-center text-[11px] leading-3.5 tabular-nums" title={value}>
      {value || '—'}
    </span>
  )
}

// 未抓到评分与真实零分不同。小数部分按比例填充，悬停时保留原始精度。
export function GalleryRating({ rating, small = false }: { rating: number | null; small?: boolean }) {
  if (rating == null || !Number.isFinite(rating) || rating < 0 || rating > 5) {
    return <span className={cn('w-20 text-center text-muted-foreground', small && 'max-md:w-15')}>—</span>
  }

  return (
    <span
      className={cn(
        'flex w-20 text-zinc-600 dark:text-zinc-300',
        small && 'max-md:w-15 max-md:[&_svg]:size-3 max-md:[&>span]:size-3',
      )}
      title={`${rating} / 5`}
    >
      {[0, 1, 2, 3, 4].map(index => {
        const fill = rating - index
        return (
          <span key={index} className="relative size-4">
            <Star className="size-4" fill={fill >= 1 ? 'currentColor' : 'none'} strokeWidth={1.25} />
            {fill > 0 && fill < 1 && (
              <Star
                className="absolute inset-0 size-4 fill-current"
                style={{ clipPath: `inset(0 ${(1 - fill) * 100}% 0 0)` }}
              />
            )}
          </span>
        )
      })}
    </span>
  )
}

export function GalleryTorrent({ item }: { item: QueryResponseItem }) {
  const t = useTranslations('components.dataTable')
  if (!validTorrentsUrl(item.torrents_url, item.gallery_id)) return null
  return (
    <Link
      href={item.torrents_url}
      target="_blank"
      rel="noopener noreferrer"
      title={t('viewTorrents')}
      className="text-[#456f58] hover:text-green-800 max-md:grid max-md:size-8 max-md:place-items-center dark:text-emerald-300 dark:hover:text-emerald-200"
    >
      <CircleArrowDown className="size-[15px]" />
    </Link>
  )
}

export function GalleryPages({ count }: { count: number | null }) {
  const t = useTranslations('components.dataTable')
  return (
    <span className="text-[11px] leading-4 text-zinc-600 dark:text-zinc-300">
      {count == null ? '—' : t('pages', { count })}
    </span>
  )
}

export function GalleryUploader({ uploader }: { uploader: string | null }) {
  const { name, href } = getUploader(uploader)
  if (!name) return '—'
  if (!href) return name

  return (
    <Link
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={name}
      className="hover:underline max-md:block max-md:truncate"
    >
      {name}
    </Link>
  )
}

// 名次和积分都取自当期榜单。缺页时不补号，未知积分不生成提示。
export function GalleryRank({ item }: { item: QueryResponseItem }) {
  const t = useTranslations('components.dataTable')
  return (
    <span
      className="text-xs font-medium whitespace-nowrap text-zinc-600 tabular-nums dark:text-zinc-300"
      title={item.points == null ? undefined : t('pointsHint', { points: item.points })}
    >
      {item.rank == null ? '—' : `#${item.rank}`}
    </span>
  )
}

export interface ListPreview {
  side: 'left' | 'bottom'
  open: boolean
  onOpenChange: (open: boolean) => void
}

// 标签和标题共用原生链接，只在标题上截断文字，保留标签自己的颜色和提示。
export function GalleryTitle({
  item,
  href,
  className,
  titleClassName,
  children,
  preview,
}: GalleryProps & { className?: string; titleClassName: string; children?: ReactNode; preview?: ListPreview }) {
  const title = item.gallery_name || `ID ${item.gallery_id}`
  const classes = cn('block min-w-0 text-foreground', className)
  const content = (
    <>
      <span className={cn('group-hover:underline', titleClassName)} title={title}>
        {title}
      </span>
      {children}
    </>
  )
  if (!href) return <div className={classes}>{content}</div>

  const link = (
    <Link
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(classes, 'group pointer-events-auto visited:text-[#696969] dark:visited:text-[#a3a3a3]')}
    >
      {content}
    </Link>
  )
  if (!preview || !canRenderPreview(item.preview_url)) return link

  // 连同 Radix 的定位容器一起穿透鼠标。跨行时不保留上一张图的退出动画。
  return (
    <div className="pointer-events-none">
      <ClickableHoverCard
        {...preview}
        openDelay={0}
        closeDelay={0}
        className="flex max-h-[min(70vh,var(--radix-hover-card-content-available-height))] animate-none! flex-col gap-1 p-1 [&>div:first-child]:min-h-0"
        content={
          <>
            <ImageWithSkeleton
              src={item.preview_url}
              alt={title}
              width={item.preview_width}
              height={item.preview_height}
              sizes={COVER_SIZES}
            />
            <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center justify-items-center gap-x-2 gap-y-1 px-1">
              <GalleryCategory category={item.gallery_type} className="h-5 w-full" />
              <PublishedTime item={item} />
              <GalleryRating rating={item.rating} />
              <GalleryPages count={item.gallery_length} />
            </div>
          </>
        }
      >
        {link}
      </ClickableHoverCard>
    </div>
  )
}

// 图文布局使用固定比例的居中裁切窗口，Archive 仍按原图比例展示。
export function GalleryCover({ item, href }: GalleryProps) {
  const t = useTranslations('components.dataTable')
  const title = item.gallery_name || `ID ${item.gallery_id}`
  const cover = (
    <div title={title} className="overflow-hidden rounded-[5px] border border-zinc-300 dark:border-zinc-600">
      {canRenderPreview(item.preview_url) ? (
        <ImageWithSkeleton
          src={item.preview_url}
          alt={title}
          width={250}
          height={340}
          sizes={COVER_SIZES}
          className="object-cover"
        />
      ) : (
        <div className="grid aspect-25/34 place-items-center bg-zinc-200 text-muted-foreground dark:bg-zinc-800">
          {t('noPreview')}
        </div>
      )}
    </div>
  )
  return href ? (
    <Link href={href} target="_blank" rel="noopener noreferrer" className="block">
      {cover}
    </Link>
  ) : (
    cover
  )
}
