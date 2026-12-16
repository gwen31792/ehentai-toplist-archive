import { createStore } from 'zustand/vanilla'

import { parseTheme, THEME_COOKIE, type Theme, type ThemePreference } from '@/lib/theme'

interface ThemeState {
  theme: ThemePreference
  toggleTheme: () => void
  migrateLegacyTheme: () => void
}

// 首次渲染只使用服务端传入的偏好，浏览器存储只在迁移或手动切换时访问。
export function createThemeStore(initialTheme: ThemePreference) {
  return createStore<ThemeState>((set, get) => {
    function selectTheme(theme: Theme) {
      set({ theme })
      const preference = `${THEME_COOKIE}=${theme}`
      try {
        document.cookie = `${preference}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`
        // 浏览器可能静默拒绝 Cookie，确认写入后再清理旧版偏好。
        if (document.cookie.split('; ').includes(preference)) {
          localStorage.removeItem('theme')
        }
      } catch {
        // 禁用存储时仍允许在当前页面切换主题。
      }
    }

    return {
      theme: initialTheme,
      toggleTheme() {
        // 跟随系统时只在点击瞬间查询配色，平时由 CSS 自动响应系统变化。
        const { theme } = get()
        const dark =
          theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
        selectTheme(dark ? 'light' : 'dark')
      },
      migrateLegacyTheme() {
        // 已有 Cookie 或用户刚刚点过按钮时，旧记录不能覆盖当前选择。
        if (get().theme !== 'system') return
        let legacy: ThemePreference
        try {
          legacy = parseTheme(localStorage.getItem('theme'))
        } catch {
          return
        }
        if (legacy !== 'system') selectTheme(legacy)
      },
    }
  })
}
