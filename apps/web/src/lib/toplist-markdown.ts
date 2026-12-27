import { DISCOVERY_LINKS, LLMS_PATH, SITE_ORIGIN } from '@/lib/site'
import { parsePageInput } from '@/lib/table-pagination'
import { compactItem } from '@/lib/toplist-item'
import { toplistDataHref, toplistMarkdownHref, toplistSearch } from '@/lib/toplist-links'
import { suggestedApiHref } from '@/lib/toplist-query'

import type { Locale } from '@/i18n/routing'
import type { PeriodType, QueryResponseItem } from '@ehentai-toplist-archive/db'

const PAGE_SIZE = 20
const periods = {
  en: { day: 'Daily toplist', month: 'Monthly toplist', year: 'Yearly toplist', all: 'All-time toplist' },
  zh: { day: '日榜', month: '月榜', year: '年榜', all: '总榜' },
}

// 标题来自外站，不能让换行、竖线、链接或 HTML 改变表格结构。
function markdownRow(row: QueryResponseItem, unknownPoints: string) {
  const { rank, gallery_id, gallery_name, gallery_url, points } = compactItem(row)
  const title = gallery_name.replace(/[\r\n\t\u2028\u2029]+/g, ' ').replace(/[\\|`*_[\]()~!<>&]/g, '\\$&')
  // 没有有效原站地址时，避免网址和邮件地址被解析成可点击的链接。
  const name = gallery_url ? `[${title}](${gallery_url})` : title.replace(/[:.@]/g, '\\$&')
  return `| ${rank} | ${gallery_id} | ${name} | ${points ?? unknownPoints} |`
}

// 不回显原始参数值。仅当请求含有未生效的条件时，才在表格前提示实际榜单和可用的 API 请求。
function queryNotice(url: URL, zh: boolean, date: string, period: PeriodType, page: number | null) {
  const params = url.searchParams
  const ignored = new Set(params.keys())
  const hasExtra = [...ignored].some(key => key !== 'date' && key !== 'period_type' && key !== 'page')
  if (params.get('date') === date && params.getAll('date').length === 1) ignored.delete('date')
  if (params.get('period_type') === period && params.getAll('period_type').length === 1) ignored.delete('period_type')
  if (page !== null && params.getAll('page').length === 1) ignored.delete('page')
  if (!ignored.size) return []

  // 不让任意查询键在 Markdown 中插入链接、换行或指令。
  const keys = [...ignored].map(key =>
    /^[a-zA-Z0-9_-]{1,40}$/.test(key) ? `\`${key}\`` : zh ? '其他参数' : 'other parameters',
  )
  const fields = keys.join(zh ? '、' : ', ')
  const notice = zh
    ? `> 部分参数未生效（${fields}）。实际返回 ${date}（${period}）第 ${page ?? 1} 页。`
    : `> Some parameters were ignored (${fields}). Showing ${date} (${period}), page ${page ?? 1}.`
  const api = hasExtra ? suggestedApiHref(url.search, date, period) : null
  return [api ? `${notice} [${zh ? '按请求条件查询 JSON' : 'Query JSON with these parameters'}](${api})` : notice, '']
}

// 固定页长，与网页的列设置和 Cookie 无关。按记录分页，缺号时仍输出原始名次。
export function markdownResponse(
  rows: QueryResponseItem[],
  locale: Locale,
  date: string,
  period: PeriodType,
  url: URL,
) {
  const zh = locale === 'zh'
  const count = rows.length
  const pages = Math.ceil(count / PAGE_SIZE)
  const requestedPage = parsePageInput(url.searchParams.get('page') ?? '', Math.max(pages, 1))
  const page = requestedPage ?? 1
  const start = (page - 1) * PAGE_SIZE
  const items = rows.slice(start, start + PAGE_SIZE)
  const lines = [`# ${date} ${periods[locale][period]}${zh ? '（UTC 归档）' : ' (UTC archive)'}`, '']
  lines.push(...queryNotice(url, zh, date, period, requestedPage))
  if (count === 0) {
    lines.push(zh ? '共 0 条，当天暂无存档。' : '0 entries. No records archived for this toplist.')
  } else {
    const range = `${start + 1}–${start + items.length}`
    lines.push(
      zh
        ? `共 ${count} 条 · 第 ${page}/${pages} 页 · 本页第 ${range} 条`
        : `${count} ${count === 1 ? 'entry' : 'entries'} · Page ${page}/${pages} · Entries ${range}`,
      '',
      zh ? '| 原始名次 | 画廊 ID | 标题 | 积分 |' : '| Rank | Gallery ID | Title | Points |',
      '| ---: | ---: | --- | ---: |',
      ...items.map(row => markdownRow(row, zh ? '未知' : 'Unknown')),
    )
  }

  // 链接固定本次生效的归档日。使用直链翻页，无需客户端继续发送 Accept。
  const html = `${SITE_ORIGIN}/${locale}${toplistSearch(date, period)}`
  const json = `${SITE_ORIGIN}${toplistDataHref(date, period)}&page=${page}&limit=${PAGE_SIZE}`
  const href = (n: number) => SITE_ORIGIN + toplistMarkdownHref(locale, date, period, n)
  const links = [`[${zh ? '本站榜单' : 'Archive'}](${html})`, `[JSON](${json})`]
  if (page > 1) links.push(`[${zh ? '上一页' : 'Previous'}](${href(page - 1)})`)
  if (page < pages) links.push(`[${zh ? '下一页' : 'Next'}](${href(page + 1)})`)
  links.push(`[${zh ? '查询说明' : 'Query guide'}](${SITE_ORIGIN}${LLMS_PATH})`)
  lines.push('', links.join(' · '), '')

  return new Response(lines.join('\n'), {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Language': locale,
      'Cache-Control': 'no-store',
      'Link': `${DISCOVERY_LINKS}, <${html}>; rel="canonical", <${json}>; rel="alternate"; type="application/json"`,
    },
  })
}
