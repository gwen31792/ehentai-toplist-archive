import { type DownloadStats, observeDownload } from './download-stats'
import {
  galleryDetailsSchema,
  type GalleryDetails,
  gdataIdSchema,
  gdataItemSchema,
  gdataResponseSchema,
} from './schemas'
import { AbortCrawlError, TemporaryBanError } from './types'
import { cfFetch, logCloudflareExecutionInfo, NAMESPACE_ABBREVIATIONS } from './utils'

export const GDATA_BATCH_SIZE = 25
export const GDATA_URL = 'https://api.e-hentai.org/api.php'
const NAMESPACE_ORDER = [
  'language',
  'parody',
  'character',
  'group',
  'artist',
  'cosplayer',
  'female',
  'male',
  'mixed',
  'location',
  'other',
]

export interface GalleryRequest {
  gid: number
  token: string
}

export interface GalleryUpdate {
  gid: number
  details: GalleryDetails
}

// API 没有网页的标签强度，保留所有标签。按网页的命名空间顺序排列，同组内保持 API 顺序。
function formatTags(tags: string[]): string | null {
  const normalized = tags.map(tag => {
    const colon = tag.indexOf(':')
    const namespace = tag.slice(0, colon)
    const index = NAMESPACE_ORDER.indexOf(namespace)
    const prefix = Object.hasOwn(NAMESPACE_ABBREVIATIONS, namespace) ? NAMESPACE_ABBREVIATIONS[namespace] : namespace
    return { order: index < 0 ? NAMESPACE_ORDER.length : index, text: `${prefix}:${tag.slice(colon + 1).trim()}` }
  })

  return (
    normalized
      .sort((a, b) => a.order - b.order)
      .map(tag => tag.text)
      .join(', ') || null
  )
}

// 先核对整组 ID，再逐条校验。重复项中即使只有一个通过校验也无法确定该用哪份。
function matchGalleryUpdates(requests: GalleryRequest[], items: unknown[]): GalleryUpdate[] {
  const byId = new Map<number, unknown>()
  for (const item of items) {
    const id = gdataIdSchema.safeParse(item)
    if (!id.success) continue
    const { gid } = id.data
    byId.set(gid, byId.has(gid) ? null : item)
  }

  const updates: GalleryUpdate[] = []
  for (const { gid, token } of requests) {
    const result = gdataItemSchema.safeParse(byId.get(gid))
    if (!result.success || result.data.token !== token) continue

    const row = result.data
    const details = galleryDetailsSchema.safeParse({
      tags: formatTags(row.tags ?? []),
      galleryType: row.category,
      publishedTime:
        row.posted == null ? null : new Date(row.posted * 1000).toISOString().slice(0, 16).replace('T', ' '),
      uploader: row.uploader === '(Disowned)' ? null : row.uploader,
      galleryLength: row.filecount ?? null,
      rating: row.rating ?? null,
      previewUrl: row.thumb,
      torrentsUrl: `https://e-hentai.org/gallerytorrents.php?gid=${gid}&t=${token}`,
    })
    if (!details.success) continue

    // 种子页地址由请求参数生成，不能单凭这个地址判定 API 返回了有效资料。
    if (!Object.entries(details.data).some(([field, value]) => field !== 'torrentsUrl' && value !== null)) continue
    updates.push({ gid, details: details.data })
  }
  return updates
}

// 仅向固定 API 地址匿名发送画廊标识。请求与读取正文共享超时，禁止自动跟随重定向。
export function fetchGalleryUpdates(env: Env, requests: GalleryRequest[]): Promise<GalleryUpdate[]> {
  return observeDownload(
    'gdata',
    stats => fetchGroup(env, requests, stats),
    updates => updates.length,
  )
}

async function fetchGroup(env: Env, requests: GalleryRequest[], stats: DownloadStats) {
  const response = await cfFetch(env, GDATA_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'gdata', gidlist: requests.map(({ gid, token }) => [gid, token]), namespace: 1 }),
    signal: AbortSignal.timeout(30000),
    redirect: 'manual',
  })

  const status = response.status
  stats.status = status
  if ([401, 403, 429, 451].includes(status) || (!response.ok && response.headers.has('Retry-After'))) {
    if (status === 451) {
      // 复用原有地区检查，避免将 API 响应正文写入诊断日志。
      const trace = await logCloudflareExecutionInfo(env, response)
      if (trace?.loc?.toUpperCase() === 'GB') throw new AbortCrawlError('Gallery API blocked in GB.', { status })
    }
    throw new TemporaryBanError('Gallery API access restricted.', { status })
  }

  // API 可能给 JSON 标注 text/html，也可能以 HTTP 200 返回封禁提示。
  const body = await stats.readText(response.body)
  if (body.includes('This IP address has been temporarily banned')) {
    throw new TemporaryBanError('Temporary gallery API ban.', { status })
  }
  if (!response.ok) throw new Error(`Gallery API failed with HTTP ${status}`)
  const payload: unknown = JSON.parse(body)
  // 顶层限流错误可能随 HTTP 200 返回，不能把单个画廊的 error 当成全局限流。
  if (
    payload
    && typeof payload === 'object'
    && 'error' in payload
    && typeof payload.error === 'string'
    && /rate limit|too many requests|request limit|temporarily banned/i.test(payload.error)
  ) {
    throw new TemporaryBanError('Gallery API rate limit.', { status })
  }
  const parsed = gdataResponseSchema.parse(payload)
  return matchGalleryUpdates(requests, parsed.gmetadata)
}
