import { Suspense } from 'react'

import { getTranslations } from 'next-intl/server'

import { DataTable } from '@/components/data-table'
import { GitHubLink } from '@/components/github-link'
import { LanguageSelector } from '@/components/language-selector'
import { ThemeToggle } from '@/components/theme-toggle'
import { ToplistQueryControls } from '@/components/toplist-query-controls'
import { Link } from '@/lib/navigation'
import { CATALOG_PATH, LLMS_PATH, OPENAPI_PATH } from '@/lib/site'
import { queryToplistItems, resolveToplistParams } from '@/lib/toplist-data'

// 首页 server page：负责解析 URL、查询首屏数据，并把查询控件和表格拼装起来。

type PageSearchParams = Record<string, string | string[] | undefined>

type HomeProps = {
  searchParams: Promise<PageSearchParams>
}

// Next 的 searchParams 可能是 string / string[] / undefined，这里统一收敛成单值。
function getSearchParamValue(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) {
    return value[0] ?? null
  }

  return value ?? null
}

export default async function Home({ searchParams }: HomeProps) {
  const pageTranslationsPromise = getTranslations('pages.home')
  const resolvedSearchParams = await searchParams

  // server 侧统一校正 URL 参数，避免客户端和服务端对“当前查询条件”的理解不一致。
  const listParams = {
    dateParam: getSearchParamValue(resolvedSearchParams.date),
    periodTypeParam: getSearchParamValue(resolvedSearchParams.period_type),
  }
  const { selectedDateString, selectedType } = resolveToplistParams(listParams)

  // 查询条件一确定就启动 DB 查询，让它和翻译准备并行。
  const [t, initialData] = await Promise.all([
    pageTranslationsPromise,
    queryToplistItems(selectedDateString, selectedType),
  ])

  return (
    <div className="flex min-h-[calc(100vh+50px)] flex-col items-center justify-start bg-zinc-100 transition-colors dark:bg-zinc-900">
      {/* React 在服务端将这些站级链接提升到 head，正文和导航仍由原有组件渲染。 */}
      <link rel="service-desc" type="application/json" href={OPENAPI_PATH} />
      <link rel="api-catalog" href={CATALOG_PATH} />
      <link rel="describedby" type="text/plain" href={LLMS_PATH} />
      <div className="absolute top-4 right-4 flex items-center space-x-2 max-sm:top-1 max-sm:right-2">
        <LanguageSelector />
        <GitHubLink />
        <ThemeToggle />
      </div>
      <div className="max-w-2xl px-4 py-8 text-center max-sm:pt-13 max-sm:pb-4 sm:max-lg:pt-16">
        <h1 className="mb-4 text-4xl font-bold text-zinc-800 max-sm:mb-1.5 max-sm:text-[clamp(1.25rem,6.5vw,1.75rem)] max-sm:leading-tight dark:text-zinc-200">
          {t('title')}
        </h1>
        <p className="text-lg font-medium text-zinc-600 max-sm:mx-auto max-sm:max-w-[21em] max-sm:text-sm dark:text-zinc-400 max-sm:[&:lang(zh)]:max-w-[16em]">
          {t.rich('description', {
            link: chunks => (
              <Link href="/about" className="link-hover-underline text-blue-600 dark:text-blue-400">
                {chunks}
              </Link>
            ),
          })}
        </p>
      </div>
      <div className="flex w-full flex-col items-center space-y-3">
        <ToplistQueryControls selectedDateString={selectedDateString} selectedType={selectedType} />
        <div className="w-full space-y-12">
          <div className="w-full">
            <Suspense>
              <DataTable
                // 仅切换榜单时重建表格，页码变化保留当前筛选。
                key={`${selectedDateString}-${selectedType}`}
                data={initialData}
                listParams={listParams}
              />
            </Suspense>
          </div>
        </div>
      </div>
    </div>
  )
}
