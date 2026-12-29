import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { resolveRobots, resolveSitemap } from 'next/dist/build/webpack/loaders/metadata/resolve-route-data.js'
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server.js'
import { NextRequest } from 'next/server.js'

import { TOPLIST_PERIOD_TYPES } from '@ehentai-toplist-archive/db'

import nextConfig from '../next.config.ts'
import { GET as catalogGet, HEAD as catalogHead } from '../src/app/.well-known/api-catalog/route.ts'
import { GET as getOptions } from '../src/app/api/v1/toplist/options/route.ts'
import { GET as getToplist } from '../src/app/api/v1/toplist/route.ts'
import robots from '../src/app/robots.ts'
import sitemap, { dynamic } from '../src/app/sitemap.ts'
import { locales } from '../src/i18n/routing.ts'
import { toplistDataHref, toplistSearch } from '../src/lib/toplist-links.ts'
import { preserveMarkdownSearch } from '../src/lib/toplist-negotiation.ts'
import proxy, { config } from '../src/proxy.ts'

import { setupToplistDb } from './toplist-fixture.mjs'

const origin = 'https://ehentai-toplist-archive.com'
const apiPaths = ['/api/v1/toplist', '/api/v1/toplist/options']
const signal = 'search=yes, ai-input=yes, ai-train=yes'
const catalog = '</.well-known/api-catalog>; rel="api-catalog"'
const discovery = [
  '</llms.txt>; rel="describedby"; type="text/plain"',
  catalog,
  '</openapi.json>; rel="service-desc"; type="application/json"',
]

test('robots 只声明一组开放规则，页面和 API 统一发送三个 yes', async () => {
  const body = resolveRobots(robots())
  assert.equal(body.trim(), `User-Agent: *\nAllow: /\nContent-Signal: ${signal}\n\nSitemap: ${origin}/sitemap.xml`)
  const headers = await nextConfig.headers()
  for (const path of apiPaths) {
    const api = headers.find(rule => rule.source === path)
    assert.ok(api.headers.some(header => header.key === 'Link' && header.value === discovery.join(', ')))
  }
  assert.ok(!headers.some(rule => rule.source === '/api/data'))
  const site = headers.find(rule => rule.source === '/:path*')
  assert.deepEqual(
    site.headers.filter(header => header.key === 'Content-Signal'),
    [{ key: 'Content-Signal', value: signal }],
  )
})

test('API 目录列出主查询和选项，GET 和无正文的 HEAD 都提供目录链接', async () => {
  const get = await catalogGet()
  const head = await catalogHead()
  for (const response of [get, head]) {
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Link'), catalog)
    assert.equal(
      response.headers.get('Content-Type'),
      'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
    )
  }
  assert.equal(head.body, null)
  assert.deepEqual(await get.json(), {
    linkset: apiPaths.map(path => ({
      'anchor': origin + path,
      'service-desc': [{ href: origin + '/openapi.json', type: 'application/json' }],
      'service-doc': [{ href: origin + '/llms.txt', type: 'text/plain' }],
    })),
  })
})

test('双语 README 的候选值可直接查询同榜，前十条匹配保留原榜名次', async t => {
  const { db } = setupToplistDb(t)
  // 倒序写入，只有偶数名命中。第十一条匹配应留在下一页。
  const item = db.prepare("INSERT INTO toplist_items_2026 VALUES (?, ?, '2026-12-01', 'day', NULL)")
  const gallery = db.prepare('INSERT INTO galleries (gallery_id, tags) VALUES (?, ?)')
  for (let rank = 22; rank > 0; rank--) {
    const id = 23 - rank
    item.run(id, rank)
    gallery.run(id, rank % 2 === 0 ? 'l:chinese' : 'l:japanese')
  }

  for (const file of ['README.md', 'docs/README-zh.md']) {
    const readme = readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8')
    const section = readme.split(/^## /m)[1]
    assert.match(section, /^API (quick start|快速入门)$/m)
    const links = [...section.matchAll(/\]\((https:\/\/[^)]+)\)|<(https:\/\/[^>]+)>/g)].map(m => m[1] ?? m[2])
    assert.deepEqual(links, [
      origin + '/openapi.json',
      origin + '/llms.txt',
      origin + '/api/v1/toplist?list_date=2026-12-01&period_type=day&tag=l%3Achinese&limit=10',
      origin + '/api/v1/toplist/options?list_date=2026-12-01&period_type=day&tag_search=l%3Achinese',
    ])
    const [, , query, options] = links
    const candidates = await getOptions(new Request(options))
    assert.equal(candidates.status, 200)
    const { tags, locale } = await candidates.json()
    assert.equal(locale, 'en')
    assert.deepEqual(
      tags.map(tag => tag.value),
      [new URL(query).searchParams.get('tag')],
    )

    const results = await getToplist(new Request(query))
    assert.equal(results.status, 200)
    const body = await results.json()
    assert.equal(body.matched_count, 11)
    assert.deepEqual(
      body.items.map(row => row.rank),
      [2, 4, 6, 8, 10, 12, 14, 16, 18, 20],
    )
  }
})

