import assert from 'node:assert/strict'
import { test } from 'node:test'

import { TOPLIST_PERIOD_TYPES } from '@ehentai-toplist-archive/db'

import { GET as getOptions } from '../src/app/api/v1/toplist/options/route.ts'
import { GET as getToplist } from '../src/app/api/v1/toplist/route.ts'
import { TOPLIST_API_PATH, TOPLIST_OPTIONS_PATH } from '../src/lib/site.ts'
import { resolveToplistParams } from '../src/lib/toplist-data.ts'
import { paginate, parseToplistOptionsQuery, parseToplistQuery } from '../src/lib/toplist-query.ts'

// 北京时间 07:59:59，距离开放 12 月 20 日的归档还有一秒。
const now = Date.parse('2026-12-20T23:59:59Z')

// 用本地空结果模拟 OpenNext 的 D1 绑定，检查参数错误是否在准备 SQL 之前被拦截。
function setup(t, time = now) {
  t.mock.timers.enable({ apis: ['Date'], now: time })
  const prepare = t.mock.fn(() => ({ bind: () => ({ raw: async () => [] }) }))
  const context = Symbol.for('__cloudflare-context__')
  const previous = globalThis[context]
  globalThis[context] = { env: { DB: { prepare } } }
  t.after(() => {
    if (previous === undefined) delete globalThis[context]
    else globalThis[context] = previous
  })
  return prepare.mock
}

function getData(params) {
  return getToplist(new Request(`https://example.org/api/v1/toplist?${new URLSearchParams(params)}`))
}

test('首页默认显示 UTC 昨天的日榜，直接访问四榜时只回退无效日期', t => {
  t.mock.timers.enable({ apis: ['Date'], now })
  assert.deepEqual(resolveToplistParams({ dateParam: null, periodTypeParam: null }), {
    selectedDateString: '2026-12-19',
    selectedType: 'day',
  })
  for (const periodTypeParam of TOPLIST_PERIOD_TYPES) {
    for (const dateParam of [null, '2024-02-30', '2023-11-14', '2026-12-20', '2026-12-21']) {
      assert.deepEqual(resolveToplistParams({ dateParam, periodTypeParam }), {
        selectedDateString: '2026-12-19',
        selectedType: periodTypeParam,
      })
    }
    for (const dateParam of ['2023-11-15', '2024-02-29', '2026-12-19']) {
      assert.deepEqual(resolveToplistParams({ dateParam, periodTypeParam }), {
        selectedDateString: dateParam,
        selectedType: periodTypeParam,
      })
    }
  }
})

test('页面仅缺少周期或周期无效时，保留有效日期', t => {
  t.mock.timers.enable({ apis: ['Date'], now })
  for (const periodTypeParam of [null, 'week']) {
    assert.deepEqual(resolveToplistParams({ dateParam: '2024-02-29', periodTypeParam }), {
      selectedDateString: '2024-02-29',
      selectedType: 'day',
    })
  }
})

test('API 拒绝格式错误、不存在和超出归档范围的日期，不查询 D1', async t => {
  const queries = setup(t)
  for (const list_date of [
    '2024',
    '2024-2-01',
    '2024-02-29T00:00:00Z',
    '2024-02-30',
    '2025-02-29',
    '2023-11-14',
    '2026-12-20',
    '2026-12-21',
  ]) {
    for (const period_type of TOPLIST_PERIOD_TYPES) {
      const response = await getData({ list_date, period_type })
      assert.equal(response.status, 400, list_date)
      assert.deepEqual(await response.json(), { error: 'Invalid list_date value.' })
    }
  }
  assert.equal(queries.callCount(), 0)
})

test('API 接受归档首日、闰日和 UTC 昨天，空榜返回 200 且保留原榜单信息', async t => {
  const queries = setup(t)
  for (const list_date of ['2023-11-15', '2024-02-29', '2026-12-19']) {
    const response = await getData({ list_date, period_type: 'month' })
    assert.equal(response.status, 200, list_date)
    assert.deepEqual(await response.json(), {
      list_date,
      period_type: 'month',
      rank_from: null,
      rank_to: null,
      archived_count: 0,
      range_count: 0,
      matched_count: 0,
      page: 1,
      page_size: 20,
      page_count: 0,
      sources: {
        zh: `https://ehentai-toplist-archive.com/zh?date=${list_date}&period_type=month`,
        en: `https://ehentai-toplist-archive.com/en?date=${list_date}&period_type=month`,
      },
      items: [],
      next: null,
    })
  }
  assert.equal(queries.callCount(), 3)
})

test('同一 Worker 到 UTC 零点同步更新首页默认日期和 API 上限', async t => {
  const queries = setup(t)
  const params = { list_date: '2026-12-20', period_type: 'day' }
  const home = () => resolveToplistParams({ dateParam: null, periodTypeParam: null })
  assert.equal(home().selectedDateString, '2026-12-19')
  assert.equal((await getData(params)).status, 400)
  assert.equal(queries.callCount(), 0)
  t.mock.timers.tick(1000)
  assert.equal(home().selectedDateString, '2026-12-20')
  assert.equal((await getData(params)).status, 200)
  assert.equal((await getData({ list_date: '2026-12-21', period_type: 'day' })).status, 400)
  assert.equal(queries.callCount(), 1)
})

