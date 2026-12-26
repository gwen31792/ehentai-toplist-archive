import { locales } from '@/i18n/routing'
import { SITE_ORIGIN } from '@/lib/site'
import { queryArchivedToplists } from '@/lib/toplist-data'
import { toplistSearch } from '@/lib/toplist-links'

import type { MetadataRoute } from 'next'

// OpenNext 的静态资源缓存只读，按请求确定归档上限，由 Cache API 复用榜单清单。
export const dynamic = 'force-dynamic'

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const boards = await queryArchivedToplists()
  // 首页的 canonical 已指向带日期的日榜。Next.js 直接写入 loc，查询串在这里转义一次。
  const paths = boards.map(([date, period]) => toplistSearch(date, period).replaceAll('&', '&amp;'))
  return locales.flatMap(locale => ['/about', ...paths].map(path => ({ url: `${SITE_ORIGIN}/${locale}${path}` })))
}
