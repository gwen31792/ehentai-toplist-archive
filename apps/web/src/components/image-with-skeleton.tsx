import { useState } from 'react'

import Image, { getImageProps } from 'next/image'

import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

interface ImageWithSkeletonProps {
  src: string
  alt: string
  width: number | null
  height: number | null
  sizes?: string
  className?: string
}

function getPreviewAspectRatio(width: number | null, height: number | null): string {
  return width && height && width > 0 && height > 0 ? `${width} / ${height}` : '3 / 4'
}

const imageOptions = { fill: true, quality: 100 }
export const COVER_SIZES = '250px'

// 和浮层使用同一套 Next 图片候选地址。先设置尺寸和 srcset，避免额外请求默认大图。
export function preloadCover(src: string) {
  const { props } = getImageProps({ ...imageOptions, src, alt: '', sizes: COVER_SIZES })
  const image = new window.Image()
  image.fetchPriority = 'low'
  if (props.sizes) image.sizes = props.sizes
  if (props.srcSet) image.srcset = props.srcSet
  image.src = props.src
}

export function ImageWithSkeleton({ src, alt, width, height, sizes = '100vw', className }: ImageWithSkeletonProps) {
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  const aspectRatio = getPreviewAspectRatio(width, height)
  const imageLoaded = loadedSrc === src

  return (
    <div className="relative w-full overflow-hidden" style={{ aspectRatio }}>
      {!imageLoaded && <Skeleton className="absolute inset-0 size-full bg-gray-200 dark:bg-gray-700" />}
      <Image
        {...imageOptions}
        src={src}
        alt={alt}
        sizes={sizes}
        className={cn('m-0 object-contain', className)}
        onLoad={() => setLoadedSrc(src)}
      />
    </div>
  )
}