test('UTC 元旦开放上一年的最后一天，查询仍落在上一年的分区', async t => {
  const queries = setup(t, Date.parse('2026-12-31T23:59:59Z'))
  const params = { list_date: '2026-12-31', period_type: 'all' }
  assert.equal((await getData(params)).status, 400)
  t.mock.timers.tick(1000)
  assert.deepEqual(resolveToplistParams({ dateParam: '2027-01-01', periodTypeParam: 'all' }), {
    selectedDateString: '2026-12-31',
    selectedType: 'all',
  })
  assert.equal((await getData(params)).status, 200)
  assert.equal((await getData({ list_date: '2027-01-01', period_type: 'all' })).status, 400)
  assert.equal(queries.callCount(), 1)
  assert.match(queries.calls[0].arguments[0], /toplist_items_2026/)
})

test('API 缺参或周期无效时返回 400，不查询 D1', async t => {
  const queries = setup(t)
  for (const params of [
    { period_type: 'day' },
    { list_date: '2024-02-29' },
    { list_date: '2024-02-29', period_type: 'week' },
  ]) {
    assert.equal((await getData(params)).status, 400)
  }
  assert.equal(queries.callCount(), 0)
})

test('原始查询串只拆裸逗号，表单解码一次，续页从完整值重新编码', t => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const search =
    '?list_date=2024-02-29&period_type=day&gallery_type=Art%2CCG,Image+Set'
    + '&%74ag=p%3AWake+Up%2C%20Girls%21,l%3A%E4%B8%AD%E6%96%87,a%3A%2B%26=%252C&limit=1'
  const query = parseToplistQuery(search)
  assert.deepEqual([...query.galleryTypes], ['Art,CG', 'Image Set'])
  assert.deepEqual([...query.tags], ['p:Wake Up, Girls!', 'l:中文', 'a:+&=%2C'])
  const { next } = paginate([1, 2], query, TOPLIST_API_PATH)
  assert.equal(
    next,
    'https://ehentai-toplist-archive.com/api/v1/toplist?list_date=2024-02-29&period_type=day&gallery_type=Art%2CCG,Image%20Set'
      + '&tag=p%3AWake%20Up%2C%20Girls%21,l%3A%E4%B8%AD%E6%96%87,a%3A%2B%26%3D%252C&limit=1&page=2',
  )
  const second = parseToplistQuery(new URL(next).search)
  assert.deepEqual(second.tags, query.tags)
  assert.deepEqual(second.galleryTypes, query.galleryTypes)
  assert.equal(parseToplistOptionsQuery('?tag_search=a,b%2Cc+d%2Be=z').tagSearch, 'a,b,c d+e=z')
})

test('候选续页固定实际归档日和周期，跨 UTC 零点时归档上限继续更新', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T23:59:59Z') })
  const query = parseToplistOptionsQuery('?limit=1&locale=zh&tag_search=l%3A')
  const { next } = paginate(['l:中文', 'l:日语'], query, TOPLIST_OPTIONS_PATH)
  t.mock.timers.tick(1000)
  const second = parseToplistOptionsQuery(new URL(next).search)
  assert.equal(second.listDate, '2026-12-30')
  assert.equal(second.periodType, 'day')
  assert.equal(second.latest, '2026-12-31')
  assert.equal(second.locale, 'zh')
  assert.equal(second.tagSearch, 'l:')
  assert.equal(second.page, 2)
  assert.equal(parseToplistOptionsQuery('').listDate, '2026-12-31')
})

test('两个接口按相同规则校验首日、闰日、四周期和十进制正安全整数，选项参数独立默认', async t => {
  const queries = setup(t)
  for (const date of ['2023-11-15', '2024-02-29', '2026-12-19']) {
    for (const period of TOPLIST_PERIOD_TYPES) {
      const query = '?list_date=' + date + '&period_type=' + period + '&page=9007199254740991&limit=9007199254740991'
      for (const [get, path] of [
        [getToplist, TOPLIST_API_PATH],
        [getOptions, TOPLIST_OPTIONS_PATH],
      ]) {
        const response = await get(new Request('https://example.org' + path + query))
        assert.equal(response.status, 200)
        const data = await response.json()
        assert.equal(data.list_date, date)
        assert.equal(data.period_type, period)
        assert.equal(data.page, Number.MAX_SAFE_INTEGER)
        assert.equal(data.page_size, Number.MAX_SAFE_INTEGER)
        assert.equal(data.next, null)
      }
    }
  }
  assert.equal(queries.callCount(), 24)
  for (const [query, date, period] of [
    ['', '2026-12-19', 'day'],
    ['?period_type=year', '2026-12-19', 'year'],
    ['?list_date=2024-02-29', '2024-02-29', 'day'],
  ]) {
    const result = await (await getOptions(new Request('https://example.org' + TOPLIST_OPTIONS_PATH + query))).json()
    assert.deepEqual([result.list_date, result.period_type], [date, period])
    assert.deepEqual(result.archive, {
      first_date: '2023-11-15',
      latest_date: '2026-12-19',
      period_types: TOPLIST_PERIOD_TYPES,
    })
  }
})

