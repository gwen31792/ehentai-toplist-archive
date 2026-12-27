import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GET as markdown } from '../src/app/[locale]/index.md/route.ts'
import { GET as options } from '../src/app/api/v1/toplist/options/route.ts'
import { GET as json } from '../src/app/api/v1/toplist/route.ts'
import { serveToplistPage } from '../src/lib/toplist-negotiation.ts'

import { exampleBoard, setupToplistDb } from './toplist-fixture.mjs'

const origin = 'https://ehentai-toplist-archive.com'
const board = '?date=2026-12-24&period_type=day'
const contentType = 'text/markdown; charset=utf-8'

function openMarkdown(path, headers) {
  const locale = path.split('/')[1]
  return markdown(new Request(origin + path, { headers }), { params: Promise.resolve({ locale }) })
}

test('Markdown 直链只读取一次整榜，保留缺号、缺详情、零分和未知积分', async t => {
  const { db, plans } = setupToplistDb(t)
  db.exec(exampleBoard)
  const response = await openMarkdown('/zh/index.md' + board)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Content-Type'), contentType)
  assert.equal(response.headers.get('Content-Language'), 'zh')
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  assert.match(response.headers.get('Link'), /<\/llms.txt>; rel="describedby"/)
  assert.equal(plans.length, 1)
  const body = await response.text()
  assert.match(body, /^# 2026-12-24 日榜（UTC 归档）\n\n共 4 条 · 第 1\/1 页 · 本页第 1–4 条/)
  assert.deepEqual(body.match(/^\| \d+ .*$/gm), [
    '| 21 | 101 | [Example A](https://e-hentai.org/g/101/abcd/) | 0 |',
    '| 23 | 103 | [Example B](https://e-hentai.org/g/103/bb/) | 未知 |',
    '| 28 | 108 | [Example C](https://e-hentai.org/g/108/cc/) | 7 |',
    '| 35 | 115 | ID 115 | 未知 |',
  ])
  assert.ok(body.includes(`[本站榜单](${origin}/zh${board})`))
  assert.ok(body.includes(`[查询说明](${origin}/llms.txt)`))
  assert.doesNotMatch(body, /上一页|下一页/)
  const en = await (await openMarkdown('/en/index.md' + board, { Accept: 'text/html' })).text()
  assert.match(en, /Daily toplist/)
  assert.ok(en.includes(`[Query guide](${origin}/llms.txt)`))
  assert.match(en, /\| 35 \| 115 \| ID 115 \| Unknown \|/)
})

test('误传 API 名次时提示实际榜单，纠错链接指向原请求，页尾链接仍对应展示内容', async t => {
  const { db, plans } = setupToplistDb(t)
  db.exec(exampleBoard)
  db.exec("INSERT INTO toplist_items_2026 VALUES (101,1,'2026-12-26','day',42)")
  const search = '?list_date=2026-12-24&period_type=day&rank_from=21&rank_to=30'
  const response = await openMarkdown('/zh/index.md' + search)
  const body = await response.text()
  assert.equal(plans.length, 1)
  assert.equal(response.status, 200)
  assert.match(body, /^# 2026-12-26 日榜.*\n\n> .*`list_date`.*`rank_from`.*`rank_to`.*2026-12-26.*第 1 页/)
  const [, suggested] = body.match(/\[按请求条件查询 JSON\]\(([^)]+)\)/)
  assert.equal(suggested, origin + '/api/v1/toplist' + search)
  const data = await (await json(new Request(suggested))).json()
  assert.deepEqual(
    data.items.map(item => item.rank),
    [21, 23, 28],
  )
  const [, current] = body.match(/\[JSON\]\(([^)]+)\)/)
  assert.equal(current, origin + '/api/v1/toplist?list_date=2026-12-26&period_type=day&page=1&limit=20')
  assert.ok(response.headers.get('Link').includes(`<${current}>; rel="alternate"`))
})

test('纠错链接用原始查询串区分标签内的逗号和分隔符，标签搜索链接使用选项接口', async t => {
  const { db } = setupToplistDb(t)
  db.exec(exampleBoard)
  const search = board + '&locale=zh&tag=p%3AWake+Up%2C+Girls%21,l%3A%E4%B8%AD%E6%96%87&tag_mode=and'
  const context = globalThis[Symbol.for('__cloudflare-context__')]
  context.cf = { toplistSearch: search }
  const body = await (await openMarkdown('/en/index.md' + search.replace(',', '%2C'))).text()
  delete context.cf
  const [, href] = body.match(/\[Query JSON with these parameters\]\(([^)]+)\)/)
  assert.ok(href.includes('tag=p%3AWake%20Up%2C%20Girls%21,l%3A%E4%B8%AD%E6%96%87'))
  const data = await (await json(new Request(href))).json()
  assert.deepEqual(
    data.items.map(item => item.rank),
    [21],
  )
  const tags = await (await openMarkdown('/en/index.md' + board + '&locale=zh&tag_search=%2C')).text()
  const [, target] = tags.match(/\[Query JSON with these parameters\]\(([^)]+)\)/)
  assert.equal(new URL(target).pathname, '/api/v1/toplist/options')
  assert.equal((await (await options(new Request(target))).json()).matched_tag_count, 1)
})

