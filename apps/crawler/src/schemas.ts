import { dateStringSchema, galleryInsertSchema, periodTypeSchema } from '@ehentai-toplist-archive/db/zod'
import { z } from 'zod'

// =============================================================================
// 解析结果验证 Schemas
// =============================================================================

// 两种页面都沿用原站的 YYYY-MM-DD HH:mm。只提供日期时不补零点，也不做时区转换。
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

// 详情请求会带上登录 Cookie，只允许指向当前画廊的原站链接。
export const parsedGallerySchema = galleryInsertSchema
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
  rank: z.int().min(1).max(200),
  list_date: dateStringSchema,
  period_type: periodTypeSchema,
})

/**
 * parseToplistHtml 的返回值验证
 */
export const crawlResultSchema = z.object({
  galleries: z.array(parsedGallerySchema),
  toplistItems: z.array(parsedToplistItemSchema),
})

// =============================================================================
// update-gallery 解析结果 Schemas
// =============================================================================

/**
 * 从 gallery 详情页解析出的数据
 */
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
