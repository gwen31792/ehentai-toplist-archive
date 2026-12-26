import { notFound } from 'next/navigation'

import { NextIntlClientProvider, hasLocale } from 'next-intl'
import { setRequestLocale } from 'next-intl/server'

import { routing } from '@/i18n/routing'

type Props = {
  children: React.ReactNode
  // Next.js 16 Dynamic APIs 中 params 需显式 await 后才能访问属性。
  params: Promise<{ locale: string }>
}

export async function generateStaticParams() {
  return routing.locales.map(locale => ({ locale }))
}

export default async function LocaleLayout({ children, params }: Props) {
  const { locale } = await params
  if (!hasLocale(routing.locales, locale)) {
    notFound()
  }

  setRequestLocale(locale)

  return <NextIntlClientProvider>{children}</NextIntlClientProvider>
}
