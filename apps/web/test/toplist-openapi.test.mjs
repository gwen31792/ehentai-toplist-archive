import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { TOPLIST_PERIOD_TYPES } from '@ehentai-toplist-archive/db'
import addFormats from 'ajv-formats'
import Ajv2020 from 'ajv/dist/2020.js'

import { GET as getOptions } from '../src/app/api/v1/toplist/options/route.ts'
import { GET as getToplist } from '../src/app/api/v1/toplist/route.ts'
import { SITE_ORIGIN, TOPLIST_API_PATH, TOPLIST_OPTIONS_PATH } from '../src/lib/site.ts'
import { FIRST_LIST_DATE } from '../src/lib/toplist-date.ts'

import { exampleBoard, setupToplistDb } from './toplist-fixture.mjs'

const spec = JSON.parse(readFileSync(new URL('../public/openapi.json', import.meta.url), 'utf8'))
const expanded = JSON.parse(readFileSync(new URL('../dist/openapi.expanded.json', import.meta.url), 'utf8'))
const ajv = new Ajv2020({ strict: true })
addFormats(ajv)

function validateSchema(schema, value) {
  const validate = ajv.compile(schema)
  assert.ok(validate(value), ajv.errorsText(validate.errors))
}

test('OpenAPI 的两条路径、状态码、参数、示例和默认值与榜单规则一致', () => {
  assert.equal(spec.openapi, '3.1.2')
  assert.equal(spec.info.version, '2.0.0')
  assert.deepEqual([TOPLIST_API_PATH, TOPLIST_OPTIONS_PATH], ['/api/v1/toplist', '/api/v1/toplist/options'])
  assert.deepEqual(spec.servers, [{ url: SITE_ORIGIN }])
  assert.deepEqual(spec.security, [])
  assert.deepEqual(Object.keys(spec.paths).sort(), [TOPLIST_API_PATH, TOPLIST_OPTIONS_PATH])
  for (const [path, id] of [
    [TOPLIST_API_PATH, 'getToplist'],
    [TOPLIST_OPTIONS_PATH, 'getToplistOptions'],
  ]) {
    const operation = expanded.paths[path].get
    const main = path === TOPLIST_API_PATH
    assert.deepEqual(Object.keys(spec.paths[path]), ['get'])
    assert.equal(operation.operationId, id)
    assert.deepEqual(Object.keys(operation.responses), ['200', '400', '500'])
    const params = Object.fromEntries(operation.parameters.map(param => [param.name, param]))
    const shared = ['list_date', 'period_type', 'locale', 'page', 'limit']
    const extra = main ? ['rank_from', 'rank_to', 'gallery_type', 'tag', 'tag_mode', 'view'] : ['tag_search']
    assert.deepEqual(Object.keys(params).sort(), [...shared, ...extra].sort())
    assert.deepEqual(
      operation.parameters.filter(param => param.required).map(param => param.name),
      main ? ['list_date', 'period_type'] : [],
    )
    assert.deepEqual(params.period_type.schema.enum, TOPLIST_PERIOD_TYPES)
    assert.ok(params.list_date.description.includes(FIRST_LIST_DATE.toISOString().slice(0, 10)))
    assert.equal(params.limit.schema.default, 20)
    assert.equal(params.page.schema.default, 1)
    assert.equal(params.locale.schema.default, 'en')
    assert.deepEqual(params.locale.schema.enum, ['en', 'zh'])
    if (main) {
      for (const param of [params.gallery_type, params.tag]) {
        assert.equal(param.style, 'form')
        assert.equal(param.explode, false)
        assert.equal(param.schema.type, 'array')
        assert.equal(param.schema.items.type, 'string')
      }
      assert.equal(params.view.schema.default, 'compact')
      assert.equal(params.tag_mode.schema.default, 'or')
      assert.deepEqual(params.tag_mode.schema.enum, ['or', 'and'])
      assert.deepEqual(params.view.schema.enum, ['compact', 'full'])
    } else {
      assert.equal(params.tag_search.schema.type, 'string')
      assert.equal(params.period_type.schema.default, 'day')
    }
    for (const param of operation.parameters) {
      assert.equal(param.in, 'query')
      validateSchema(param.schema, param.example)
    }
    for (const response of Object.values(operation.responses)) {
      const media = response.content['application/json']
      const examples = media.examples ? Object.values(media.examples).map(example => example.value) : [media.example]
      for (const value of examples) validateSchema(media.schema, value)
    }
  }
})

