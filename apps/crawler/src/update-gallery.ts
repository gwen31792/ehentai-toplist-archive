import { galleriesTable } from '@ehentai-toplist-archive/db'
import * as cheerio from 'cheerio'
import { and, asc, count, eq, isNull, lt, or, sql } from 'drizzle-orm'
import { DrizzleQueryError } from 'drizzle-orm/errors'
import { z } from 'zod'

import { type GalleryDetails, galleryDetailsSchema, GALLERY_URL_PREFIX } from './schemas'
import { translateTags } from './tag-translation'
import { TemporaryBanError } from './types'
import {
  delay,
  ehentaiFetch,
  getDbClient,
  NAMESPACE_ABBREVIATIONS,
  publishedTimeForUpdate,
  retryD1Operation,
} from './utils'

export const UPDATE_GALLERY_MESSAGE = 'update-gallery'

// 批量补全 gallery 详情页信息，并在成功或失败后更新 updated_at，避免重复打同一批数据。
export async function handleUpdateGallery(env: Env): Promise<void> {
  console.log('Update gallery task started.')
  const db = getDbClient(env)

  // 计算一个月前的日期
  const oneMonthAgo = new Date()
  oneMonthAgo.setMonth(oneMonthAgo.getMonth() - 1)
  const thresholdDate = oneMonthAgo.toISOString().split('T')[0]

  // 与榜单校验保持一致，在计数和截取批次前排除旧数据中缺失或错误的详情链接。
  const prefix = sql`${GALLERY_URL_PREFIX} || ${galleriesTable.gallery_id} || '/'`
  const token = sql`substr(${galleriesTable.gallery_url}, length(${prefix}) + 1)`
  const needsUpdate = and(
    or(isNull(galleriesTable.updated_at), lt(galleriesTable.updated_at, thresholdDate)),
    sql`${galleriesTable.gallery_url} GLOB (${prefix} || '[a-zA-Z0-9]*')`,
    // SQLite GLOB 的 * 可匹配任意字符，另行限制 token 只含字母数字，末尾可带一个斜杠。
    sql`${token} NOT GLOB '*[^a-zA-Z0-9/]*' AND ${token} NOT GLOB '*/?*'`,
  )
  const totalResult = await db.select({ count: count() }).from(galleriesTable).where(needsUpdate).get()

  console.log(`Total galleries needing update: ${totalResult?.count ?? 0}`)

  // SQLite 中 NULL 比任何值都小，所以 ASC 排序时 NULL 会排在最前面
  const galleries = await db
    .select({ gallery_id: galleriesTable.gallery_id, gallery_url: galleriesTable.gallery_url })
    .from(galleriesTable)
    .where(needsUpdate)
    .orderBy(asc(galleriesTable.updated_at))
    .limit(100)
    .all()

  if (galleries.length === 0) {
    console.log('No galleries found needing update.')
    return
  }

  console.log(`Found ${galleries.length} galleries to update.`)

  for (const gallery of galleries) {
    if (!gallery.gallery_url) continue
    console.log(`Processing gallery: ${gallery.gallery_id} - ${gallery.gallery_url}`)

    try {
      const response = await ehentaiFetch(env, gallery.gallery_url)

      if (!response.ok) {
        // 如果画廊不存在 (404) 或已删除 (410)，更新 updated_at 以避免重复重试
        if (response.status === 404 || response.status === 410) {
          console.warn(
            `Gallery ${gallery.gallery_id} is gone (${response.status}). Updating timestamp to skip future checks.`,
          )
          // 使用当前时间更新，避免死循环
          await retryD1Operation(() =>
            db
              .update(galleriesTable)
              .set({ updated_at: new Date().toISOString().split('T')[0] })
              .where(eq(galleriesTable.gallery_id, gallery.gallery_id)),
          )
        } else {
          console.error(`Failed to fetch gallery page: ${response.status} ${response.statusText}`)
        }

        continue
      }

      const html = await response.text()
      console.log(`Fetched page content, length: ${html.length}`)

      if (html.includes('This IP address has been temporarily banned')) {
        console.error('Temporary ban detected. Stopping update-gallery task.')
        throw new TemporaryBanError('Temporary IP ban encountered while updating gallery.', {
          gallery_id: gallery.gallery_id,
          gallery_url: gallery.gallery_url,
        })
      }

      // 如果画廊页面显示 "Gallery not found."，只更新 updated_at
      if (html.includes('Gallery not found.')) {
        console.warn(`Gallery ${gallery.gallery_id} not found. Updating timestamp only.`)
        await retryD1Operation(() =>
          db
            .update(galleriesTable)
            .set({ updated_at: new Date().toISOString().split('T')[0] })
            .where(eq(galleriesTable.gallery_id, gallery.gallery_id)),
        )
        continue
      }

      // 验证解析出的数据
      const parseResult = galleryDetailsSchema.safeParse(parseGalleryDetails(html, gallery.gallery_id))

      if (!parseResult.success) {
        console.warn(`Invalid gallery details for gallery ${gallery.gallery_id}:`, z.flattenError(parseResult.error))
        // 验证失败时只更新 updated_at，避免写入无效数据
        await retryD1Operation(() =>
          db
            .update(galleriesTable)
            .set({ updated_at: new Date().toISOString().split('T')[0] })
            .where(eq(galleriesTable.gallery_id, gallery.gallery_id)),
        )
        continue
      }

      const details = parseResult.data
      console.log(`Parsed details for gallery ${gallery.gallery_id}:`, details)

      // 从 KV 中批量读取标签翻译
      const tagsZh = await translateTags(env.KV, details.tags)
      console.log(`Translated tags for gallery ${gallery.gallery_id}:`, tagsZh)

      await retryD1Operation(() =>
        db
          .update(galleriesTable)
          .set({
            ...(details.tags && { tags: details.tags }),
            ...(tagsZh && { tags_zh: tagsZh }),
            ...(details.galleryType && { gallery_type: details.galleryType }),
            published_time: publishedTimeForUpdate(details.publishedTime),
            ...(details.uploader && { uploader: details.uploader }),
            ...(details.galleryLength && { gallery_length: details.galleryLength }),
            ...(details.rating !== null && { rating: details.rating }),
            ...(details.torrentsUrl && { torrents_url: details.torrentsUrl }),
            ...(details.previewUrl && { preview_url: details.previewUrl }),
            updated_at: new Date().toISOString().split('T')[0],
          })
          .where(eq(galleriesTable.gallery_id, gallery.gallery_id)),
      )

      // 避免请求过快，等待 5 秒
      await delay(5000)
    } catch (error) {
      if (error instanceof TemporaryBanError) {
        console.warn('Update gallery task terminated early due to temporary IP ban.', error.context)
        return
      }
      if (error instanceof DrizzleQueryError) {
        const cause = error.cause as Error | undefined
        console.error(`Drizzle error processing gallery ${gallery.gallery_id}:`, {
          message: error.message,
          query: error.query,
          params: error.params,
          causeMessage: cause?.message,
          causeStack: cause?.stack,
        })
        continue
      }
      console.error(`Error processing gallery ${gallery.gallery_id}:`, error)
    }
  }
}

