'use client'

import { createContext, useEffect, useState } from 'react'

import { useParams } from 'next/navigation'

import { hasLocale } from 'next-intl'
import { useStore } from 'zustand'

import { routing } from '@/i18n/routing'
import { createThemeStore } from '@/lib/stores/theme-store'
import { type ThemePreference } from '@/lib/theme'

export const ThemeToggleContext = createContext<(() => void) | undefined>(undefined)

// 根布局在 [locale] 段之上拿不到 locale 参数，这里用 useParams 读当前路由的 locale 设置 lang。
export function LocaleHtml({ children, initialTheme }: { children: React.ReactNode; initialTheme: ThemePreference }) {
  const { locale } = useParams<{ locale?: string }>()

  // 每个根布局独立持有主题，避免服务端请求共享状态，切换语言或页面时也不会重置。
  const [store] = useState(() => createThemeStore(initialTheme))
  const { theme, toggleTheme, migrateLegacyTheme } = useStore(store)
  useEffect(migrateLegacyTheme, [migrateLegacyTheme])

  return (
    <html lang={hasLocale(routing.locales, locale) ? locale : routing.defaultLocale} data-theme={theme}>
      <ThemeToggleContext value={toggleTheme}>{children}</ThemeToggleContext>
    </html>
  )
}
