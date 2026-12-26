import assert from 'node:assert/strict'
import { test } from 'node:test'

import { TOPLIST_PERIOD_TYPES } from '@ehentai-toplist-archive/db'

import { GET } from '../src/app/api/v1/toplist/route.ts'
import { resolveToplistParams } from '../src/lib/toplist-data.ts'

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
  return GET(new Request(`https://example.org/api/v1/toplist?${new URLSearchParams(params)}`))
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

test('非法区间、筛选、重复参数和未知参数在读缓存或查询 D1 前被拒绝', async t => {
  const queries = setup(t)
  const open = t.mock.fn()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'caches', previous)
    else delete globalThis.caches
  })
  const base = 'https://example.org/api/v1/toplist?list_date=2024-02-29&period_type=day&'
  for (const extra of [
    'rank_from=2',
    'rank_to=3',
    'rank_from=3&rank_to=2',
    'rank_from=1&rank_to=2.0',
    'rank_from=0&rank_to=2',
    'rank_from=1&rank_to=9007199254740992',
    'gallery_id=0',
    'gallery_id=2&gallery_id=-1',
    'gallery_id=1,2',
    'gallery_id=',
    'limit=0',
    'limit=1e2',
    'limit=+2',
    'limit=10&limit=5',
    'after_rank=-1',
    'after_rank=2x',
    'tag=a%2Cb',
    'tag=A&tag=B',
    'gallery_type=',
    'tag=%20',
    'gallery_type=Art&gallery_type=Art',
    'period_type=day',
    'list_date=2024-02-29',
    'page=1',
    'unknown=x',
  ]) {
    const response = await GET(new Request(base + extra))
    assert.equal(response.status, 400, extra)
    assert.equal(typeof (await response.json()).error, 'string')
  }
  assert.equal(open.mock.callCount(), 0)
  assert.equal(queries.callCount(), 0)
})
