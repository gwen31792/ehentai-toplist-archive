import { locales } from '@/i18n/routing'
import { DISCOVERY_LINKS, SITE_ORIGIN, TOPLIST_API_PATH, TOPLIST_OPTIONS_PATH } from '@/lib/site'
import { resolveToplistParams } from '@/lib/url-params'

import type { PeriodType } from '@ehentai-toplist-archive/db'

// 只用归档日和周期引用整榜，避免把分页、筛选等个人状态带进公开链接。
export function toplistSearch(date: string, period: PeriodType) {
  return `?${new URLSearchParams({ date, period_type: period })}`
}

export function toplistOptionsHref(date: string, period: PeriodType, locale: string) {
  return `${TOPLIST_OPTIONS_PATH}?${new URLSearchParams({ list_date: date, period_type: period, locale })}`
}

export function toplistDataHref(date: string, period: PeriodType) {
  return `${TOPLIST_API_PATH}?${new URLSearchParams({ list_date: date, period_type: period })}`
}

export function toplistMarkdownHref(locale: string, date: string, period: PeriodType, page = 1) {
  return `/${locale}/index.md${toplistSearch(date, period)}${page === 1 ? '' : `&page=${page}`}`
}

// 通过响应头提供查询说明、规范地址和同榜数据，保持用户看到的页面和交互不变。
export function pageLinkHeader({ pathname, searchParams }: Pick<URL, 'pathname' | 'searchParams'>) {
  const locale = locales.find(lang => pathname === `/${lang}` || pathname === `/${lang}/about`)
  if (!locale) return DISCOVERY_LINKS

  const links = [DISCOVERY_LINKS]
  let suffix = '/about'
  if (pathname === `/${locale}`) {
    const { selectedDateString, selectedType } = resolveToplistParams({
      dateParam: searchParams.get('date'),
      periodTypeParam: searchParams.get('period_type'),
    })
    suffix = toplistSearch(selectedDateString, selectedType)
    links.push(`<${toplistDataHref(selectedDateString, selectedType)}>; rel="alternate"; type="application/json"`)
    // 两种替代格式都从整榜第一页开始，避免沿用网页偏好决定的页码。
    links.push(
      `<${toplistMarkdownHref(locale, selectedDateString, selectedType)}>; rel="alternate"; type="text/markdown"`,
    )
    links.push(
      `<${toplistOptionsHref(selectedDateString, selectedType, locale)}>; rel="related"; type="application/json"`,
    )
  }

  links.push(`<${SITE_ORIGIN}/${locale}${suffix}>; rel="canonical"`)
  for (const lang of locales) {
    links.push(`<${SITE_ORIGIN}/${lang}${suffix}>; rel="alternate"; hreflang="${lang}"`)
  }
  return links.join(', ')
}
