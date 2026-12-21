import {
  createDbClient,
  galleriesTable,
  galleryPreviewAssetsTable,
  getToplistItemsTableByYear,
  type PeriodType,
  type QueryResponseItem,
} from '@ehentai-toplist-archive/db'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import { and, eq, getTableColumns, sql } from 'drizzle-orm'

import { getLatestListDate } from '@/lib/toplist-date'
import { isPeriodType, isValidListDate } from '@/lib/url-params'

const HISTORY_CACHE_TTL_SECONDS = 6 * 60 * 60

export interface ResolvedToplistParams {
  selectedDateString: string
  selectedType: PeriodType
}

function getUtcTodayDateString(): string {
  const now = new Date()
  const year = now.getUTCFullYear()
  const month = String(now.getUTCMonth() + 1).padStart(2, '0')
  const day = String(now.getUTCDate()).padStart(2, '0')

  return `${year}-${month}-${day}`
}

export function resolveToplistParams({
  dateParam,
  periodTypeParam,
}: {
  dateParam: string | null
  periodTypeParam: string | null
}): ResolvedToplistParams {
  return {
    selectedDateString:
      dateParam && isValidListDate(dateParam) ? dateParam : getLatestListDate().toISOString().slice(0, 10),
    selectedType: isPeriodType(periodTypeParam) ? periodTypeParam : 'day',
  }
}

// 首次查询不等待缓存写入，缓存故障也不影响已经查到的榜单。
async function storeToplist(cache: Cache, key: string, items: QueryResponseItem[]) {
  try {
    const response = Response.json(items, {
      headers: { 'Cache-Control': `public, max-age=${HISTORY_CACHE_TTL_SECONDS}` },
    })
    await cache.put(key, response)
  } catch (error) {
    console.warn('Failed to cache toplist', key, error)
  }
}

// 首页和 API 只共享与语言、Cookie 无关的查询结果。当天榜单分批入库，不能缓存中间结果。
export async function queryToplistItems(listDate: string, periodType: PeriodType): Promise<QueryResponseItem[]> {
  if (listDate >= getUtcTodayDateString() || typeof caches === 'undefined') {
    return selectToplistItems(listDate, periodType)
  }

  // Cache API 要求绝对 URL。使用独立命名空间，查询字段变化时可升级版本。
  const key = `https://cache.local/toplist/${listDate}/${periodType}`
  let cache: Cache | undefined
  try {
    cache = await caches.open('toplist-items-v2')
    const response = await cache.match(key)
    if (response?.ok) {
      const items = await response.json()
      if (Array.isArray(items) && items.length > 0) return items
    }
  } catch (error) {
    console.warn('Failed to read cached toplist', key, error)
  }

  const items = await selectToplistItems(listDate, periodType)
  if (cache && items.length > 0) {
    getCloudflareContext().ctx.waitUntil(storeToplist(cache, key, items))
  }
  return items
}

// 历史榜单也使用最新的画廊资料，预览图尺寸只匹配当前图片 URL。
async function selectToplistItems(listDate: string, periodType: PeriodType): Promise<QueryResponseItem[]> {
  const toplistItemsTable = getToplistItemsTableByYear(listDate)
  const db = createDbClient(getCloudflareContext().env)

  // 排名字段只来自当日分区。画廊资料可能尚未入库，旧画廊积分也没有可追溯的日期和周期。
  // oxlint-disable-next-line no-unused-vars -- 显式排除画廊侧的同名字段和内部字段
  const { gallery_id, points, created_at, updated_at, rating, gallery_name, ...galleryColumns } =
    getTableColumns(galleriesTable)

  const result = await db
    .select({
      gallery_id: toplistItemsTable.gallery_id,
      rank: toplistItemsTable.rank,
      points: toplistItemsTable.points,
      gallery_name: sql<string>`coalesce(nullif(trim(${gallery_name}), ''), 'ID ' || ${toplistItemsTable.gallery_id})`,
      ...galleryColumns,
      preview_width: galleryPreviewAssetsTable.width,
      preview_height: galleryPreviewAssetsTable.height,
    })
    .from(toplistItemsTable)
    .leftJoin(galleriesTable, eq(toplistItemsTable.gallery_id, galleriesTable.gallery_id))
    .leftJoin(
      galleryPreviewAssetsTable,
      and(
        eq(galleryPreviewAssetsTable.gallery_id, galleriesTable.gallery_id),
        eq(galleryPreviewAssetsTable.source_url, galleriesTable.preview_url),
        eq(galleryPreviewAssetsTable.sync_status, 'synced'),
      ),
    )
    .where(and(eq(toplistItemsTable.list_date, listDate), eq(toplistItemsTable.period_type, periodType)))
    .orderBy(toplistItemsTable.rank)

  return result
}
