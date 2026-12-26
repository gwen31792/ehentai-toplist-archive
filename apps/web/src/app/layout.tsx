import { cookies } from 'next/headers'

import './globals.css'
import { LocaleHtml } from '@/components/locale-html'
import { TableStoreProvider } from '@/components/table-store-provider'
import { deserializeTablePreferences, TABLE_PREFERENCES_COOKIE } from '@/lib/table-preferences'
import { parseTheme, THEME_COOKIE } from '@/lib/theme'

export const metadata = {
  title: 'E-Hentai Toplist Archive',
  description: 'browse past gallery toplists of e-hentai',
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies()
  // 服务端只传递手动偏好，跟随系统时由 CSS 在首次绘制前决定配色。
  const initialTheme = parseTheme(cookieStore.get(THEME_COOKIE)?.value)
  const initialTablePreferences = deserializeTablePreferences(cookieStore.get(TABLE_PREFERENCES_COOKIE)?.value)

  return (
    <LocaleHtml initialTheme={initialTheme}>
      <body>
        <TableStoreProvider initialPreferences={initialTablePreferences}>{children}</TableStoreProvider>
      </body>
    </LocaleHtml>
  )
}
