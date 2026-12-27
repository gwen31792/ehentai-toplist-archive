import type { NextRequest } from 'next/server'

import createMiddleware from 'next-intl/middleware'

import { pageLinkHeader } from '@/lib/toplist-links'

import { routing } from './i18n/routing'

const handleLocale = createMiddleware(routing)

export default function proxy(request: NextRequest) {
  const response = handleLocale(request)
  response.headers.append('Link', pageLinkHeader(request.nextUrl))
  // Markdown 根入口也按 Cookie 和浏览器语言跳转，不能跨用户复用选中的语言。
  if (request.nextUrl.pathname === '/index.md') {
    response.headers.set('Cache-Control', 'private, no-store')
    response.headers.append('Vary', 'Accept-Language, Cookie')
  }
  return response
}

export const config = {
  matcher: ['/index.md', '/((?!api|trpc|_next|_vercel|.*\\..*).*)'],
}
