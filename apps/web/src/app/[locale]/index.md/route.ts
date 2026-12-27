import { hasLocale } from 'next-intl'

import { locales } from '@/i18n/routing'
import { queryToplistItems, resolveToplistParams } from '@/lib/toplist-data'
import { markdownResponse } from '@/lib/toplist-markdown'

// 带点路径跳过语言代理，直链和 Worker 协商入口都只按路径选择语言。
export async function GET(request: Request, { params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  if (!hasLocale(locales, locale)) return new Response(null, { status: 404 })

  const { searchParams } = new URL(request.url)
  const { selectedDateString: date, selectedType: period } = resolveToplistParams({
    dateParam: searchParams.get('date'),
    periodTypeParam: searchParams.get('period_type'),
  })
  try {
    const rows = await queryToplistItems(date, period)
    return markdownResponse(rows, locale, date, period, searchParams.get('page'))
  } catch (error) {
    console.error('Failed to render Markdown toplist', date, period, error)
    return new Response('Unable to query the toplist.', { status: 500 })
  }
}
