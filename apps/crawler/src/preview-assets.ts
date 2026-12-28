import { galleriesTable, galleryPreviewAssetsTable } from '@ehentai-toplist-archive/db'
import { and, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import { imageDimensionsFromStream } from 'image-dimensions'

import { type DownloadStats, observeDownload } from './download-stats'
import { previewUrlSchema } from './schemas'
import { cfFetch, galleryBatchDeadline, getDbClient, retryD1Operation } from './utils'

export const SYNC_PREVIEW_ASSETS_MESSAGE = 'sync-preview-assets'

// 预览图探测是派生缓存任务，默认小批量低并发，避免拖慢主抓取队列或放大外部请求量。
const PREVIEW_ASSET_BATCH_SIZE = 20
const PREVIEW_ASSET_CONCURRENCY = 3
const PREVIEW_ASSET_REQUEUE_DELAY_SECONDS = 60

export interface PreviewAssetInput {
  gallery_id: number
  source_url: string | null | undefined
}

export interface PreviewAssetSyncStats {
  selected: number
  synced: number
  skipped: number
  failed: number
}

type PreviewAssetSyncResult =
  | { status: 'synced' }
  | { status: 'failed'; error: string }
  | { status: 'skipped'; reason: 'invalid-url' | 'stale-url' }

interface PreviewAssetMetadata {
  width: number
  height: number
  mime_type: string | null
  byte_size: number | null
}

function normalizeContentType(contentType: string | null): string | null {
  // 只持久化 MIME 主体，去掉 charset 等参数，方便后续 Web 侧直接使用或比较。
  return contentType?.split(';')[0]?.trim().toLowerCase() || null
}

function parsePositiveInteger(value: string | null): number | null {
  if (!value) {
    return null
  }

  // 响应头来自外部站点，只接受安全的正整数，避免把异常 header 写成有效字节数。
  const parsed = Number.parseInt(value, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

function formatPreviewAssetError(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }

  return String(error)
}

// 查询当前缺少缓存或 preview_url 已变化的 gallery；这个任务只关心当前 URL，不读取 updated_at 水位。
export async function listGalleryPreviewAssetsToSync(
  env: Env,
  limit = PREVIEW_ASSET_BATCH_SIZE,
): Promise<PreviewAssetInput[]> {
  const db = getDbClient(env)

  // 调用方传入异常 limit 时回落到默认批次，避免意外跑成无界查询。
  const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? limit : PREVIEW_ASSET_BATCH_SIZE

  return retryD1Operation(() =>
    db
      .select({
        gallery_id: galleriesTable.gallery_id,
        source_url: galleriesTable.preview_url,
      })
      .from(galleriesTable)
      .leftJoin(galleryPreviewAssetsTable, eq(galleryPreviewAssetsTable.gallery_id, galleriesTable.gallery_id))
      .where(
        and(
          isNotNull(galleriesTable.preview_url),
          ne(galleriesTable.preview_url, ''),
          or(
            isNull(galleryPreviewAssetsTable.gallery_id),
            ne(galleryPreviewAssetsTable.source_url, galleriesTable.preview_url),
          ),
        ),
      )
      .limit(safeLimit)
      .all(),
  )
}

async function fetchPreviewAssetMetadata(
  env: Env,
  previewAssetUrl: string,
  stats: DownloadStats,
): Promise<PreviewAssetMetadata> {
  // 只匿名探测已校验的原图，代理返回的跳转也按失败处理。
  const response = await cfFetch(env, previewAssetUrl, { method: 'GET', redirect: 'manual' })
  stats.status = response.status

  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Preview asset request failed: ${response.status} ${response.statusText}`)
  }

  if (!response.body) {
    throw new Error('Preview asset response did not include a readable body.')
  }

  // image-dimensions 会尽量只读取识别尺寸所需的前段字节，避免把整张预览图加载进内存。
  const dimensions = await imageDimensionsFromStream(stats.previewStream(response.body))

  if (!dimensions) {
    throw new Error('Preview asset has unsupported or invalid image data.')
  }

  return {
    width: dimensions.width,
    height: dimensions.height,
    // 部分图片响应可能没有完整 header，尺寸是核心字段，MIME 和字节数允许为空。
    mime_type: normalizeContentType(response.headers.get('content-type')),
    byte_size: parsePositiveInteger(response.headers.get('content-length')),
  }
}

// 固定小并发执行图片探测，避免历史回填时一次性打出过多外部请求。
async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let nextIndex = 0

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      // JS Worker 单线程执行这段索引分配，先递增再 await，避免同一条任务被多个 worker 领取。
      const item = items[nextIndex] as T
      nextIndex += 1
      await worker(item)
    }
  })

  await Promise.all(workers)
}

// 先排除已过期的任务，避免为旧图发起请求。写入时还要防止探测期间换图或删除画廊。
export async function syncGalleryPreviewAsset(env: Env, input: PreviewAssetInput): Promise<PreviewAssetSyncResult> {
  const sourceUrl = input.source_url
  if (!sourceUrl) {
    throw new Error('Preview asset source URL is empty.')
  }

  const db = getDbClient(env)
  // 缓存键与待同步查询、Web 关联使用同一份原始地址，只在请求前去除首尾空白。
  const current = and(eq(galleriesTable.gallery_id, input.gallery_id), eq(galleriesTable.preview_url, sourceUrl))
  const gallery = await retryD1Operation(() =>
    db.select({ gallery_id: galleriesTable.gallery_id }).from(galleriesTable).where(current).get(),
  )
  if (!gallery) return { status: 'skipped', reason: 'stale-url' }

  const previewUrl = previewUrlSchema.safeParse(sourceUrl.trim())
  let result: PreviewAssetSyncResult = { status: 'skipped', reason: 'invalid-url' }
  let metadata: PreviewAssetMetadata | undefined

  if (previewUrl.success) {
    try {
      metadata = await observeDownload(
        'preview',
        stats => fetchPreviewAssetMetadata(env, previewUrl.data, stats),
        () => 1,
      )
      result = { status: 'synced' }
    } catch (error) {
      result = { status: 'failed', error: formatPreviewAssetError(error) }
    }
  }

  // 用当前画廊作为 INSERT 的数据源，让首次写入和冲突更新都在同一条 SQL 内复查地址。
  const asset = db
    .select({
      gallery_id: galleriesTable.gallery_id,
      source_url: galleriesTable.preview_url,
      width: sql`${metadata?.width ?? null}`.as('width'),
      height: sql`${metadata?.height ?? null}`.as('height'),
      mime_type: sql`${metadata?.mime_type ?? null}`.as('mime_type'),
      byte_size: sql`${metadata?.byte_size ?? null}`.as('byte_size'),
      sync_status: sql`${result.status}`.as('sync_status'),
      updated_at: sql`${new Date().toISOString()}`.as('updated_at'),
    })
    .from(galleriesTable)
    .where(current)

  // 当前地址无效或探测失败时也要覆盖旧尺寸。地址过期时没有候选行，RETURNING 为空。
  const saved = await retryD1Operation(() =>
    db
      .insert(galleryPreviewAssetsTable)
      .select(asset)
      .onConflictDoUpdate({
        target: galleryPreviewAssetsTable.gallery_id,
        set: {
          source_url: sql`excluded.source_url`,
          width: sql`excluded.width`,
          height: sql`excluded.height`,
          mime_type: sql`excluded.mime_type`,
          byte_size: sql`excluded.byte_size`,
          sync_status: sql`excluded.sync_status`,
          updated_at: sql`excluded.updated_at`,
        },
      })
      .returning({ gallery_id: galleryPreviewAssetsTable.gallery_id })
      .get(),
  )

  return saved ? result : { status: 'skipped', reason: 'stale-url' }
}

// 独立队列入口：挑一小批待同步 gallery，以固定并发补齐缓存，并把失败限制在单条记录内。
export async function handleSyncPreviewAssets(env: Env, queuedAt = Date.now()): Promise<PreviewAssetSyncStats> {
  const deadline = galleryBatchDeadline(queuedAt)
  const stats: PreviewAssetSyncStats = {
    selected: 0,
    synced: 0,
    skipped: 0,
    failed: 0,
  }
  if (Date.now() >= deadline) return stats

  console.log('Preview asset sync task started.')
  const galleries = await listGalleryPreviewAssetsToSync(env, PREVIEW_ASSET_BATCH_SIZE)
  stats.selected = galleries.length
  if (galleries.length === 0) {
    console.log('No gallery preview assets need sync.', stats)
    return stats
  }

  await runWithConcurrency(galleries, PREVIEW_ASSET_CONCURRENCY, async gallery => {
    // 截止后停止领取新图片，未探测的记录下轮仍可选中，不写入失败状态。
    if (Date.now() >= deadline) return
    try {
      const result = await syncGalleryPreviewAsset(env, gallery)

      if (result.status === 'synced') {
        stats.synced += 1
        return
      }

      if (result.status === 'failed') {
        stats.failed += 1
        console.error('Failed to sync gallery preview asset.', {
          gallery_id: gallery.gallery_id,
          source_url: gallery.source_url,
          error: result.error,
          batch_size: galleries.length,
        })
        return
      }

      // 只有当前无效地址的跳过结果已落库，过期任务不能触发续跑。
      if (result.reason === 'invalid-url') stats.skipped += 1
      console.warn('Skipped gallery preview asset sync.', {
        gallery_id: gallery.gallery_id,
        source_url: gallery.source_url,
        reason: result.reason,
        batch_size: galleries.length,
      })
    } catch (error) {
      // 写入终态失败时不计入推进数量，避免用未落库结果触发续跑。
      console.error('Failed to persist gallery preview asset sync result.', {
        gallery_id: gallery.gallery_id,
        source_url: gallery.source_url,
        error: formatPreviewAssetError(error),
        batch_size: galleries.length,
      })
    }
  })

  console.log('Preview asset sync task finished.', stats)

  // 续跑要计入队列延迟，到期时还会在入口复查实际时间。
  if (
    galleries.length === PREVIEW_ASSET_BATCH_SIZE
    && stats.synced + stats.failed + stats.skipped > 0
    && Date.now() + PREVIEW_ASSET_REQUEUE_DELAY_SECONDS * 1000 < deadline
  ) {
    try {
      await env.QUEUE.send(SYNC_PREVIEW_ASSETS_MESSAGE, {
        delaySeconds: PREVIEW_ASSET_REQUEUE_DELAY_SECONDS,
      })
      console.info('Re-enqueued preview asset sync for remaining backlog.', {
        delaySeconds: PREVIEW_ASSET_REQUEUE_DELAY_SECONDS,
      })
    } catch (error) {
      console.error('Failed to enqueue follow-up preview asset sync.', error)
    }
  }

  return stats
}
