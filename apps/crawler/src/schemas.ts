import { dateStringSchema, galleryInsertSchema, periodTypeSchema } from '@ehentai-toplist-archive/db/zod'
import { z } from 'zod'

import { MAX_PAGES, PAGE_SIZE } from './toplist-plan'

// =============================================================================
// 解析结果验证 Schemas
// =============================================================================

// 榜单沿用原站时间，gdata 在进入此处前已转换为 UTC 分钟。只有日期时不补零点。
const publishedTimeSchema = z.preprocess(
  value => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') || null : value),
  z.union([dateStringSchema, z.templateLiteral([dateStringSchema, ' ', z.iso.time({ precision: -1 })])]).nullable(),
)

export const GALLERY_URL_PREFIX = 'https://e-hentai.org/g/'

const galleryIdSchema = z.int().positive('gallery_id must be positive')
const galleryLengthSchema = z.int().positive()

// 用解析后的 origin 同时限制协议、主机和端口。外部链接也不应包含登录信息。
function parseSiteUrl(value: string, origin: string): URL | null {
  const url = URL.parse(value)
  return url?.origin === origin && !url.username && !url.password ? url : null
}

const torrentsUrlSchema = z.httpUrl().refine(value => {
  const url = parseSiteUrl(value, 'https://e-hentai.org')
  return (
    url?.pathname === '/gallerytorrents.php'
    && /^[1-9]\d*$/.test(url.searchParams.get('gid') ?? '')
    && /^[a-zA-Z0-9]+$/.test(url.searchParams.get('t') ?? '')
  )
}, 'Expected an E-Hentai gallerytorrents.php URL with gid and t')

// 与 Web 的 remotePatterns 一致。尺寸同步只接受真实图片地址，榜单还需要保存缺图占位值。
export const previewUrlSchema = z
  .httpUrl()
  .refine(value => parseSiteUrl(value, 'https://ehgt.org') !== null, 'Expected an HTTPS image URL on ehgt.org')
const galleryPreviewSchema = previewUrlSchema.or(z.literal('unavailable'))

// gdata 从已入库的原站链接提取 token，路径必须对应当前画廊。
export const parsedGallerySchema = galleryInsertSchema
  .omit({ points: true, created_at: true })
  .extend({
    gallery_id: galleryIdSchema,
    gallery_name: z.string().trim().min(1, 'gallery_name cannot be empty'),
    gallery_url: z.string().trim(),
    gallery_length: galleryLengthSchema.optional(),
    published_time: publishedTimeSchema,
    torrents_url: torrentsUrlSchema.nullish(),
    preview_url: galleryPreviewSchema.nullish(),
  })
  .refine(
    ({ gallery_id, gallery_url }) => {
      const prefix = `${GALLERY_URL_PREFIX}${gallery_id}/`
      return gallery_url.startsWith(prefix) && /^[a-zA-Z0-9]+\/?$/.test(gallery_url.slice(prefix.length))
    },
    { path: ['gallery_url'], message: 'Expected an E-Hentai gallery URL matching gallery_id' },
  )

/**
 * 从 HTML 解析出的 toplist item 数据验证
 */
export const parsedToplistItemSchema = z.object({
  gallery_id: galleryIdSchema,
  rank: z
    .int()
    .min(1)
    .max(MAX_PAGES * PAGE_SIZE),
  points: z.int().nonnegative().nullable(),
  list_date: dateStringSchema,
  period_type: periodTypeSchema,
})

/**
 * parseToplistHtml 的返回值验证
 */
export const crawlResultSchema = z.object({
  galleries: z.array(parsedGallerySchema),
  toplistItems: z.array(parsedToplistItemSchema),
  idConflicts: z.array(parsedToplistItemSchema.shape.rank),
})

// =============================================================================
// update-gallery 解析结果 Schemas
// =============================================================================

// 先独立提取 ID，确保同一 ID 的一条坏数据也能触发重复检测。
export const gdataResponseSchema = z.object({ gmetadata: z.array(z.unknown()), error: z.never().optional() })
export const gdataIdSchema = z.object({ gid: galleryIdSchema })

// API 常用十进制字符串表示数字。避免把空字符串、布尔值或指数写法隐式转为有效值。
const unsignedInteger = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(z.int().positive())
const metadataText = z
  .string()
  .trim()
  .nullish()
  .transform(value => (value && value !== 'unavailable' ? value : null))

export const gdataItemSchema = gdataIdSchema.extend({
  token: z.string().regex(/^[a-zA-Z0-9]+$/),
  error: z.never().optional(),
  category: metadataText,
  uploader: metadataText,
  // 9999-12-31 23:59:59 UTC，确保后续 ISO 转换始终使用四位年份且不会抛错。
  posted: unsignedInteger.pipe(z.number().max(253402300799)).nullish(),
  filecount: unsignedInteger.nullish(),
  rating: z
    .union([
      z.number(),
      z
        .string()
        .regex(/^\d+(?:\.\d+)?$/)
        .transform(Number),
    ])
    .nullish(),
  tags: z
    .array(
      z
        .string()
        .trim()
        // gdata 即使启用 namespace: 1 也会省略 temp 前缀，补全后沿用现有校验和缩写规则。
        .overwrite(tag => (tag.includes(':') ? tag : `temp:${tag}`))
        .regex(/^[^:\s]+:\s*\S/),
    )
    .nullish(),
  thumb: metadataText,
})

// 转换后再次检查字段范围、原站种子链接和图片域名。
export const galleryDetailsSchema = z.object({
  tags: z.string().min(1).nullable(),
  galleryType: z.string().min(1).nullable(),
  publishedTime: publishedTimeSchema,
  uploader: z.string().min(1).nullable(),
  galleryLength: galleryLengthSchema.nullable(),
  rating: z.number().min(0).max(5).nullable(),
  torrentsUrl: torrentsUrlSchema.nullable(),
  // 详情缺图时跳过该列，不能用占位值覆盖已有图片。
  previewUrl: galleryPreviewSchema.nullable().transform(value => (value === 'unavailable' ? null : value)),
})

// =============================================================================
// GitHub API 响应 Schemas
// =============================================================================

// 一个 Release 包含多种格式。按每个资源自己的文件名校验，下载时再选择 db.text.json。
const releaseAssetSchema = z
  .object({
    name: z.string(),
    browser_download_url: z.httpUrl(),
  })
  .refine(
    ({ name, browser_download_url }) => {
      const url = parseSiteUrl(browser_download_url, 'https://github.com')
      const asset = url?.pathname.match(/^\/EhTagTranslation\/Database\/releases\/download\/[^/]+\/([^/]+)$/)
      return asset?.[1] === name
    },
    { path: ['browser_download_url'], message: 'Expected a matching EhTagTranslation/Database release asset URL' },
  )

export const githubReleaseSchema = z.object({ assets: z.array(releaseAssetSchema) })

/**
 * EhTagTranslation db.text.json 文件结构验证
 */
export const tagDbSchema = z.object({
  data: z.array(
    z.object({
      namespace: z.string(),
      data: z.record(
        z.string(),
        z.object({
          name: z.string(),
        }),
      ),
    }),
  ),
})

// =============================================================================
// 类型导出
// =============================================================================

export type ParsedGallery = z.infer<typeof parsedGallerySchema>
export type ParsedToplistItem = z.infer<typeof parsedToplistItemSchema>
export type CrawlResult = z.infer<typeof crawlResultSchema>
export type GalleryDetails = z.infer<typeof galleryDetailsSchema>
export type GithubRelease = z.infer<typeof githubReleaseSchema>
export type TagDb = z.infer<typeof tagDbSchema>
