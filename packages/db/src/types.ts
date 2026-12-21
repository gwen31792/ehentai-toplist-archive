import type { galleriesTable } from './schema/galleries.js'
import type { galleryPreviewAssetsTable } from './schema/gallery-preview-assets.js'
import type { InferSelectModel } from 'drizzle-orm'

// =============================================================================
// 从 Drizzle Schema 推导的类型
// =============================================================================

export type Gallery = InferSelectModel<typeof galleriesTable>

export type GalleryPreviewAsset = InferSelectModel<typeof galleryPreviewAssetsTable>

export interface QueryResponseItem extends Omit<Gallery, 'created_at' | 'updated_at' | 'rating' | 'points'> {
  rank: number
  points: number | null
  preview_width: GalleryPreviewAsset['width']
  preview_height: GalleryPreviewAsset['height']
}
