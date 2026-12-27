import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GET as getMarkdown } from '../src/app/[locale]/index.md/route.ts'
import { GET as getOptions } from '../src/app/api/v1/toplist/options/route.ts'
import { GET as getToplist } from '../src/app/api/v1/toplist/route.ts'
import { TOPLIST_API_PATH, TOPLIST_OPTIONS_PATH } from '../src/lib/site.ts'
import { queryArchivedToplists, queryToplistItems } from '../src/lib/toplist-data.ts'
import { pageLinkHeader } from '../src/lib/toplist-links.ts'

function mockGlobal(t, key, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { value, configurable: true })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, key, original)
    else delete globalThis[key]
  })
}

// 用独立的缓存和 D1 计数区分真正的命中与两次查询恰好返回相同数据。
function setup(t, cacheName = 'toplist-items-v3') {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T23:30:00Z') })
  // 缺少详情的 D1 列返回 null，避免 JSON 序列化时字段被当成 undefined 省略。
  const raw = t.mock.fn(async () => [[42, 1, null, 'Gallery', ...Array(12).fill(null)]])
  const entries = new Map()
  const match = t.mock.fn(async key => entries.get(key)?.clone())
  const put = t.mock.fn(async (key, response) => {
    entries.set(key, response)
  })
  const writes = []
  mockGlobal(t, 'caches', {
    open: async name => {
      assert.equal(name, cacheName)
      return { match, put }
    },
  })
  mockGlobal(t, Symbol.for('__cloudflare-context__'), {
    env: { DB: { prepare: () => ({ bind: () => ({ raw }) }) } },
    ctx: { waitUntil: promise => writes.push(promise) },
  })
  return { raw, match, put, writes, entries }
}

test('站点地图在 UTC 零点换键，缓存过期后可发现历史补录', async t => {
  const { raw, put, writes, entries } = setup(t, 'toplist-sitemap-v1')
  const rows = [['2026-06-14', 'day']]
  raw.mock.mockImplementation(async () => rows.slice())
  assert.deepEqual(await queryArchivedToplists(), rows)
  await Promise.all(writes)
  assert.equal(put.mock.calls[0].arguments[1].headers.get('Cache-Control'), 'public, max-age=21600')
  assert.deepEqual(await queryArchivedToplists(), rows)
  assert.equal(raw.mock.callCount(), 1)

  t.mock.timers.tick(30 * 60 * 1000)
  rows.push(['2026-06-15', 'month'])
  assert.deepEqual(await queryArchivedToplists(), rows)
  await Promise.all(writes)
  assert.equal(entries.size, 2)
  rows.unshift(['2024-01-01', 'year'])
  entries.clear()
  assert.deepEqual(await queryArchivedToplists(), rows)
  assert.equal(raw.mock.callCount(), 3)
})

test('站点地图不缓存空清单和 D1 错误', async t => {
  const { raw, put } = setup(t, 'toplist-sitemap-v1')
  raw.mock.mockImplementationOnce(async () => [])
  assert.deepEqual(await queryArchivedToplists(), [])
  raw.mock.mockImplementationOnce(async () => {
    throw new Error('D1 unavailable')
  })
  await assert.rejects(queryArchivedToplists)
  assert.equal(put.mock.callCount(), 0)
})

test('页面与 API 按日期和周期复用历史榜单，6 小时有效期只用于内部数据缓存', async t => {
  const { raw, put, writes } = setup(t)
  const request = new Request('https://example.org/api/v1/toplist?list_date=2026-06-14&period_type=day')
  const first = await getToplist(request)
  const body = await first.json()
  assert.deepEqual(body.items, [{ rank: 1, gallery_id: 42, gallery_name: 'Gallery', points: null, gallery_url: null }])
  assert.equal(first.headers.get('Cache-Control'), null)
  assert.equal(writes.length, 1)
  await Promise.all(writes)
  assert.equal(put.mock.calls[0].arguments[1].headers.get('Cache-Control'), 'public, max-age=21600')

  const rows = await queryToplistItems('2026-06-14', 'day')
  assert.equal(rows[0].gallery_id, 42)
  assert.ok('tags' in rows[0])
  const filtered = await getToplist(new Request(request.url + '&tag=l%3Achinese&limit=1'))
  assert.deepEqual((await filtered.json()).items, [])
  assert.deepEqual(await (await getToplist(request)).json(), body)
  assert.equal(raw.mock.callCount(), 1)
  assert.equal(put.mock.callCount(), 1)

  await queryToplistItems('2026-06-14', 'month')
  await queryToplistItems('2026-06-13', 'day')
  assert.equal(raw.mock.callCount(), 3)
})

