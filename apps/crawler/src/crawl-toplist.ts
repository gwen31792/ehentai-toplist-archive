import { galleriesTable, type PeriodType } from '@ehentai-toplist-archive/db'
import { and, inArray, isNull, or, sql } from 'drizzle-orm'
import { defaultTreeAdapter, type DefaultTreeAdapterTypes as Html, parse } from 'parse5'

import { type DownloadStats, observeDownload } from './download-stats'
import { parsedGallerySchema, parsedToplistItemSchema } from './schemas'
import { getTagTranslationMap, translateTagsWithMap } from './tag-translation'
import { type Page, toplistUrl, utcDate } from './toplist-plan'
import { ehentaiFetch, getDbClient, NAMESPACE_ABBREVIATIONS, publishedTimeForUpdate, retryD1Operation } from './utils'

import type { CrawlResult, GalleryItem, ToplistItem } from './types'

// Toplist 页可见标签会省略部分 namespace，优先使用 title 中的完整 namespace 生成可翻译的标准 key。
function normalizeToplistTag(title: string | undefined, fallbackText: string): string {
  const fallback = fallbackText.trim()
  const normalizedTitle = title?.trim()

  if (!normalizedTitle) {
    return fallback
  }

  const namespaceSeparatorIndex = normalizedTitle.indexOf(':')
  if (namespaceSeparatorIndex <= 0 || namespaceSeparatorIndex >= normalizedTitle.length - 1) {
    return fallback
  }

  const namespaceText = normalizedTitle.slice(0, namespaceSeparatorIndex).trim()
  const tagText = normalizedTitle.slice(namespaceSeparatorIndex + 1).trim()
  if (!namespaceText || !tagText) {
    return fallback
  }

  const namespace = NAMESPACE_ABBREVIATIONS[namespaceText] ?? namespaceText
  return `${namespace}:${tagText}`
}

// 先校验整个文本，防止 parseInt 截断尾缀或删逗号后把破损数字当成有效积分。
export function parsePoints(text: string): number | null {
  const value = text.trim()
  if (!/^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)$/.test(value)) return null
  const number = Number(value.replaceAll(',', ''))
  return Number.isSafeInteger(number) ? number : null
}

function parseGalleryId(value: string | undefined) {
  if (!value || !/^[1-9]\d*$/.test(value)) return undefined
  const id = Number(value)
  return Number.isSafeInteger(id) ? id : undefined
}

// 仅解析弹窗内的参数串。重复键或损坏值不能截取前缀，也不能把无归属的 token 拼到详情 ID 上。
function parseTorrentParams(onclick: string | undefined) {
  const target = onclick?.match(/(['"])([^'"]*gid=[^'"]*)\1/)?.[2]
  if (!target) return {}
  const params = new URLSearchParams(target.slice(target.indexOf('?') + 1))
  const ids = params.getAll('gid')
  const tokens = params.getAll('t')
  const id = ids.length === 1 ? parseGalleryId(ids[0]) : undefined
  const token = tokens.length === 1 && /^[a-zA-Z0-9]+$/.test(tokens[0]) ? tokens[0] : undefined
  return { id, token }
}

// 按文档顺序遍历。每层只记录下一个子节点的位置，避免外部 HTML 过深时递归溢出。
function* descendants(root: Html.ParentNode | undefined, mode: 'elements' | 'text') {
  if (!root) return
  // 沿用原解析行为：整页查找和取文本时进入模板，单元格内查找元素时跳过模板内容。
  const includeTemplates = root.nodeName === '#document' || mode === 'text'
  const stack = [{ children: root.childNodes, index: 0, inDiv: false }]
  while (stack.length) {
    const parent = stack[stack.length - 1]
    const node = parent.children[parent.index++]
    if (!node) {
      stack.pop()
      continue
    }
    yield { node, inDiv: parent.inDiv }
    if (!defaultTreeAdapter.isElementNode(node)) continue
    const children = includeTemplates && 'content' in node ? node.content.childNodes : node.childNodes
    if (children.length) stack.push({ children, index: 0, inDiv: parent.inDiv || node.tagName === 'div' })
  }
}

function elements(root: Html.ParentNode | undefined, tag: string) {
  const matches: Html.Element[] = []
  for (const { node } of descendants(root, 'elements')) {
    if (defaultTreeAdapter.isElementNode(node) && node.tagName === tag) matches.push(node)
  }
  return matches
}

function text(root: Html.Element | undefined) {
  let value = ''
  for (const { node } of descendants(root, 'text')) {
    if (defaultTreeAdapter.isTextNode(node)) value += node.value
  }
  return value
}

function attr(node: Html.Element | undefined, name: string) {
  return node?.attrs.find(attribute => attribute.name === name)?.value
}

