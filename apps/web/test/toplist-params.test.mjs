import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GET } from '../src/app/api/data/route.ts'
import { resolveToplistParams } from '../src/lib/toplist-data.ts'

// 固定在 UTC 午夜前半小时，此时上海已经是次日。
const now = Date.parse('2026-06-15T23:30:00Z')

// 用本地空结果模拟 OpenNext 的 D1 绑定，检查参数错误是否在准备 SQL 之前被拦截。
function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now })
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
  return GET(new Request(`https://example.org/api/data?${new URLSearchParams(params)}`))
}

test('API 拒绝格式错误、不存在和超出归档范围的日期，不查询 D1', async t => {
  const queries = setup(t)
  for (const list_date of [
    '2024',
    '2024-2-01',
    '2024-02-29T00:00:00Z',
    '2024-02-30',
    '2025-02-29',
    '2023-11-14',
    '2026-06-16',
  ]) {
    const response = await getData({ list_date, period_type: 'day' })
    assert.equal(response.status, 400, list_date)
    assert.deepEqual(await response.json(), { error: 'Invalid list_date value.' })
  }
  assert.equal(queries.callCount(), 0)
})

test('API 接受归档首日、闰日和 UTC 当天，空榜仍返回 200 和空数组', async t => {
  const queries = setup(t)
  for (const list_date of ['2023-11-15', '2024-02-29', '2026-06-15']) {
    const response = await getData({ list_date, period_type: 'month' })
    assert.equal(response.status, 200, list_date)
    assert.deepEqual(await response.json(), [])
  }
  assert.equal(queries.callCount(), 3)
})

test('同一个 Worker 跨过 UTC 午夜后允许查询新一天', async t => {
  const queries = setup(t)
  const params = { list_date: '2026-06-16', period_type: 'day' }
  assert.equal((await getData(params)).status, 400)
  assert.equal(queries.callCount(), 0)
  t.mock.timers.tick(30 * 60 * 1000)
  assert.equal((await getData(params)).status, 200)
  assert.equal(queries.callCount(), 1)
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

test('页面仅回退缺失或无效的参数，保留另一项有效选择', t => {
  t.mock.timers.enable({ apis: ['Date'], now })
  for (const dateParam of [null, '2024-02-30', '2023-11-14', '2026-06-16']) {
    assert.deepEqual(resolveToplistParams({ dateParam, periodTypeParam: 'year' }), {
      selectedDateString: '2026-06-15',
      selectedType: 'year',
    })
  }
  for (const periodTypeParam of [null, 'week']) {
    assert.deepEqual(resolveToplistParams({ dateParam: '2024-02-29', periodTypeParam }), {
      selectedDateString: '2024-02-29',
      selectedType: 'day',
    })
  }
})
