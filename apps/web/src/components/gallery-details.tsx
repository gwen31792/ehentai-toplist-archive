import type { ReactNode } from 'react'

import Link from 'next/link'

import { CircleArrowDown, Star } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { ClickableHoverCard } from '@/components/clickable-hover-card'
import { ImageWithSkeleton } from '@/components/image-with-skeleton'
import { validPreviewUrl, validTorrentsUrl } from '@/lib/gallery-url'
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

export function GalleryCategory({ category, className }: { category: string | null; className: string }) {
  const name = category?.trim() || '—'
  return (
    <span
      title={name}
      className={cn(
        'grid max-w-full items-center rounded text-center text-xs font-bold tracking-[0.75px]',
        categoryColors.get(name) ?? 'bg-zinc-200 text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200',
        className,
      )}
    >
      <span className="truncate">{name}</span>
    </span>
  )
}

// 未抓到评分与真实零分不同。小数部分按比例填充，悬停时保留原始精度。
export function GalleryRating({ rating }: { rating: number | null }) {
  if (rating == null || !Number.isFinite(rating) || rating < 0 || rating > 5) {
    return <span className="w-20 text-center text-muted-foreground">—</span>
  }

  return (
    <span className="flex w-20 text-zinc-600 dark:text-zinc-300" title={`${rating} / 5`}>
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
  const t = useTranslations('components.dataTable.headers')
  if (!validTorrentsUrl(item.torrents_url, item.gallery_id)) return null
  return (
    <Link
      href={item.torrents_url}
      target="_blank"
      rel="noopener noreferrer"
      title={t('torrents_url')}
      className="text-[#456f58] hover:text-green-800 dark:text-emerald-300 dark:hover:text-emerald-200"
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
  const name = uploader?.trim()
  if (!name || name === '(Disowned)') return '—'
  // 单独的点路径会被浏览器折叠，不能指向用户页。
  if (name === '.' || name === '..') return name

  return (
    <Link
      href={`https://e-hentai.org/uploader/${encodeURIComponent(name)}`}
      target="_blank"
      rel="noopener noreferrer"
      title={name}
      className="hover:underline"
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
      className={cn(classes, 'group pointer-events-auto visited:text-violet-700 dark:visited:text-violet-300')}
    >
      {content}
    </Link>
  )
  if (!preview || !validPreviewUrl(item.preview_url)) return link

  // 连同 Radix 的定位容器一起穿透鼠标。跨行时不保留上一张图的退出动画。
  return (
    <div className="pointer-events-none">
      <ClickableHoverCard
        {...preview}
        openDelay={0}
        closeDelay={0}
        className="animate-none! p-1 [&>div]:max-h-[min(70vh,calc(var(--radix-hover-card-content-available-height)-10px))]"
        content={
          <ImageWithSkeleton
            src={item.preview_url}
            alt={title}
            width={item.preview_width}
            height={item.preview_height}
            sizes="250px"
          />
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
  const cover = (
    <div className="overflow-hidden rounded-[5px] border border-zinc-300 dark:border-zinc-600">
      {validPreviewUrl(item.preview_url) ? (
        <ImageWithSkeleton
          src={item.preview_url}
          alt={item.gallery_name || `ID ${item.gallery_id}`}
          width={250}
          height={340}
          sizes="250px"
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
