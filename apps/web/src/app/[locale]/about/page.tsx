import { getTranslations } from 'next-intl/server'

import { GitHubLink } from '@/components/github-link'
import { LanguageSelector } from '@/components/language-selector'
import { ThemeToggle } from '@/components/theme-toggle'
import { Link } from '@/lib/navigation'
import { LLMS_PATH, OPENAPI_PATH, TOPLIST_API_PATH, TOPLIST_OPTIONS_PATH } from '@/lib/site'
import { toplistDataHref } from '@/lib/toplist-links'

const exampleHref = `${toplistDataHref('2026-12-01', 'day')}&tag=l%3Achinese&limit=10`

export default async function About() {
  const [t, tSections] = await Promise.all([getTranslations('pages.about'), getTranslations('pages.about.sections')])

  return (
    <div className="flex min-h-screen flex-col items-center bg-zinc-100 transition-colors dark:bg-zinc-900">
      <div className="absolute top-4 right-4 flex items-center space-x-2 max-sm:top-1 max-sm:right-2">
        <LanguageSelector />
        <GitHubLink />
        <ThemeToggle />
      </div>
      <div className="max-w-2xl px-4 py-8 text-center max-sm:pt-13 max-sm:pb-5 sm:max-md:pt-16">
        <h1 className="mb-4 text-4xl font-bold text-zinc-800 max-sm:mb-1.5 max-sm:text-2xl dark:text-zinc-200">
          {t('title')}
        </h1>
        <Link href="/" className="link-hover-underline text-blue-600 dark:text-blue-400">
          {t('backLink')}
        </Link>
      </div>
      <div className="w-full max-w-2xl px-4 text-left text-zinc-800 dark:text-zinc-200">
        <div>
          <h2 className="mb-4 text-2xl font-bold tracking-wide">{tSections('background.title')}</h2>
          <p className="mb-4 leading-relaxed tracking-wide">{tSections('background.paragraph1')}</p>
          <p className="mb-4 leading-relaxed tracking-wide">{tSections('background.paragraph2')}</p>
          <p className="mb-4 leading-relaxed tracking-wide">{tSections('background.paragraph3')}</p>

          <h2 className="mb-4 text-2xl font-bold tracking-wide">{tSections('description.title')}</h2>
          <p className="mb-4 leading-relaxed tracking-wide">{tSections('description.paragraph1')}</p>
          <p className="mb-4 leading-relaxed tracking-wide">{tSections('description.paragraph2')}</p>
          <p className="mb-4 leading-relaxed tracking-wide">
            {tSections.rich('description.paragraph3', {
              link: chunks => (
                <Link
                  href="https://github.com/gwen31792/ehentai-toplist-archive"
                  className="link-hover-underline text-blue-600 dark:text-blue-400"
                >
                  {chunks}
                </Link>
              ),
            })}
          </p>

          <h2 className="mb-4 text-2xl font-bold tracking-wide">{tSections('api.title')}</h2>
          <p className="mb-4 leading-relaxed tracking-wide">
            {tSections('api.paragraph1', { toplist: TOPLIST_API_PATH, options: TOPLIST_OPTIONS_PATH })}
          </p>
          <p className="mb-4 leading-relaxed tracking-wide">
            {tSections.rich('api.paragraph2', {
              spec: chunks => (
                <a href={OPENAPI_PATH} className="link-hover-underline text-blue-600 dark:text-blue-400">
                  {chunks}
                </a>
              ),
              guide: chunks => (
                <a href={LLMS_PATH} className="link-hover-underline text-blue-600 dark:text-blue-400">
                  {chunks}
                </a>
              ),
              example: chunks => (
                <a href={exampleHref} className="link-hover-underline text-blue-600 dark:text-blue-400">
                  {chunks}
                </a>
              ),
            })}
          </p>

          <h2 className="mb-4 text-2xl font-bold tracking-wide">{tSections('feedback.title')}</h2>
          <p className="mb-4 leading-relaxed tracking-wide">
            {tSections.rich('feedback.paragraph1', {
              link: chunks => (
                <Link
                  href="https://github.com/gwen31792/ehentai-toplist-archive/issues"
                  className="link-hover-underline text-blue-600 dark:text-blue-400"
                >
                  {chunks}
                </Link>
              ),
            })}
          </p>
        </div>
      </div>
    </div>
  )
}