test('中英文引用链接不查 D1，页面和同榜 JSON、候选、Markdown 共用一次查询', async t => {
  const { raw, writes } = setup(t)
  const date = '2026-06-14'
  const links = ['en', 'zh'].map(locale =>
    pageLinkHeader(new URL(`https://example.org/${locale}?date=${date}&period_type=year`)),
  )
  assert.equal(raw.mock.callCount(), 0)
  const items = await queryToplistItems(date, 'year')
  await Promise.all(writes)
  for (const link of links) {
    const [, href] = link.match(/<([^>]+)>; rel="alternate"; type="application\/json"/)
    const response = await getToplist(new Request(new URL(href, 'https://example.org')))
    const body = await response.json()
    assert.equal(body.archived_count, items.length)
    const [, related] = link.match(/<([^>]+)>; rel="related"; type="application\/json"/)
    const options = await getOptions(new Request(new URL(related, 'https://example.org')))
    assert.equal((await options.json()).archived_count, items.length)
    const [, markdown, locale] = link.match(/<(\/(en|zh)\/index\.md\?[^>]+)>; rel="alternate"; type="text\/markdown"/)
    const md = await getMarkdown(new Request(new URL(markdown, 'https://example.org')), {
      params: Promise.resolve({ locale }),
    })
    assert.equal(md.status, 200)
    assert.match(await md.text(), /\| 1 \| 42 \| Gallery \|/)
    assert.deepEqual(
      body.items.map(item => item.gallery_id),
      items.map(item => item.gallery_id),
    )
  }
  assert.equal(raw.mock.callCount(), 1)
})

test('UTC 当天 API 拒绝查询，内部查询不读写缓存，跨过午夜后 API 复用昨天的缓存', async t => {
  const { raw, match, put, writes } = setup(t)
  const request = new Request('https://example.org/api/v1/toplist?list_date=2026-06-15&period_type=day')
  assert.equal((await getToplist(request)).status, 400)
  assert.equal(raw.mock.callCount(), 0)

  const query = () => queryToplistItems('2026-06-15', 'day')
  await query()
  await query()
  assert.equal(raw.mock.callCount(), 2)
  assert.equal(match.mock.callCount(), 0)
  assert.equal(put.mock.callCount(), 0)

  t.mock.timers.tick(30 * 60 * 1000)
  await query()
  await Promise.all(writes)
  assert.equal((await getToplist(request)).status, 200)
  assert.equal(raw.mock.callCount(), 3)
  assert.equal(put.mock.callCount(), 1)
})

test('历史空榜和 D1 查询错误不写入缓存，后续仍能读到补录的数据', async t => {
  const { raw, put } = setup(t)
  const query = () => queryToplistItems('2026-06-14', 'day')
  raw.mock.mockImplementationOnce(async () => [])
  assert.deepEqual(await query(), [])
  raw.mock.mockImplementationOnce(async () => {
    throw new Error('D1 unavailable')
  })
  await assert.rejects(query)
  assert.equal(put.mock.callCount(), 0)
  assert.equal((await query())[0].gallery_id, 42)
  assert.equal(put.mock.callCount(), 1)
})

test('API 隐藏查询异常详情且不缓存失败响应', async t => {
  const { raw, put } = setup(t)
  t.mock.method(console, 'error', () => undefined)
  raw.mock.mockImplementationOnce(async () => {
    throw new Error('D1 internal details')
  })
  const request = new Request('https://example.org/api/v1/toplist?list_date=2026-06-14&period_type=day')
  const response = await getToplist(request)
  assert.equal(response.status, 500)
  assert.deepEqual(await response.json(), { error: 'Unable to query the toplist.' })
  assert.equal(put.mock.callCount(), 0)
  assert.equal((await getToplist(request)).status, 200)
  assert.equal(raw.mock.callCount(), 2)
})

