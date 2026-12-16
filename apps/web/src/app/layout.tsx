import { cookies } from 'next/headers'

import './globals.css'
import { LocaleHtml } from '@/components/locale-html'
import { parseTheme, THEME_COOKIE } from '@/lib/theme'

export const metadata = {
  title: 'E-Hentai Toplist Archive',
  description: 'browse past gallery toplists of e-hentai',
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // 服务端只传递手动偏好，跟随系统时由 CSS 在首次绘制前决定配色。
  const initialTheme = parseTheme((await cookies()).get(THEME_COOKIE)?.value)

  return (
    <LocaleHtml initialTheme={initialTheme}>
      <body>{children}</body>
    </LocaleHtml>
  )
}
