import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { TOPLIST_PERIOD_TYPES } from '@ehentai-toplist-archive/db'
import addFormats from 'ajv-formats'
import Ajv2020 from 'ajv/dist/2020.js'

import { GET } from '../src/app/api/v1/toplist/route.ts'
import { SITE_ORIGIN, TOPLIST_API_PATH } from '../src/lib/site.ts'
import { FIRST_LIST_DATE } from '../src/lib/toplist-date.ts'

const spec = JSON.parse(readFileSync(new URL('../public/openapi.json', import.meta.url), 'utf8'))
const expanded = JSON.parse(readFileSync(new URL('../dist/openapi.expanded.json', import.meta.url), 'utf8'))
const operation = expanded.paths[TOPLIST_API_PATH].get
const ajv = new Ajv2020({ strict: true })
addFormats(ajv)

test('OpenAPI 只描述当前接口，站点、日期、周期和示例与实现一致', () => {
  assert.equal(spec.openapi, '3.1.2')
  assert.deepEqual(spec.servers, [{ url: SITE_ORIGIN }])
  assert.deepEqual(spec.security, [])
  assert.deepEqual(Object.keys(spec.paths), ['/api/v1/toplist'])
  assert.deepEqual(Object.keys(spec.paths[TOPLIST_API_PATH]), ['get'])
  assert.equal(operation.operationId, 'getToplist')
  assert.deepEqual(Object.keys(operation.responses), ['200', '400', '500'])
  const params = Object.fromEntries(operation.parameters.map(param => [param.name, param]))
  assert.deepEqual(params.period_type.schema.enum, TOPLIST_PERIOD_TYPES)
  assert.ok(params.list_date.description.includes(FIRST_LIST_DATE.toISOString().slice(0, 10)))
  assert.equal(params.limit.schema.default, 20)
  for (const param of operation.parameters) {
    const validate = ajv.compile(param.schema)
    if ('example' in param) assert.ok(validate(param.example), ajv.errorsText(validate.errors))
  }
  for (const response of Object.values(operation.responses)) {
    const media = response.content['application/json']
    const validate = ajv.compile(media.schema)
    const examples = media.examples ? Object.values(media.examples).map(example => example.value) : [media.example]
    for (const value of examples) assert.ok(validate(value), ajv.errorsText(validate.errors))
  }
})

test('本地路由的实际输出逐项复现 OpenAPI 成功和错误示例', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T12:00:00Z') })
  const context = Symbol.for('__cloudflare-context__')
  const previous = globalThis[context]
  // 让整榜只有 950 条，缺第 22 名。模拟 D1 的列顺序与整榜查询一致，数据库中不放真实资料。
  const rows = Array.from({ length: 951 }, (_, i) => i + 1)
    .filter(rank => rank !== 22)
    .map(rank => [
      rank + 80,
      rank,
      rank === 21 ? 0 : null,
      rank === 21 ? 'Example A' : 'ID ' + (rank + 80),
      ...Array(12).fill(null),
    ])
  const raw = t.mock.fn(async () => rows)
  globalThis[context] = { env: { DB: { prepare: () => ({ bind: () => ({ raw }) }) } } }
  t.after(() => {
    if (previous === undefined) delete globalThis[context]
    else globalThis[context] = previous
  })

  // 逐个调用真实处理函数，既校验结构，也检查示例里的计数、缺号、链接和翻页边界。
  async function check(status, name, query) {
    const response = await GET(new Request('https://example.org/api/v1/toplist?' + query))
    assert.equal(response.status, status)
    assert.match(response.headers.get('Content-Type'), /^application\/json/)
    const body = await response.json()
    const media = operation.responses[status].content['application/json']
    const validate = ajv.compile(media.schema)
    assert.ok(validate(body), ajv.errorsText(validate.errors))
    assert.deepEqual(body, name ? media.examples[name].value : media.example)
  }

  const board = 'list_date=2026-12-24&period_type=day'
  await check(400, 'invalidRange', board + '&rank_from=21')
  await check(400, 'invalidDate', 'list_date=2026-02-30&period_type=day')
  assert.equal(raw.mock.callCount(), 0)
  await check(200, 'gap', board + '&rank_from=21&rank_to=23')
  await check(200, 'emptyRange', board + '&rank_from=22&rank_to=22')
  await check(200, 'firstPage', board + '&gallery_id=101&gallery_id=103&limit=1')
  await check(200, 'noMatch', board + '&gallery_type=Manga&rank_from=1&rank_to=10')
  raw.mock.mockImplementationOnce(async () => [])
  await check(200, 'emptyBoard', 'list_date=2026-05-21&period_type=day')
  t.mock.method(console, 'error', () => undefined)
  raw.mock.mockImplementationOnce(async () => {
    throw new Error('Private database error')
  })
  await check(500, null, board)
})