test('参数非法、重复或有歧义时只提示，不拼出错误链接或插入未转义内容', async t => {
  const { db } = setupToplistDb(t)
  db.exec(exampleBoard)
  for (const extra of [
    'rank_from=21',
    'rank_from=30&rank_to=1',
    'list_date=2026-12-23',
    'tag=%ZZ',
    'tag=a&tag=b',
    'date=2026-12-23',
    'period_type=year',
    'page=1&page=2',
    'tag_search=x&view=full',
    '%0A%5Bbad%5D(https%3A%2F%2Fexample.org)=payload',
  ]) {
    const body = await (await openMarkdown('/en/index.md' + board + '&' + extra)).text()
    assert.match(body, /> Some parameters were ignored .*2026-12-24 .*page 1\./)
    assert.doesNotMatch(body, /Query JSON with these parameters|example\.org|payload|\[bad\]/)
    assert.ok(body.includes(`[Query guide](${origin}/llms.txt)`))
  }
})

test('画廊名中的换行、表格、链接和 HTML 语法只作为标题文字输出', async t => {
  const { db } = setupToplistDb(t)
  db.exec(exampleBoard)
  db.prepare('UPDATE galleries SET gallery_name = ?, gallery_url = ? WHERE gallery_id = 101').run(
    'A|B\\C\r\n![fake](x) <b>& `code` *x*\u2028https://example.org',
    'https://e-hentai.org/g/103/bb/',
  )
  db.prepare('UPDATE galleries SET gallery_name = ? WHERE gallery_id = 103').run('[Series](Part) Title')
  const body = await (await openMarkdown('/zh/index.md' + board)).text()
  assert.ok(
    body.includes(
      '| 21 | 101 | A\\|B\\\\C \\!\\[fake\\]\\(x\\) \\<b\\>\\& \\`code\\` \\*x\\* https\\://example\\.org | 0 |',
    ),
  )
  assert.ok(body.includes('[\\[Series\\]\\(Part\\) Title](https://e-hentai.org/g/103/bb/)'))
  assert.equal(body.match(/^\| \d+ /gm).length, 4)
})

test('按实际记录固定每页 20 条，跨 UTC 零点跟随直链仍与同页精简 JSON 逐项一致', async t => {
  const { db } = setupToplistDb(t, '2026-12-25')
  const insert = db.prepare("INSERT INTO toplist_items_2026 VALUES (?, ?, '2026-12-24', 'day', ?)")
  for (let i = 1; i <= 41; i++) insert.run(i, i * 2, i - 1)
  const first = await (await openMarkdown('/en/index.md')).text()
  const cookie = 'NEXT_LOCALE=zh; data-table-preferences=' + encodeURIComponent(JSON.stringify({ pageSize: 10 }))
  assert.equal(await (await openMarkdown('/en/index.md', { Cookie: cookie })).text(), first)
  const limited = await (await openMarkdown('/en/index.md?limit=1', { Cookie: cookie })).text()
  assert.ok(
    limited.includes(
      `[Query JSON with these parameters](${origin}/api/v1/toplist?list_date=2026-12-24&period_type=day&limit=1)`,
    ),
  )
  assert.equal(limited.replace(/^> .*\n\n/m, ''), first)
  assert.match(first, /41 entries · Page 1\/3 · Entries 1–20/)
  assert.doesNotMatch(first, /\[Previous\]/)
  t.mock.timers.tick(12 * 60 * 60 * 1000)
  for (const page of ['0', '2.5', '4', 'abc']) {
    const invalid = await (await openMarkdown('/en/index.md' + board + '&page=' + page)).text()
    assert.match(invalid, /> Some parameters were ignored .*`page`.*page 1\./)
    assert.equal(invalid.replace(/^> .*\n\n/m, ''), first)
  }
  let body = first
  for (let page = 1; page <= 3; page++) {
    assert.doesNotMatch(body, /^> /m)
    const [, target] = body.match(/\[JSON\]\(([^)]+)\)/)
    const data = await (await json(new Request(target))).json()
    assert.equal(data.list_date, '2026-12-24')
    assert.equal(data.page, page)
    assert.equal(data.page_size, 20)
    assert.deepEqual(
      body.match(/^\| \d+ .*$/gm),
      data.items.map(item => `| ${item.rank} | ${item.gallery_id} | ${item.gallery_name} | ${item.points} |`),
    )
    if (page > 1) assert.ok(body.includes(`[Previous](${origin}/en/index.md${board}${page === 2 ? '' : '&page=2'})`))
    if (page < 3) {
      const [, next] = body.match(/\[Next\]\(([^)]+)\)/)
      assert.equal(next, `${origin}/en/index.md${board}&page=${page + 1}`)
      body = await (await openMarkdown(next.slice(origin.length), { Cookie: cookie })).text()
    }
  }
  assert.match(body, /Entries 41–41/)
  assert.doesNotMatch(body, /\[Next\]/)
})