test('两条路径在打开缓存前拒绝未知参数、非法编码、重复名称、空项及非法数字', async t => {
  const queries = setup(t)
  const open = t.mock.fn()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'caches', previous)
    else delete globalThis.caches
  })
  for (const [get, path] of [
    [getToplist, TOPLIST_API_PATH],
    [getOptions, TOPLIST_OPTIONS_PATH],
  ]) {
    const board = '?list_date=2024-02-29&period_type=day'
    const extra =
      get === getToplist
        ? [
            'tag_search=abc',
            'tag=+',
            'tag=A&tag=B',
            'gallery_type=',
            'gallery_id=101',
            'gallery_id=101&gallery_id=103&limit=1&after_rank=21',
            'after_rank=21',
            'view=short',
            'view=full&view=compact',
            'tag_mode=xor',
            'tag=a%3Ax,,b%3Ay',
            'tag=a,%20,b',
            'tag=,a',
            'tag=a,',
            'tag=%ZZ',
            'tag=x&%74ag=y',
            'gallery_type=Manga&gallery_type=Doujinshi',
            'gallery_type=Manga,++',
            'gallery_type=%C0%80',
            'rank_from=1&rank_to=2.0',
            'rank_from=2&rank_to=1',
            'rank_from=2',
            'rank_to=3',
            'rank_from=0&rank_to=2',
            'rank_from=1&rank_to=9007199254740992',
          ]
        : [
            'tag_search=+',
            'tag_search',
            'tag_search=%',
            'tag_search=x&tag_search=y',
            'tag=l%3Atest',
            'view=full',
            'gallery_type=Manga',
            'rank_from=1&rank_to=2',
            'tag_mode=or',
          ]
    const invalidNumbers = ['0', '-1', '1e2', '0x2', '2.0', '+2', '%2B2', '9007199254740992', '1%0A', '']
    const invalid = [
      '?list_date=2024-02-30&period_type=day',
      '?list_date=2023-11-14&period_type=day',
      '?list_date=2026-12-20&period_type=day',
      '?list_date=2024-02-29&period_type=week',
      '?list_date=&period_type=day',
      '?list_date=2024-02-29&period_type=',
      ...[
        ...extra,
        'unknown=x',
        'locale=ja',
        'locale=en&%6Cocale=zh',
        'locale=%FE',
        '%ZZ=x',
        'list_date=2024-02-29',
        'period_type=day',
        'page=1&page=1',
        'limit=1&limit=1',
        ...invalidNumbers.flatMap(n => ['page=' + n, 'limit=' + n]),
      ].map(suffix => board + '&' + suffix),
    ]
    for (const query of invalid) {
      const response = await get(new Request('https://example.org' + path + query))
      assert.equal(response.status, 400, path + query)
      assert.equal(typeof (await response.json()).error, 'string')
    }
  }
  assert.equal(open.mock.callCount(), 0)
  assert.equal(queries.callCount(), 0)
})

test('优先使用 Worker 本次请求保存的查询串，拒绝被 OpenNext 重新转义的非法值', async t => {
  const queries = setup(t)
  const context = globalThis[Symbol.for('__cloudflare-context__')]
  const board = '?list_date=2024-02-29&period_type=day&'
  for (const [get, path, key] of [
    [getToplist, TOPLIST_API_PATH, 'tag'],
    [getOptions, TOPLIST_OPTIONS_PATH, 'tag_search'],
  ]) {
    context.cf = { toplistSearch: board + key + '=%ZZ' }
    const request = new Request('https://example.org' + path + board + key + '=%25ZZ')
    assert.equal((await get(request)).status, 400)
  }
  assert.equal(queries.callCount(), 0)
})

test('无 Worker 上下文时仍先校验原始查询，数据库绑定缺失时统一返回 500', async t => {
  t.mock.timers.enable({ apis: ['Date'], now })
  t.mock.method(console, 'error', () => undefined)
  for (const [get, path] of [
    [getToplist, TOPLIST_API_PATH],
    [getOptions, TOPLIST_OPTIONS_PATH],
  ]) {
    const url = 'https://example.org' + path + '?list_date=2024-02-29&period_type=day'
    assert.equal((await get(new Request(url + '&locale=%ZZ'))).status, 400)
    const missing = await get(new Request(url))
    assert.equal(missing.status, 500)
    assert.deepEqual(await missing.json(), { error: 'Unable to query the toplist.' })
  }
})