// 预览单元格中，元数据位于第二个有 div 祖先的 div 下。一次遍历同时取首张图和首个带 gid 的弹窗。
function previewFields(cell: Html.Element | undefined) {
  let img: Html.Element | undefined
  let metadataRoot: Html.Element | undefined
  let popUp: string | undefined
  let nestedDivs = 0
  for (const { node, inDiv } of descendants(cell, 'elements')) {
    if (!defaultTreeAdapter.isElementNode(node)) continue
    if (node.tagName === 'img') img ??= node
    if (node.tagName === 'div' && inDiv) {
      nestedDivs++
      if (nestedDivs === 2) metadataRoot = node
    }
    const onclick = attr(node, 'onclick')
    if (onclick?.includes('gid=')) popUp ??= onclick
  }
  return { img, popUp, metadata: elements(metadataRoot, 'div') }
}

// 排名与画廊独立校验，详情链接、标题等缺失不应导致合法排名消失。
export function parseToplistHtml(
  data: string | Html.Document,
  period_type: PeriodType,
  list_date: string,
): CrawlResult {
  const doc = typeof data === 'string' ? parse(data) : data
  const galleries: GalleryItem[] = []
  const toplistItems: ToplistItem[] = []
  const idConflicts: number[] = []

  elements(doc, 'tr').forEach(row => {
    const [ranking, category, preview, details, author] = row.childNodes
      .filter(defaultTreeAdapter.isElementNode)
      .filter(node => node.tagName === 'td')
    const [rankNode, pointsNode] = elements(ranking, 'p')
    const rankText = text(rankNode).trim()
    if (!rankText.startsWith('#')) return
    const rank = parsePoints(rankText.slice(1))
    const points = parsePoints(text(pointsNode))
    const gallery_type = text(elements(category, 'div')[0]).trim() || undefined
    const { img, popUp, metadata } = previewFields(preview)
    const gallery_name = attr(img, 'alt') || ''
    const preview_url = attr(img, 'src')?.trim() || 'unavailable'
    const published_time = text(metadata[2])
    // 缺失的可选字段用 undefined，让 Drizzle 在更新已有画廊时跳过该列。
    const lengthText = text(metadata[3])
      .replace(/,/g, '')
      .match(/-?\d+(?:\.\d+)?/)?.[0]
    const gallery_length = lengthText === undefined ? undefined : Number(lengthText)

    const gallery_url = attr(elements(details, 'a')[0], 'href')?.trim()
    const { id: torrentId, token: torrentToken } = parseTorrentParams(popUp)
    const linkedId = parseGalleryId(gallery_url?.match(/^https:\/\/e-hentai\.org\/g\/(\d+)\//)?.[1])
    // 两个来源均有 ID 却不一致时，不能把该行积分错记给任意一方。
    if (torrentId && linkedId && torrentId !== linkedId) {
      if (rank !== null) idConflicts.push(rank)
      return
    }
    const gallery_id = torrentId ?? linkedId
    const torrents_url =
      torrentId && torrentToken
        ? `https://e-hentai.org/gallerytorrents.php?gid=${torrentId}&t=${torrentToken}`
        : undefined

    const tags = elements(elements(details, 'div')[1], 'div')
      .map(el => normalizeToplistTag(attr(el, 'title'), text(el)))
      .filter(Boolean)
      .join(', ')

    const uploader = elements(author, 'a').map(text).join('').trim() || undefined

    const item = parsedToplistItemSchema.safeParse({ gallery_id, rank, list_date, period_type, points })
    if (!item.success) return
    toplistItems.push(item.data)

    // 验证并添加 gallery 数据
    const galleryResult = parsedGallerySchema.safeParse({
      gallery_id,
      gallery_name,
      gallery_type,
      tags: tags || undefined,
      published_time,
      uploader,
      gallery_length,
      preview_url,
      torrents_url,
      gallery_url,
    })

    if (galleryResult.success) {
      galleries.push(galleryResult.data)
    }
  })
  return { galleries, toplistItems, idConflicts }
}

export type FetchResult = { data: CrawlResult; fetchedAt: number } | { failure: string; cooldownUntil?: number }

// Retry-After 支持等待秒数和 HTTP 日期。即使原站只要求短暂停顿，也至少冷却一小时。
function cooldown(response: Response) {
  const header = response.headers.get('Retry-After')?.trim() ?? ''
  const now = Date.now()
  const requested = /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header)
  return Math.max(now + 3600000, requested || 0)
}

// 一次调用只取一个原站页面。HTTP 200 也可能是封禁提示。
export function crawlToplistPage(env: Env, page: Page): Promise<FetchResult> {
  return observeDownload(
    'toplist',
    stats => fetchPage(env, page, stats),
    result => ('data' in result ? result.data.toplistItems.length : null),
  )
}

async function fetchPage(env: Env, page: Page, stats: DownloadStats): Promise<FetchResult> {
  const signal = AbortSignal.timeout(30000)
  let html: string
  try {
    const response = await ehentaiFetch(env, toplistUrl(page), page.list_date, {
      method: 'GET',
      redirect: 'manual',
      signal,
    })
    const { status } = response
    stats.status = status
    if (status === 429) return { failure: 'http_429', cooldownUntil: cooldown(response) }
    html = await stats.readText(response.body)
    if (/This IP address has been temporarily banned/i.test(html)) {
      return { failure: 'temporary_ban', cooldownUntil: cooldown(response) }
    }
    if (!response.ok) return { failure: 'http_' + status }
  } catch {
    return { failure: signal.aborted ? 'timeout' : 'network' }
  }
  const fetchedAt = Date.now()
  try {
    const doc = parse(html)
    const data = parseToplistHtml(doc, page.period_type, page.list_date)
    // 只在没有有效排名时检查提示页，避免把标题中的同名词语误判为拒绝访问。
    if (!data.toplistItems.length) {
      const denied = /^(?:access denied|forbidden)\b/i
      if (['title', 'h1', 'body'].some(tag => denied.test(text(elements(doc, tag)[0]).trim()))) {
        return { failure: 'denied' }
      }
    }
    return { data, fetchedAt }
  } catch {
    return { failure: 'parse' }
  }
}

// 只补写尚未由详情任务接管的画廊。KV 暂缺时仍能以原文展示。
export async function storeToplistGalleries(env: Env, galleries: GalleryItem[], date: string) {
  const db = getDbClient(env)
  const GALLERY_BATCH_SIZE = 10
  if (!galleries.length) return
  const translationMap = await getTagTranslationMap(
    env.KV,
    galleries.flatMap(gallery => gallery.tags?.split(', ').filter(Boolean) ?? []),
  ).catch(() => {
    console.warn('Toplist translation unavailable.', { date })
    return new Map<string, string>()
  })
  // 只有部分命中时才需要逐项合并。整组缺译由 upsert 直接保留原值。
  const partial = galleries.filter(gallery => {
    const tags = gallery.tags?.split(', ') ?? []
    return tags.some(tag => translationMap.get(tag)) && tags.some(tag => !translationMap.get(tag))
  })
  const previous = new Map<number, string | null>()
  if (partial.length) {
    const originals = new Map(partial.map(g => [g.gallery_id, g.tags]))
    const { gallery_id, tags, tags_zh, updated_at } = galleriesTable
    const saved = await retryD1Operation(() =>
      db
        .select({ gallery_id, tags, tags_zh })
        .from(galleriesTable)
        .where(and(isNull(updated_at), inArray(gallery_id, [...originals.keys()]))),
    )
    for (const row of saved) {
      if (row.tags === originals.get(row.gallery_id)) previous.set(row.gallery_id, row.tags_zh)
    }
  }

  const galleryStatements = galleries.map(gallery => {
    const tagsZh =
      translateTagsWithMap(gallery.tags ?? null, translationMap, previous.get(gallery.gallery_id)) ?? undefined
    const set = {
      gallery_name: gallery.gallery_name,
      gallery_type: gallery.gallery_type,
      tags: gallery.tags,
      // KV 暂缺且原文未变时保留已有译文。原文变化则不能套用旧翻译。
      tags_zh:
        gallery.tags && tagsZh === gallery.tags
          ? sql`CASE WHEN ${galleriesTable.tags}=excluded.tags THEN coalesce(${galleriesTable.tags_zh}, excluded.tags_zh) ELSE excluded.tags_zh END`
          : tagsZh,
      published_time: publishedTimeForUpdate(gallery.published_time),
      uploader: gallery.uploader,
      gallery_length: gallery.gallery_length,
      torrents_url: gallery.torrents_url,
      preview_url: gallery.preview_url === 'unavailable' ? undefined : gallery.preview_url,
      gallery_url: gallery.gallery_url,
    }
    // 与 Drizzle 的 SET 一样跳过 undefined，按合并后的值比较，IS NOT 也能识别 NULL 被补齐。
    const changes = Object.entries(set).map(([key, value]) =>
      value === undefined ? undefined : sql`${galleriesTable[key as keyof typeof set]} IS NOT ${value}`,
    )
    return db
      .insert(galleriesTable)
      .values({ ...gallery, tags_zh: tagsZh, created_at: date })
      .onConflictDoUpdate({
        target: galleriesTable.gallery_id,
        set,
        // updated_at 非空表示详情页任务已经接管过，避免用榜单页少量 tags 降级覆盖完整数据。
        setWhere: and(isNull(galleriesTable.updated_at), or(...changes)),
      })
  })

  // 分批写入以避免 D1 超时
  for (let i = 0; i < galleryStatements.length; i += GALLERY_BATCH_SIZE) {
    const [first, ...rest] = galleryStatements.slice(i, i + GALLERY_BATCH_SIZE)

    // 每组独立重试，写失败交由队列恢复，不把数据库异常当作成功。
    await retryD1Operation(async () => {
      if (date !== utcDate()) return
      await db.batch([first, ...rest])
    })
  }
}