test('llms.txt 独立说明政策和查询方法，区分最新日榜和固定历史示例', () => {
  const body = readFileSync(new URL('../public/llms.txt', import.meta.url), 'utf8')
  const [intro, latest, example, reference, rules, policy, index] = body.split(/^## /m)
  const links = section => [...section.matchAll(/^- \[.+?\]\(([^)]+)\)/gm)].map(match => match[1])
  const date = '2026-12-24'
  assert.match(intro, /^# E-Hentai Toplist Archive\n\n> /)
  assert.match(rules, /GET `\/api\/v1\/toplist` requires both `list_date` and `period_type`/)
  assert.ok(rules.includes('GET `/api/v1/toplist/options`'))
  for (const field of ['tags[].value', 'view=full', 'page_count', 'tag_search', '%252C', 'p:Wake Up, Girls!']) {
    assert.ok(rules.includes(field), field)
  }
  assert.doesNotMatch(body, /after_rank|gallery_id=/)
  assert.match(policy, /model training and fine-tuning/)
  assert.match(rules, /Accept: text\/markdown/)
  assert.match(rules, /ignored parameters/)
  assert.match(rules, /Markdown lists 20 archived entries/)
  assert.doesNotMatch(body, /about#query/)
  assert.doesNotMatch(body, /\/api\/data|\/api\/toplist/)
  assert.deepEqual(links(reference), [origin + '/openapi.json', origin + '/.well-known/api-catalog'])
  assert.ok(!(intro + latest).includes(date))
  assert.match(latest, /^Latest daily toplist/)
  assert.deepEqual(links(latest), [
    origin + '/index.md',
    ...locales.map(locale => `${origin}/${locale}/index.md`),
    origin + '/api/v1/toplist/options',
    ...locales.map(locale => `${origin}/${locale}`),
  ])
  assert.match(example, /^Historical toplist example/)
  assert.deepEqual(links(example), [
    origin + toplistDataHref(date, 'day') + '&rank_from=21&rank_to=30',
    origin + toplistDataHref(date, 'day'),
    origin + '/api/v1/toplist/options?list_date=2026-12-24&period_type=day&locale=zh&tag_search=%2C',
    origin
      + toplistDataHref(date, 'day')
      + '&locale=zh&gallery_type=Manga,Doujinshi&tag=p%3AWake%20Up%2C%20Girls%21,l%3A%E4%B8%AD%E6%96%87&tag_mode=or&view=full&limit=1',
    ...locales.map(locale => `${origin}/${locale}${toplistSearch(date, 'day')}`),
    ...locales.map(locale => `${origin}/${locale}/index.md${toplistSearch(date, 'day')}`),
  ])
  assert.deepEqual(links(index), [origin + '/sitemap.xml'])
})

test('动态站点地图通过各年联合索引一次查出非空榜单，跳过无效记录和未开放日期', async t => {
  assert.equal(dynamic, 'force-dynamic')
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-01T23:59:59Z') })
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const template = readFileSync(new URL('../../../packages/db/sql/create-toplist-table.sql', import.meta.url), 'utf8')
  const years = [2023, 2024, 2025, 2026]
  for (const year of years) db.exec(template.replaceAll('{YEAR}', String(year)))
  db.exec(`
    INSERT INTO toplist_items_2023 VALUES (1,1,'2023-11-14','day',0), (2,7,'2023-11-15','month',NULL);
    INSERT INTO toplist_items_2024 VALUES (1,1,'2024-02-30','year',0), (2,4,'2024-02-29','day',12);
    INSERT INTO toplist_items_2025 VALUES (1,1,'2025-01-01','week',0), (2,1,'2024-12-31','year',0);
    INSERT INTO toplist_items_2026 VALUES (1,1,'2026-12-31','all',0);
  `)
  for (const period of TOPLIST_PERIOD_TYPES) {
    db.prepare("INSERT INTO toplist_items_2024 VALUES (3,1,'2024-02-29',?,10)").run(period)
  }

  // 用实际生成的 SQL 检查查询计划。新年分区在 1 月 2 日 UTC 零点前不应被访问。
  const plans = []
  const prepare = sql => ({
    bind: (...params) => ({
      raw: async () => {
        plans.push(
          db
            .prepare('EXPLAIN QUERY PLAN ' + sql)
            .all(...params)
            .map(row => row.detail)
            .join('\n'),
        )
        return db
          .prepare(sql)
          .all(...params)
          .map(Object.values)
      },
    }),
  })
  const context = Symbol.for('__cloudflare-context__')
  const previous = globalThis[context]
  globalThis[context] = { env: { DB: { prepare } } }
  t.after(() => {
    if (previous === undefined) delete globalThis[context]
    else globalThis[context] = previous
  })

  // 检查 Next 实际输出，确保查询串只转义一次、每个规范地址只出现一次。
  const urls = async () => [...resolveSitemap(await sitemap()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1])
  const paths = [
    '/about',
    '?date=2023-11-15&amp;period_type=month',
    ...TOPLIST_PERIOD_TYPES.map(period => `?date=2024-02-29&amp;period_type=${period}`),
    '?date=2026-12-31&amp;period_type=all',
  ]
  const expected = () => locales.flatMap(locale => paths.map(path => `${origin}/${locale}${path}`))
  assert.deepEqual(await urls(), expected())
  assert.equal(plans.length, 1)
  for (const year of years) assert.ok(plans[0].includes(`USING COVERING INDEX list_date_period_rank_idx_${year}`))

  db.exec(template.replaceAll('{YEAR}', '2027'))
  db.exec("INSERT INTO toplist_items_2027 VALUES (1,2,'2027-01-01','day',12), (1,1,'2027-01-02','day',10)")
  t.mock.timers.tick(1000)
  paths.push('?date=2027-01-01&amp;period_type=day')
  assert.deepEqual(await urls(), expected())
  assert.equal(plans.length, 2)
})

test('语言代理匹配根路径、Markdown 根入口和页面，跳过带语言的直链、API 和静态文件', () => {
  const matches = url => unstable_doesMiddlewareMatch({ config, nextConfig, url })
  for (const path of ['/', '/index.md', '/?date=2024-02-29&period_type=year&page=2', '/about', '/en', '/zh/about']) {
    assert.equal(matches(path), true, path)
  }
  for (const path of [
    '/api/v1/toplist?list_date=2024-02-29&period_type=year',
    '/api/v1/toplist/options?locale=zh',
    '/zh/index.md',
    '/en/index.md?date=2024-02-29&period_type=month',
    '/.well-known/api-catalog',
    '/openapi.json',
    '/llms.txt',
    '/robots.txt',
    '/sitemap.xml',
  ]) {
    assert.equal(matches(path), false, path)
  }
})

test('根路径按 Cookie、浏览器语言权重和默认语言依次选择，307 保留查询串和说明链接', () => {
  const query = '?date=2024-02-29&period_type=year&page=2'
  const weighted = { 'Accept-Language': 'zh;q=0.2,en;q=0.9' }
  for (const [search, headers, locale] of [
    ['', {}, 'en'],
    [query, weighted, 'en'],
    [query, { ...weighted, Cookie: 'NEXT_LOCALE=zh' }, 'zh'],
    [query, { 'Accept-Language': 'zh-CN', 'Cookie': 'NEXT_LOCALE=invalid' }, 'zh'],
  ]) {
    for (const path of ['', '/index.md']) {
      const response = proxy(new NextRequest(origin + (path || '/') + search, { headers }))
      assert.equal(response.status, 307)
      assert.equal(response.headers.get('Location'), `${origin}/${locale}${path}${search}`)
      assert.equal(response.headers.get('Link'), discovery.join(', '))
      if (path) {
        assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
        assert.equal(response.headers.get('Vary'), 'Accept-Language, Cookie')
      }
    }
  }
})

test('Markdown 根入口保留原始标签分隔符、转义和语言代理响应头', () => {
  const query = '?tag=p%3AWake%20Up%2C%20Girls%21,l%3Achinese&tag_mode=or'
  const url = new URL('/index.md' + query, origin)
  const normalized = new URLSearchParams(query).toString()
  const response = proxy(new NextRequest(origin + '/index.md?' + normalized))
  const redirect = preserveMarkdownSearch(url, response)
  assert.equal(redirect.status, 307)
  assert.equal(redirect.headers.get('Location'), '/en/index.md' + query)
  assert.equal(redirect.headers.get('Link'), discovery.join(', '))
  assert.equal(redirect.headers.get('Cache-Control'), 'private, no-store')
  const external = Response.redirect('https://example.org/', 307)
  assert.equal(preserveMarkdownSearch(url, external), external)
})

test('显式语言优先于 Cookie，更新语言偏好并将有效期设为一年', () => {
  const url = origin + '/en?date=2024-02-29&period_type=year&page=2'
  const headers = { 'Cookie': 'NEXT_LOCALE=zh', 'Accept-Language': 'zh' }
  const response = proxy(new NextRequest(url, { headers }))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Location'), null)
  const cookie = response.cookies.get('NEXT_LOCALE')
  assert.equal(cookie.value, 'en')
  assert.equal(cookie.maxAge, 365 * 24 * 60 * 60)
  assert.equal(cookie.path, '/')
  assert.deepEqual(response.headers.get('Link').split(', '), pageLinks('/en?date=2024-02-29&period_type=year'))
})

// 模拟只知道根域名、没有 Cookie 或浏览器脚本的客户端。
function pageLinks(path) {
  const response = proxy(new NextRequest(origin + path))
  return response.headers.get('Link').split(', ')
}

test('关于页通过 HTTP 响应头提供说明，不附带榜单接口', () => {
  for (const locale of locales) {
    assert.deepEqual(pageLinks(`/${locale}/about`), [
      ...discovery,
      `<${origin}/${locale}/about>; rel="canonical"`,
      ...locales.map(lang => `<${origin}/${lang}/about>; rel="alternate"; hreflang="${lang}"`),
    ])
  }
})

test('榜单响应头指向实际归档的中英文页面、JSON 和 Markdown，排除分页、筛选等个人参数', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T23:59:59Z') })
  const check = (locale, query, date, period) => {
    const suffix = `?date=${date}&period_type=${period}`
    assert.deepEqual(pageLinks(`/${locale}${query}`), [
      ...discovery,
      `</api/v1/toplist?list_date=${date}&period_type=${period}>; rel="alternate"; type="application/json"`,
      `</${locale}/index.md${suffix}>; rel="alternate"; type="text/markdown"`,
      `</api/v1/toplist/options?list_date=${date}&period_type=${period}&locale=${locale}>; rel="related"; type="application/json"`,
      `<${origin}/${locale}${suffix}>; rel="canonical"`,
      ...locales.map(lang => `<${origin}/${lang}${suffix}>; rel="alternate"; hreflang="${lang}"`),
    ])
  }
  for (const locale of locales) {
    for (const period of TOPLIST_PERIOD_TYPES) {
      check(locale, `?date=2024-02-29&period_type=${period}&page=2&tag=test`, '2024-02-29', period)
    }
    check(locale, '?date=2024-02-30&period_type=month', '2026-12-24', 'month')
    check(locale, '?date=2023-11-15&period_type=week', '2023-11-15', 'day')
    check(locale, '', '2026-12-24', 'day')
  }
  t.mock.timers.tick(1000)
  check('zh', '', '2026-12-25', 'day')
})
