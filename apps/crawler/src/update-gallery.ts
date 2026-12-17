import { galleriesTable as galleries } from '@ehentai-toplist-archive/db'
import { and, asc, count, eq, gt, inArray, isNull, lt, lte, or, sql, type SQLWrapper } from 'drizzle-orm'

import { fetchGalleryUpdates, GDATA_BATCH_SIZE, type GalleryRequest, type GalleryUpdate } from './gallery-api'
import { GALLERY_URL_PREFIX } from './schemas'
import { getTagTranslationMap, translateTagsWithMap } from './tag-translation'
import { AbortCrawlError, TemporaryBanError } from './types'
import { delay, getDbClient, publishedTimeForUpdate, retryD1Operation } from './utils'

export const UPDATE_GALLERY_MESSAGE = 'update-gallery'
type Db = ReturnType<typeof getDbClient>

// 沿用原有的月度复查条件。计数和取数都在 LIMIT 前排除不合法的画廊链接。
async function selectCandidates(db: Db): Promise<GalleryRequest[]> {
  const oneMonthAgo = new Date()
  oneMonthAgo.setMonth(oneMonthAgo.getMonth() - 1)
  const thresholdDate = oneMonthAgo.toISOString().slice(0, 10)
  const prefix = sql`${GALLERY_URL_PREFIX} || ${galleries.gallery_id} || '/'`
  const tail = sql`substr(${galleries.gallery_url}, length(${prefix}) + 1)`
  const needsUpdate = and(
    or(isNull(galleries.updated_at), lt(galleries.updated_at, thresholdDate)),
    gt(galleries.gallery_id, 0),
    lte(galleries.gallery_id, Number.MAX_SAFE_INTEGER),
    sql`${galleries.gallery_url} GLOB (${prefix} || '[a-zA-Z0-9]*')`,
    // SQLite GLOB 的 * 可匹配任意字符，另行限制 token 只含字母数字，末尾可带一个斜杠。
    sql`${tail} NOT GLOB '*[^a-zA-Z0-9/]*' AND ${tail} NOT GLOB '*/?*'`,
  )
  const total = await db.select({ count: count() }).from(galleries).where(needsUpdate).get()
  console.log(`Total galleries needing update: ${total?.count ?? 0}`)

  return db
    .select({
      gid: galleries.gallery_id,
      token: sql<string>`rtrim(${tail}, '/')`,
    })
    .from(galleries)
    .where(needsUpdate)
    .orderBy(asc(galleries.updated_at))
    .limit(100)
    .all()
}

// 已取得整组响应，但某些画廊没有可用详情。与旧版空页或校验失败一样，只记录检查日期。
async function markChecked(db: Db, group: GalleryRequest[], updates: GalleryUpdate[]) {
  const valid = new Set(updates.map(item => item.gid))
  const missing = group.map(item => item.gid).filter(gid => !valid.has(gid))
  try {
    await retryD1Operation(() =>
      db
        .update(galleries)
        .set({ updated_at: new Date().toISOString().slice(0, 10) })
        .where(inArray(galleries.gallery_id, missing)),
    )
  } catch {
    console.warn('Could not record gallery check dates.', { count: missing.length })
  }
}

// 有效元数据可以补齐旧占位记录。明确标记为 expunged 时只补空缺，保护已有的历史资料。
function galleryStatement(
  db: Db,
  { gid, details, expunged }: GalleryUpdate,
  translations: ReadonlyMap<string, string>,
) {
  const tagsZh = translateTagsWithMap(details.tags, translations)
  // 原文和译文是否能同时替换，由旧的原文标签决定。
  const textValue = (column: SQLWrapper, value: string | null, source = column) => {
    if (!value) return undefined
    if (!expunged) return value
    return sql`CASE WHEN ${source} IS NULL OR ${source} IN ('', 'unavailable') THEN ${value} ELSE ${column} END`
  }

  return db
    .update(galleries)
    .set({
      tags: textValue(galleries.tags, details.tags),
      tags_zh: textValue(galleries.tags_zh, tagsZh, galleries.tags),
      gallery_type: textValue(galleries.gallery_type, details.galleryType),
      published_time: expunged
        ? textValue(galleries.published_time, details.publishedTime)
        : publishedTimeForUpdate(details.publishedTime),
      uploader: textValue(galleries.uploader, details.uploader),
      gallery_length:
        expunged && details.galleryLength !== null
          ? sql`CASE WHEN ${galleries.gallery_length} > 0 THEN ${galleries.gallery_length} ELSE ${details.galleryLength} END`
          : (details.galleryLength ?? undefined),
      rating:
        expunged && details.rating !== null
          ? sql`coalesce(${galleries.rating}, ${details.rating})`
          : (details.rating ?? undefined),
      torrents_url: textValue(galleries.torrents_url, details.torrentsUrl),
      preview_url: textValue(galleries.preview_url, details.previewUrl),
      updated_at: new Date().toISOString().slice(0, 10),
    })
    .where(eq(galleries.gallery_id, gid))
}

// 同组复用翻译表。KV 异常时保留需要翻译的记录，无标签记录仍可独立完成。
async function saveGroup(env: Env, db: Db, updates: GalleryUpdate[]) {
  let translations: Map<string, string>
  let writable = updates
  try {
    translations = await getTagTranslationMap(
      env.KV,
      updates.flatMap(item => item.details.tags?.split(', ') ?? []),
    )
  } catch {
    console.warn('Gallery tag translation lookup failed.')
    writable = updates.filter(item => !item.details.tags)
    translations = new Map()
  }
  if (!writable.length) return 0

  // 批次回滚时逐条写，隔离出错的画廊。
  if (writable.length > 1) {
    try {
      const [first, ...rest] = writable.map(item => galleryStatement(db, item, translations))
      await retryD1Operation(() => db.batch([first, ...rest]))
      return writable.length
    } catch {
      console.warn('Gallery batch failed. Writing entries separately.')
    }
  }

  let saved = 0
  for (const item of writable) {
    try {
      await retryD1Operation(() => galleryStatement(db, item, translations))
      saved++
    } catch {
      console.warn('Gallery write failed.', { gid: item.gid })
    }
  }
  return saved
}

// 每小时最多处理 100 条，分组串行请求。未发出请求的画廊不修改日期。
export async function handleUpdateGallery(env: Env): Promise<void> {
  const db = getDbClient(env)
  const startedAt = Date.now()
  const candidates = await selectCandidates(db)
  let requested = 0
  let saved = 0
  let requests = 0
  for (let start = 0; start < candidates.length; start += GDATA_BATCH_SIZE) {
    if (requests > 0) await delay(5000)
    const group = candidates.slice(start, start + GDATA_BATCH_SIZE)
    requested += group.length
    requests++
    try {
      const updates = await fetchGalleryUpdates(env, group)
      if (updates.length !== group.length) {
        await markChecked(db, group, updates)
      }
      saved += await saveGroup(env, db, updates)
    } catch (error) {
      if (error instanceof TemporaryBanError || error instanceof AbortCrawlError) {
        console.warn(error.message, error.context)
        break
      }
      // 整组请求异常时沿用旧逻辑，不改检查日期。错误正文可能含有 token，日志只记类型。
      console.warn('Gallery API request failed.', {
        count: group.length,
        type: error instanceof Error ? error.name : 'unknown',
      })
    }
  }
  console.log('Gallery update finished.', {
    requests,
    requested,
    saved,
    failed: requested - saved,
    elapsedMs: Date.now() - startedAt,
  })
}