test('Markdown 沿用网页逐字段回退，四榜空结果保留日期，未知语言不读 D1', async t => {
  const { plans } = setupToplistDb(t)
  assert.equal((await openMarkdown('/fr/index.md')).status, 404)
  assert.equal(plans.length, 0)
  for (const [period, title] of [
    ['day', '日榜'],
    ['month', '月榜'],
    ['year', '年榜'],
    ['all', '总榜'],
  ]) {
    const response = await openMarkdown(`/zh/index.md?date=2026-02-30&period_type=${period}&page=2`)
    const body = await response.text()
    assert.equal(response.status, 200)
    assert.ok(body.startsWith(`# 2026-12-26 ${title}`))
    assert.ok(body.includes(`/zh?date=2026-12-26&period_type=${period}`))
    assert.match(body, /> .*`date`.*`page`.*第 1 页/)
    assert.ok(body.includes(`[查询说明](${origin}/llms.txt)`))
    assert.match(body, /共 0 条/)
    assert.doesNotMatch(body, /下一页|上一页|^\|/m)
  }
  const fallback = await openMarkdown('/en/index.md?date=2026-12-20&period_type=week')
  assert.match(await fallback.text(), /2026-12-20 Daily toplist.*\n\n> .*`period_type`.*2026-12-20 \(day\)/)
})

test('Markdown 查询失败返回 500，隐藏内部错误', async t => {
  const { db } = setupToplistDb(t)
  db.exec('DROP TABLE galleries')
  t.mock.method(console, 'error', () => undefined)
  const response = await openMarkdown('/zh/index.md' + board)
  assert.equal(response.status, 500)
  assert.equal(await response.text(), 'Unable to query the toplist.')
})

test('内容协商同权时优先明确请求的 Markdown，保留通配符默认值、查询串及原有 Vary', async () => {
  const path = '/en' + board + '&page=2'
  for (const [accept, expected] of [
    [null, 'html'],
    ['*/*', 'html'],
    ['text/html,application/xhtml+xml,*/*;q=0.8', 'html'],
    ['text/*', 'html'],
    ['text/html, text/*', 'html'],
    ['text/markdown, text/html', 'md'],
    ['text/markdown, text/html, */*', 'md'],
    ['text/markdown, */*', 'md'],
    ['text/html;q=0.7, text/markdown;charset="UTF-8";q=0.7', 'md'],
    ['text/markdown;q=0.9, text/html', 'html'],
    ['text/markdown;q=0, */*', 'html'],
    ['text/markdown;q=0.5, text/*;q=0.7', 'html'],
    ['text/markdown, text/markdown;charset=utf-8;q=0, text/html;q=0.5', 'html'],
    ['text/markdown;charset=utf-16, */*', 'html'],
    ['text/markdown', 'md'],
    ['text/html;q=0.5, TEXT/MARKDOWN; charset="UTF-8"', 'md'],
    ['text/*;q=0.5, */*;q=1, text/markdown;q=0.6', 'md'],
    ['text/html;q=0, text/*', 'md'],
    ['text/html;q=0, text/markdown;q=0, */*', null],
    ['application/json;info="x,text/markdown,y", text/html;q=0.5', 'html'],
  ]) {
    const request = new Request(origin + path, { headers: accept ? { Accept: accept } : {} })
    const response = await serveToplistPage(request, new URL(request.url), async req => {
      assert.ok(expected)
      assert.equal(req.url, expected === 'md' ? request.url.replace('/en?', '/en/index.md?') : request.url)
      return new Response('body', { headers: { Vary: 'RSC, Next-Router-Prefetch' } })
    })
    assert.equal(response.status, expected ? 200 : 406, accept)
    assert.equal(response.headers.get('Vary'), expected ? 'RSC, Next-Router-Prefetch, Accept' : 'Accept')
  }
})

test('预取和 RSC 导航原样转发，普通 HEAD 与 GET 选择同一个 Markdown 路径', async () => {
  for (const headers of [
    { RSC: '1' },
    { 'Next-Router-Prefetch': '1' },
    { 'Next-Router-State-Tree': '[]' },
    { 'Next-Router-Segment-Prefetch': '/_tree' },
    { Purpose: 'prefetch' },
    { 'Sec-Purpose': 'prefetch' },
  ]) {
    const request = new Request(origin + '/zh', { headers: { Accept: 'text/markdown', ...headers } })
    const original = new Response('component')
    const result = await serveToplistPage(request, new URL(request.url), async req => {
      assert.equal(req, request)
      return original
    })
    assert.equal(result, original)
  }
  const head = new Request(origin + '/zh', { method: 'HEAD', headers: { Accept: 'text/markdown' } })
  const response = await serveToplistPage(head, new URL(head.url), async req => {
    assert.equal(req.method, 'HEAD')
    assert.equal(req.url, origin + '/zh/index.md')
    return new Response(null, { headers: { 'Content-Type': contentType } })
  })
  assert.equal(response.body, null)
  assert.equal(response.headers.get('Content-Type'), contentType)
})
