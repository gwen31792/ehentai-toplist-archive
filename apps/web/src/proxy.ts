import type { NextRequest } from 'next/server'

import createMiddleware from 'next-intl/middleware'

import { pageLinkHeader } from '@/lib/toplist-links'

import { routing } from './i18n/routing'

const handleLocale = createMiddleware(routing)

export default function proxy(request: NextRequest) {
  const response = handleLocale(request)
  response.headers.append('Link', pageLinkHeader(request.nextUrl))
  return response
}

export const config = {
  matcher: ['/((?!api|trpc|_next|_vercel|.*\\..*).*)'],
}