test('缓存读取失败、内容损坏或写入失败时仍返回 D1 数据', async t => {
  const { raw, match, put, writes } = setup(t)
  const warn = t.mock.method(console, 'warn', () => undefined)
  match.mock.mockImplementationOnce(async () => {
    throw new Error('Cache unavailable')
  })
  put.mock.mockImplementationOnce(async () => {
    throw new Error('Cache write failed')
  })
  const query = () => queryToplistItems('2026-06-14', 'day')
  assert.equal((await query())[0].gallery_id, 42)
  await Promise.all(writes)
  assert.equal(warn.mock.callCount(), 2)
  match.mock.mockImplementationOnce(async () => new Response('invalid JSON'))
  assert.equal((await query())[0].gallery_id, 42)
  assert.equal(raw.mock.callCount(), 2)
})

test('主查询与选项的筛选、语言、视图和分页均在读取同一份原始整榜后处理', async t => {
  const { raw, match, put, writes, entries } = setup(t)
  raw.mock.mockImplementation(async () =>
    [1, 2].map(rank => [
      100 + rank,
      rank,
      0,
      'Example ' + rank,
      'Manga',
      'l:chinese, p:wake up girls',
      'l:中文, p:Wake Up, Girls!',
      ...Array(9).fill(null),
    ]),
  )
  const base = '?list_date=2026-06-14&period_type=day'
  const request = (path, query) => new Request('https://example.org' + path + base + query)
  const options = await getOptions(request(TOPLIST_OPTIONS_PATH, '&tag_search=Wake+Up%2C&locale=zh&limit=1'))
  assert.equal(options.headers.get('Cache-Control'), null)
  assert.equal((await options.json()).tags[0].value, 'p:Wake Up, Girls!')
  await Promise.all(writes)
  const page = await queryToplistItems('2026-06-14', 'day')
  assert.equal(page[0].tags_zh, 'l:中文, p:Wake Up, Girls!')
  const full = await getToplist(request(TOPLIST_API_PATH, '&tag=l%3Achinese&view=full&page=2&limit=1'))
  const second = (await full.json()).items[0]
  assert.equal(second.gallery_id, 102)
  assert.deepEqual(second.tags_zh, ['l:中文', 'p:Wake Up, Girls!'])
  const all = await getOptions(request(TOPLIST_OPTIONS_PATH, ''))
  assert.deepEqual(
    (await all.json()).tags.map(item => item.value),
    ['l:chinese', 'p:wake up girls'],
  )
  assert.equal((await (await getToplist(request(TOPLIST_API_PATH, '&tag=absent'))).json()).matched_count, 0)
  assert.equal(match.mock.callCount(), 5)
  assert.equal(entries.size, 1)
  assert.equal(put.mock.callCount(), 1)
  assert.equal(put.mock.calls[0].arguments[1].headers.get('Cache-Control'), 'public, max-age=21600')
  assert.equal(raw.mock.callCount(), 1)
})

test('两个操作均不缓存空榜和内部错误，补录后可直接读取', async t => {
  const { raw, put } = setup(t)
  t.mock.method(console, 'error', () => undefined)
  const request = path => new Request('https://example.org' + path + '?list_date=2026-06-14&period_type=day')
  for (const [get, path] of [
    [getToplist, TOPLIST_API_PATH],
    [getOptions, TOPLIST_OPTIONS_PATH],
  ]) {
    raw.mock.mockImplementationOnce(async () => [])
    const empty = await get(request(path))
    assert.equal(empty.status, 200)
    assert.equal((await empty.json()).archived_count, 0)
    raw.mock.mockImplementationOnce(async () => {
      throw new Error('D1 internal details')
    })
    const failure = await get(request(path))
    assert.equal(failure.status, 500)
    assert.deepEqual(await failure.json(), { error: 'Unable to query the toplist.' })
  }
  assert.equal(put.mock.callCount(), 0)
  assert.equal((await (await getOptions(request(TOPLIST_OPTIONS_PATH))).json()).archived_count, 1)
  assert.equal(raw.mock.callCount(), 5)
  assert.equal(put.mock.callCount(), 1)
})
