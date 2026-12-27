import { getGalleryHref, getUploader, validPreviewUrl, validTorrentsUrl } from '@/lib/gallery-url'

import type { QueryResponseItem } from '@ehentai-toplist-archive/db'

// 明确列出公开字段，不能将查询行或缓存中的内部字段展开到响应中。
export function compactItem(row: QueryResponseItem) {
  return {
    rank: row.rank,
    gallery_id: row.gallery_id,
    gallery_name: row.gallery_name?.trim() || `ID ${row.gallery_id}`,
    points: row.points,
    gallery_url: getGalleryHref(row, false),
  }
}

// 上传者、种子和图片分别校验。整榜查询已经限定为当前图片且同步成功的尺寸。
export function fullItem(row: QueryResponseItem, tags: string[], tagsZh: string[]) {
  const uploader = getUploader(row.uploader)
  const preview = validPreviewUrl(row.preview_url) ? row.preview_url : null
  const { rating } = row
  return {
    ...compactItem(row),
    gallery_type: row.gallery_type?.trim() || null,
    published_time: row.published_time?.trim().slice(0, 16) || null,
    uploader: uploader.name,
    gallery_length: row.gallery_length,
    rating: rating != null && Number.isFinite(rating) && rating >= 0 && rating <= 5 ? rating : null,
    tags,
    tags_zh: tagsZh,
    exhentai_url: getGalleryHref(row, true),
    uploader_url: uploader.href,
    torrents_url: validTorrentsUrl(row.torrents_url, row.gallery_id) ? row.torrents_url : null,
    preview_url: preview,
    preview_width: preview ? row.preview_width : null,
    preview_height: preview ? row.preview_height : null,
  }
}
