export const THEME_COOKIE = 'theme'
export type Theme = 'light' | 'dark'
export type ThemePreference = Theme | 'system'

export function parseTheme(value: string | null | undefined): ThemePreference {
  return value === 'light' || value === 'dark' ? value : 'system'
}
