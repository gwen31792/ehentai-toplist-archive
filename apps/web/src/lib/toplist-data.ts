import {
  createDbClient,
  galleriesTable,
  galleryPreviewAssetsTable,
  getToplistItemsTableByYear,
  type PeriodType,
  type QueryResponseItem,
  SUPPORTED_TOPLIST_YEARS,
  TOPLIST_PERIOD_TYPES,
} from '@ehentai-toplist-archive/db'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import { and, eq, getTableColumns, sql } from 'drizzle-orm'

import { FIRST_LIST_DATE, getLatestListDate } from '@/lib/toplist-date'

export { resolveToplistParams, type ResolvedToplistParams } from '@/lib/url-params'

const HISTORY_CACHE_TTL_SECONDS = 6 * 60 * 60

function getUtcTodayDateString(): string {
  const now = new Date()
  const year = now.getUTCFullYear()
  const month = String(now.getUTCMonth() + 1).padStart(2, '0')
  const day = String(now.getUTCDate()).padStart(2, '0')

  return `${year}-${month}-${day}`
}

// 首次查询不等待缓存写入，缓存故障也不影响已经查到的榜单。
async function storeToplist(cache: Cache, key: string, items: unknown[]) {
  try {
    const response = Response.json(items, {
      headers: { 'Cache-Control': `public, max-age=${HISTORY_CACHE_TTL_SECONDS}` },
    })
    await cache.put(key, response)
  } catch (error) {
    console.warn('Failed to cache toplist', key, error)
  }
}

// 榜单清单和单榜数据使用独立的缓存空间，只缓存与语言、Cookie 无关的非空结果。
async function queryCachedRows<T>(name: string, path: string, query: () => Promise<T[]>): Promise<T[]> {
  if (typeof caches === 'undefined') return query()

  const key = `https://cache.local/${path}`
  let cache: Cache | undefined
  try {
    cache = await caches.open(name)
    const response = await cache.match(key)
    if (response?.ok) {
      const items = await response.json()
      if (Array.isArray(items) && items.length > 0) return items
    }
  } catch (error) {
    console.warn('Failed to read cached toplist', key, error)
  }

  const items = await query()
  if (cache && items.length > 0) {
    getCloudflareContext().ctx.waitUntil(storeToplist(cache, key, items))
  }
  return items
}

// UTC 零点后首次访问使用新键，历史补录则在原缓存过期后可见。
export function queryArchivedToplists() {
  const latest = getLatestListDate().toISOString().slice(0, 10)
  return queryCachedRows('toplist-sitemap-v1', `sitemap/${latest}`, () => selectArchivedToplists(latest))
}

// 在一次查询中用各年联合索引检查每个日期和周期。命中一条即可，缺少第一名也算有存档。
async function selectArchivedToplists(latest: string): Promise<[string, PeriodType][]> {
  const first = FIRST_LIST_DATE.toISOString().slice(0, 10)
  if (latest < first) return []

  const partitions = SUPPORTED_TOPLIST_YEARS.filter(
    year => year >= FIRST_LIST_DATE.getUTCFullYear() && year <= Number(latest.slice(0, 4)),
  ).map(year => {
    const table = getToplistItemsTableByYear(year)
    return sql`SELECT 1 FROM ${table}
        WHERE d.day BETWEEN ${`${year}-01-01`} AND ${`${year}-12-31`}
          AND ${table.list_date} = d.day AND ${table.period_type} = p.value`
  })

  const db = createDbClient(getCloudflareContext().env)
  return db.values<[string, PeriodType]>(sql`
    WITH RECURSIVE dates(day) AS (
      VALUES (${first})
      UNION ALL SELECT date(day, '+1 day') FROM dates WHERE day < ${latest}
    )
    SELECT d.day, p.value FROM dates d CROSS JOIN json_each(${JSON.stringify(TOPLIST_PERIOD_TYPES)}) p
    WHERE EXISTS (${sql.join(partitions, sql` UNION ALL `)})
  `)
}

// 当天榜单分批入库，不能缓存中间结果。首页和 API 共用历史榜单。
export async function queryToplistItems(listDate: string, periodType: PeriodType): Promise<QueryResponseItem[]> {
  const query = () => selectToplistItems(listDate, periodType)
  if (listDate >= getUtcTodayDateString()) return query()
  return queryCachedRows('toplist-items-v3', `toplist/${listDate}/${periodType}`, query)
}

// 历史榜单也使用最新的画廊资料，预览图尺寸只匹配当前图片 URL。
async function selectToplistItems(listDate: string, periodType: PeriodType): Promise<QueryResponseItem[]> {
  const toplistItemsTable = getToplistItemsTableByYear(listDate)
  const db = createDbClient(getCloudflareContext().env)

  // 同一画廊在不同日期和周期的积分可以不同，排名和积分只取自对应榜单。
  // oxlint-disable-next-line no-unused-vars -- 显式排除画廊侧的同名字段和内部字段
  const { gallery_id, created_at, updated_at, gallery_name, ...galleryColumns } = getTableColumns(galleriesTable)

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
