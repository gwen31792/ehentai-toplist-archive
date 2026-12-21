import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GET } from '../src/app/api/data/route.ts'
import { queryToplistItems } from '../src/lib/toplist-data.ts'

function mockGlobal(t, key, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { value, configurable: true })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, key, original)
    else delete globalThis[key]
  })
}

// 用独立的缓存和 D1 计数区分真正的命中与两次查询恰好返回相同数据。
function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T23:30:00Z') })
  const raw = t.mock.fn(async () => [[42, 1, null, 'Gallery']])
  const entries = new Map()
  const match = t.mock.fn(async key => entries.get(key)?.clone())
  const put = t.mock.fn(async (key, response) => {
    entries.set(key, response)
  })
  const writes = []
  mockGlobal(t, 'caches', {
    open: async name => {
      assert.equal(name, 'toplist-items-v2')
      return { match, put }
    },
  })
  mockGlobal(t, Symbol.for('__cloudflare-context__'), {
    env: { DB: { prepare: () => ({ bind: () => ({ raw }) }) } },
    ctx: { waitUntil: promise => writes.push(promise) },
  })
  return { raw, match, put, writes }
}

test('页面与 API 按日期和周期复用历史榜单，6 小时有效期只用于内部数据缓存', async t => {
  const { raw, put, writes } = setup(t)
  const request = new Request('https://example.org/api/data?list_date=2026-06-14&period_type=day')
  const first = await GET(request)
  const items = await first.json()
  assert.equal(items[0].gallery_id, 42)
  assert.equal(first.headers.get('Cache-Control'), null)
  assert.equal(writes.length, 1)
  await Promise.all(writes)
  assert.equal(put.mock.calls[0].arguments[1].headers.get('Cache-Control'), 'public, max-age=21600')

  assert.deepEqual(await queryToplistItems('2026-06-14', 'day'), items)
  assert.deepEqual(await (await GET(request)).json(), items)
  assert.equal(raw.mock.callCount(), 1)
  assert.equal(put.mock.callCount(), 1)

  await queryToplistItems('2026-06-14', 'month')
  await queryToplistItems('2026-06-13', 'day')
  assert.equal(raw.mock.callCount(), 3)
})

test('UTC 当天 API 拒绝查询，内部查询不读写缓存，跨过午夜后 API 复用昨天的缓存', async t => {
  const { raw, match, put, writes } = setup(t)
  const request = new Request('https://example.org/api/data?list_date=2026-06-15&period_type=day')
  assert.equal((await GET(request)).status, 400)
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
  assert.equal((await GET(request)).status, 200)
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
