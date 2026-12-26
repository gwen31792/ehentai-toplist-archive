'use client'

import { useEffect, useRef, useState, useTransition } from 'react'

import { Languages } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'

import { PendingStatusBadge } from '@/components/pending-status-badge'
import { localeCookie, locales, type Locale } from '@/i18n/routing'
import { usePathname, useRouter } from '@/lib/navigation'

export function LanguageSelector() {
  const [isOpen, setIsOpen] = useState(false)
  const [isPending, startTransition] = useTransition()
  const dropdownRef = useRef<HTMLDivElement>(null)
  const pathname = usePathname()
  const router = useRouter()
  const currentLocale = useLocale()
  const pendingStatusT = useTranslations('components.pendingStatus')

  const toggleDropdown = () => {
    if (isPending) {
      return
    }

    setIsOpen(open => !open)
  }

  const selectLanguage = (locale: Locale) => {
    setIsOpen(false)
    if (isPending || locale === currentLocale) {
      return
    }

    // usePathname 不含查询参数，保留当前榜单、页码和其他查询参数。
    startTransition(() => {
      router.replace({ pathname, query: window.location.search }, { locale })
    })
  }

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [])

  useEffect(() => {
    // 首次访问的语言与浏览器偏好一致时，next-intl 可能没有写 Cookie。
    const { name, path, maxAge, sameSite } = localeCookie
    const preference = `${name}=${currentLocale}`
    if (!document.cookie.split('; ').includes(preference)) {
      document.cookie = `${preference}; path=${path}; max-age=${maxAge}; SameSite=${sameSite}`
    }

    try {
      localStorage.setItem('preferred-language', currentLocale)
    } catch {
      // 禁用本地存储时仍可通过 URL 和 Cookie 切换语言。
    }
  }, [currentLocale])

  const languageNames = {
    en: 'English',
    zh: '中文',
  }

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        onClick={toggleDropdown}
        className="flex items-center rounded-full bg-zinc-100 p-2 text-zinc-900 transition-colors hover:text-zinc-600 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:text-zinc-400"
        disabled={isPending}
      >
        <Languages size={24} />
      </button>
      {isOpen && (
        <div className="absolute right-0 z-20 mt-2 min-w-30 rounded-md bg-white py-2 whitespace-nowrap shadow-xl dark:bg-zinc-800">
          {locales.map(locale => (
            <button
              key={locale}
              className={`block w-full px-4 py-2 text-left text-sm text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-700 ${
                currentLocale === locale ? 'bg-zinc-100 dark:bg-zinc-700' : ''
              }`}
              onClick={() => selectLanguage(locale)}
              disabled={isPending}
            >
              {languageNames[locale]}
            </button>
          ))}
        </div>
      )}
      <PendingStatusBadge
        show={isPending}
        text={pendingStatusT('updatingResults')}
        className="right-0 left-auto translate-x-0"
      />
    </div>
  )
}