test('精简与完整条目均为封闭结构，同一页不能混用两种视图，空页合法', () => {
  const media = expanded.paths[TOPLIST_API_PATH].get.responses[200].content['application/json']
  const validate = ajv.compile(media.schema)
  const full = media.examples.firstPage.value
  const compact = media.examples.gap.value
  assert.equal(Object.keys(full.items[0]).length, 18)
  assert.equal(Object.keys(compact.items[0]).length, 5)
  assert.ok(validate({ ...compact, items: [] }))
  assert.ok(!validate({ ...full, items: [...full.items, ...compact.items] }))
  assert.ok(!validate({ ...compact, internal: true }))
  for (const body of [full, compact]) {
    const item = body.items[0]
    assert.ok(!validate({ ...body, items: [{ ...item, updated_at: 'private' }] }))
    for (const name of Object.keys(item)) {
      const partial = { ...item }
      delete partial[name]
      assert.ok(!validate({ ...body, items: [partial] }), name)
    }
  }
})

test('逐个执行手册中的 HTTP 请求，路由实测输出复现所有成功及错误示例', async t => {
  const { db, plans } = setupToplistDb(t)
  db.exec(exampleBoard)
  const requests = new Map([
    [TOPLIST_API_PATH, getToplist],
    [TOPLIST_OPTIONS_PATH, getOptions],
  ])
  const checked = new Set()

  async function check(path, status, name, query) {
    const request = new Request('https://example.org' + path + query)
    const response = await requests.get(path)(request)
    assert.equal(response.status, status, request.url)
    assert.match(response.headers.get('Content-Type'), /^application\/json/)
    const body = await response.json()
    const media = expanded.paths[path].get.responses[status].content['application/json']
    validateSchema(media.schema, body)
    assert.deepEqual(body, name ? media.examples[name].value : media.example)
    checked.add([path, status, name].join('/'))
  }

  const board = '?list_date=2026-12-24&period_type=day'
  await check(TOPLIST_API_PATH, 400, 'invalidRange', board + '&rank_from=21')
  await check(TOPLIST_API_PATH, 400, 'invalidEncoding', board + '&tag=%ZZ')
  await check(TOPLIST_OPTIONS_PATH, 400, 'invalidDate', '?list_date=2026-02-30')
  await check(TOPLIST_OPTIONS_PATH, 400, 'invalidSearch', '?tag_search=+')
  assert.equal(plans.length, 0)

  // 手册中的原始请求行逐字送入处理函数，避免经 URLSearchParams 重新序列化数组。
  for (const [path, names] of [
    [TOPLIST_API_PATH, ['firstPage', 'gap']],
    [TOPLIST_OPTIONS_PATH, ['comma', 'languages']],
  ]) {
    const samples = [...expanded.paths[path].get.description.matchAll(/^GET (\S+) HTTP\/1\.1\nHost: (\S+)$/gm)]
    assert.equal(samples.length, names.length)
    for (const [index, sample] of samples.entries()) {
      const [, href, host] = sample
      const url = new URL(href, SITE_ORIGIN)
      assert.equal(url.pathname, path)
      assert.equal(url.host, host)
      await check(path, 200, names[index], url.search)
    }
  }
  await check(TOPLIST_API_PATH, 200, 'emptyRange', board + '&rank_from=22&rank_to=22')
  await check(TOPLIST_API_PATH, 200, 'noMatch', board + '&gallery_type=Art&rank_from=21&rank_to=23')
  await check(TOPLIST_API_PATH, 200, 'emptyBoard', '?list_date=2026-05-21&period_type=day')
  db.exec('DROP TABLE toplist_items_2026')
  t.mock.method(console, 'error', () => undefined)
  for (const path of requests.keys()) {
    await check(path, 500, null, board)
    for (const [status, response] of Object.entries(expanded.paths[path].get.responses)) {
      const { examples } = response.content['application/json']
      for (const name of examples ? Object.keys(examples) : [null]) {
        assert.ok(checked.has([path, status, name].join('/')), `${path} ${status} ${name}`)
      }
    }
  }
})
