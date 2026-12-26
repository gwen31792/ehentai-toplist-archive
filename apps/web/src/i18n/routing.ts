import { defineRouting } from 'next-intl/routing'

export const localeCookie = {
  name: 'NEXT_LOCALE',
  maxAge: 60 * 60 * 24 * 365,
  path: '/',
  sameSite: 'lax',
} as const

export const routing = defineRouting({
  locales: ['en', 'zh'],
  defaultLocale: 'en',
  localePrefix: 'always',
  localeCookie,
  // 自动生成的 HTTP 链接会丢失榜单参数，由 proxy 按生效的日期和周期生成 HTTP 多语言链接。
  alternateLinks: false,
})

export const { locales, defaultLocale, localePrefix } = routing
export type Locale = (typeof locales)[number]
