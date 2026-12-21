// =============================================================================
// Database Client
// =============================================================================
export { createDbClient } from './client.js'

// =============================================================================
// Database Schema（Drizzle 表定义）
// =============================================================================
export { galleryPreviewAssetsTable } from './schema/gallery-preview-assets.js'

export { galleriesTable } from './schema/galleries.js'

export { toplistCrawlRunsTable } from './schema/toplist-crawl-runs.js'

export { getToplistItemsTableByYear, SUPPORTED_TOPLIST_YEARS } from './schema/toplist-items.js'

// =============================================================================
// Types（从 Drizzle 推导）
// =============================================================================
export type { Gallery, GalleryPreviewAsset, QueryResponseItem } from './types.js'

// Web 和 Crawler 共用周期常量。校验规则通过独立入口加载。
export { TOPLIST_PERIOD_TYPES, type PeriodType } from './period-type.js'