// 从 gallery 详情页 HTML 中提取数据库需要的详情字段，供后续校验和写入使用。
function parseGalleryDetails(html: string, galleryId: number): GalleryDetails {
  const $ = cheerio.load(html)
  let publishedTime: string | null = null
  let galleryLength: number | null = null

  $('td.gdt1').each((_, td) => {
    const label = $(td).text().trim()
    const value = $(td).next('td.gdt2').text().trim()

    if (label === 'Posted:') {
      publishedTime = value || null
    }

    if (label === 'Length:') {
      // 提取数字部分（如 "889 pages" -> 889）
      const match = value.match(/^(\d+)/)
      if (match) {
        galleryLength = parseInt(match[1], 10)
      }
    }
  })

  const gdnDiv = $('#gdn')
  const uploaderText = gdnDiv.text().trim()
  const uploader = uploaderText === '(Disowned)' ? null : gdnDiv.find('a').first().text().trim() || null

  // 查找文本以 "Torrent Download" 开头的 <a> 标签
  const torrentLink = $('a')
    .filter((_, a) => $(a).text().trim().startsWith('Torrent Download'))
    .first()
  const onclick = torrentLink.attr('onclick')
  const torrentsUrl = onclick?.match(/https?:\/\/[^']+/)?.[0]?.replace(/&amp;/g, '&') || null

  // 从 #gleft #gd1 > div 的 style 属性中提取 url(...)
  // 示例: background:transparent url(https://ehgt.org/w/01/370/52871-unblcotr.webp) 0 0 no-repeat
  const style = $('#gleft #gd1 > div').first().attr('style')
  const previewUrl = style?.match(/url\(([^)]+)\)/)?.[1] || null

  const ratingText = $('#rating_label').text().trim()
  const ratingMatch = ratingText.match(/Average:\s*(\d+(?:\.\d+)?)/)
  const ratingValue = ratingMatch ? Number(ratingMatch[1]) : null
  const rating = ratingValue !== null && ratingValue >= 0 && ratingValue <= 5 ? ratingValue : null

  const tags: string[] = []
  $('#taglist table tbody tr').each((_, tr) => {
    const namespaceText = $(tr).find('td.tc').text().trim().replace(':', '')
    const namespace = NAMESPACE_ABBREVIATIONS[namespaceText] ?? namespaceText

    // 对于每个 namespace，优先使用 .gt 标签
    // 如果该 namespace 下没有 .gt 标签，则回退使用 .gtl 标签
    // 如果还没有，则回退使用 .gtw 标签
    const tagCell = $(tr).find('td').not('.tc')
    const gtDivs = tagCell.find('div.gt')
    const gtlDivs = tagCell.find('div.gtl')
    const gtwDivs = tagCell.find('div.gtw')
    const targetDivs = gtDivs.length > 0 ? gtDivs : gtlDivs.length > 0 ? gtlDivs : gtwDivs

    targetDivs.each((_, div) => {
      const tag = $(div).find('a').text().trim()
      if (tag) {
        tags.push(`${namespace}:${tag}`)
      }
    })
  })

  if (tags.length === 0) {
    // 可能是 gallery 过于小众，需要手动给它们加个 tag
    // 例子：https://e-hentai.org/g/508505/6b3c6730f0/
    console.error(`No tags found for gallery ${galleryId}.`)
  }

  return {
    tags: tags.length > 0 ? tags.join(', ') : null,
    galleryType: $('#gdc > div').first().text().trim() || null,
    publishedTime,
    uploader,
    galleryLength,
    rating,
    torrentsUrl,
    previewUrl,
  }
}
