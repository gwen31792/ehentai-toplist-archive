import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

import React from 'react'

import { SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime.js'

import { TOPLIST_PERIOD_TYPES } from '@ehentai-toplist-archive/db'
import { createTable, getCoreRowModel, getFilteredRowModel, getPaginationRowModel } from '@tanstack/react-table'
import { NextIntlClientProvider } from 'next-intl'
import { renderToStaticMarkup } from 'react-dom/server'

import { migrateToplist } from '../../../packages/db/sql/migrate-toplist.mjs'
import { GET as getOptions } from '../src/app/api/v1/toplist/options/route.ts'
import { GET as getToplist } from '../src/app/api/v1/toplist/route.ts'
import { TableStoreProvider } from '../src/components/table-store-provider.tsx'
import { localizedTags, parseTag, searchTags, translatedTags } from '../src/lib/gallery-tags.ts'
import { SITE_ORIGIN, TOPLIST_API_PATH, TOPLIST_OPTIONS_PATH } from '../src/lib/site.ts'
import { createTableStore } from '../src/lib/stores/table-store.ts'
import { buildColumnFilters, filterTags, filterType } from '../src/lib/table-filters.ts'
import { getListPageParam, getPageItems, parsePageInput, writePage } from '../src/lib/table-pagination.ts'
import {
  defaultTablePreferences,
  deserializeTablePreferences,
  normalizeTablePreferences,
  serializeTablePreferences,
  TABLE_LAYOUTS,
} from '../src/lib/table-preferences.ts'
import { queryToplistItems } from '../src/lib/toplist-data.ts'
import { compactItem, fullItem } from '../src/lib/toplist-item.ts'

import { exampleBoard, setupToplistDb } from './toplist-fixture.mjs'

const date = '2026-06-15'
const messages = JSON.parse(readFileSync(new URL('../messages/en.json', import.meta.url), 'utf8'))
const zhMessages = JSON.parse(readFileSync(new URL('../messages/zh.json', import.meta.url), 'utf8'))

function setup(t) {
  const { db, plans } = setupToplistDb(t, date)
  const insert = db.prepare('INSERT INTO toplist_items_2026 VALUES(?,?,?,?,?)')
  const gallery = db.prepare(
    'INSERT INTO galleries(gallery_id,gallery_name,gallery_type,tags,preview_url,gallery_url) VALUES(?,?,?,?,?,?)',
  )
  for (let rank = 1000; rank >= 1; rank--) {
    for (const [i, type] of TOPLIST_PERIOD_TYPES.entries()) insert.run(rank, rank, date, type, 1000 * (i + 1) - rank)
    if (rank <= 200) insert.run(rank, rank, '2026-06-14', 'day', null)
    if (rank !== 201)
      gallery.run(
        rank,
        'Title ' + rank,
        rank === 2 ? null : 'Art',
        rank === 1 ? null : 'a:test',
        `https://ehgt.org/${rank}.webp`,
        `https://e-hentai.org/g/${rank}/abcd/`,
      )
  }
  return { db, plans }
}

test('页面与 API 四榜各 1,000 行，联合索引按榜单顺序读取，移除旧索引不改变查询结果', async t => {
  const { db, plans } = setup(t)
  db.exec(
    'UPDATE galleries SET rating = 4.51 WHERE gallery_id = 1; UPDATE galleries SET rating = 0 WHERE gallery_id = 2',
  )
  const request = period =>
    getToplist(new Request(`https://example.org/api/v1/toplist?list_date=${date}&period_type=${period}&limit=1000`))
  // 即使当天四榜已经写满，也要等到下一次 UTC 零点才能公开查询。
  for (const period of TOPLIST_PERIOD_TYPES) assert.equal((await request(period)).status, 400)
  assert.equal(plans.length, 0)
  t.mock.timers.tick(12 * 60 * 60 * 1000)

  const before = new Map()
  for (const stage of ['old', 'both', 'new']) {
    if (stage !== 'old') migrateToplist(db, stage === 'new')
    for (const [i, period] of TOPLIST_PERIOD_TYPES.entries()) {
      const items = await queryToplistItems(date, period)
      assert.equal(items.length, 1000)
      assert.equal(Object.hasOwn(items[0], 'created_at'), false)
      assert.deepEqual(
        items.slice(0, 3).map(item => item.rating),
        [4.51, 0, null],
      )
      assert.deepEqual(
        items.map(r => [r.rank, r.gallery_id, r.points]),
        Array.from({ length: 1000 }, (_, n) => [n + 1, n + 1, 1000 * (i + 1) - n - 1]),
      )
      const missing = items[200]
      assert.equal(missing.gallery_name, 'ID 201')
      assert.equal(missing.gallery_url, null)
      assert.equal(missing.rating, null)
      assert.equal(missing.preview_url, null)
      assert.equal(items[0].tags, null)
      assert.equal(items[1].gallery_type, null)
      const response = await request(period)
      assert.equal(response.status, 200)
      const body = await response.text()
      const result = JSON.parse(body)
      assert.equal(result.archived_count, 1000)
      assert.equal(result.next, null)
      assert.deepEqual(
        result.items,
        items.map(({ rank, gallery_id, gallery_name, points, gallery_url }) => ({
          rank,
          gallery_id,
          gallery_name,
          points,
          gallery_url,
        })),
      )
      if (stage === 'old') before.set(period, body)
      else {
        assert.equal(body, before.get(period))
        for (const plan of plans.slice(-2)) {
          assert.match(plan.join(' '), /USING INDEX list_date_period_rank_idx_2026 \(list_date=\? AND period_type=\?\)/)
          assert.doesNotMatch(plan.join(' '), /TEMP B-TREE/)
        }
      }
      if (stage === 'new' && !i)
        t.diagnostic('1,000 rows JSON bytes ' + Buffer.byteLength(body) + ', ' + plans.at(-1).join(' / '))
    }
  }
  db.exec("INSERT INTO galleries(gallery_id,gallery_name) VALUES(201,'Restored')")
  assert.equal((await queryToplistItems(date, 'day'))[200].gallery_name, 'Restored')
  db.exec("DELETE FROM toplist_items_2026 WHERE period_type='day' AND rank=5 AND list_date='2026-06-15'")
  assert.equal((await queryToplistItems(date, 'day'))[4].rank, 6)
  const old = await queryToplistItems('2026-06-14', 'day')
  assert.equal(old.length, 200)
  assert.ok(old.every(row => row.points === null))
})

test('画廊表有无旧积分列都不影响网页和 API 的跨榜积分、零分和未知分', async t => {
  const { db } = setup(t)
  t.mock.timers.tick(86400000)
  // 第 1,000 名在日榜为 0，在月榜为 1,000。给同一画廊补一条历史未知积分。
  db.exec("INSERT INTO toplist_items_2026 VALUES(1000,201,'2026-06-14','day',NULL)")
  for (const withLegacyPoints of [false, true]) {
    if (withLegacyPoints) {
      db.exec(
        'ALTER TABLE galleries ADD COLUMN points INTEGER; UPDATE galleries SET points=999999 WHERE gallery_id=1000',
      )
    }
    for (const [listDate, period, expected] of [
      [date, 'day', 0],
      [date, 'month', 1000],
      ['2026-06-14', 'day', null],
    ]) {
      const items = await queryToplistItems(listDate, period)
      assert.equal(items.at(-1).gallery_id, 1000)
      assert.equal(items.at(-1).points, expected)
      const rank = items.at(-1).rank
      const response = await getToplist(
        new Request(
          `https://example.org/api/v1/toplist?list_date=${listDate}&period_type=${period}&rank_from=${rank}&rank_to=${rank}`,
        ),
      )
      assert.equal(response.status, 200)
      const result = await response.json()
      assert.equal(result.archived_count, items.length)
      assert.equal(result.matched_count, 1)
      assert.equal(result.items[0].rank, items.at(-1).rank)
      assert.equal(result.items[0].points, expected)
    }
  }
})

test('默认按实际条数分页，明确名次时不补位，整段缺页与缺详情分别处理', async t => {
  const { db, plans } = setup(t)
  t.mock.timers.tick(86400000)
  db.exec(`
    DELETE FROM toplist_items_2026 WHERE list_date='${date}' AND period_type='day'
      AND (rank=3 OR rank BETWEEN 401 AND 450);
    UPDATE galleries SET gallery_url='https://e-hentai.org/g/999/abcd/' WHERE gallery_id=200;
  `)
  const base = `https://example.org/api/v1/toplist?list_date=${date}&period_type=day`
  const read = async suffix => (await getToplist(new Request(base + suffix))).json()
  const first = await read('')
  assert.equal(first.items.length, 20)
  assert.equal(first.items.at(-1).rank, 21)
  assert.equal(first.rank_from, null)
  assert.equal(first.rank_to, null)
  assert.equal(new URL(first.next).searchParams.get('page'), '2')
  assert.equal(first.page_count, 48)
  const top = await read('&rank_from=1&rank_to=20')
  assert.equal(top.items.length, 19)
  assert.equal(top.next, null)
  const gap = await read('&rank_from=401&rank_to=450')
  assert.equal(gap.archived_count, 949)
  assert.equal(gap.range_count, 0)
  assert.deepEqual(gap.items, [])
  assert.equal(gap.next, null)
  const missing = await read('&rank_from=200&rank_to=201')
  assert.equal(missing.items[0].gallery_url, null)
  assert.deepEqual(missing.items[1], {
    rank: 201,
    gallery_id: 201,
    gallery_name: 'ID 201',
    points: 799,
    gallery_url: null,
  })
  assert.equal(plans.length, 4)
})

test('名次、类型和原文标签组合后翻页，跨过整段缺页也不丢失原始条件', async t => {
  const { db, plans } = setup(t)
  t.mock.timers.tick(86400000)
  db.exec(`
    DELETE FROM toplist_items_2026 WHERE list_date='${date}' AND period_type='day' AND rank BETWEEN 401 AND 450;
    UPDATE galleries SET gallery_type=' Manga ', tags='a:test, l:chinese , a:other', tags_zh='l:中文';
    UPDATE galleries SET tags='l:chinese text' WHERE gallery_id=399;
    UPDATE galleries SET gallery_type='Art' WHERE gallery_id=452;
  `)
  const params = new URLSearchParams({
    list_date: date,
    period_type: 'day',
    rank_from: '398',
    rank_to: '453',
    gallery_type: ' Manga ',
    tag: ' l:chinese ',
    limit: '1',
  })
  let url = 'https://example.org/api/v1/toplist?' + params
  const ranks = []
  while (url) {
    const result = await (await getToplist(new Request(url))).json()
    assert.equal(result.archived_count, 950)
    assert.equal(result.range_count, 6)
    assert.equal(result.matched_count, 4)
    assert.equal(result.items.length, 1)
    ranks.push(result.items[0].rank)
    assert.ok(ranks.length <= 4)
    url = result.next
    if (url) {
      const next = new URL(url)
      assert.equal(next.origin, 'https://ehentai-toplist-archive.com')
      assert.equal(next.pathname, '/api/v1/toplist')
      params.set('page', String(ranks.length + 1))
      params.set('gallery_type', 'Manga')
      params.set('tag', 'l:chinese')
      assert.deepEqual([...next.searchParams], [...params])
    }
  }
  assert.deepEqual(ranks, [398, 400, 451, 453])
  assert.equal(plans.length, 4)
  for (const [name, value] of [
    ['tag', 'l:中文'],
    ['tag', 'l:Chinese'],
    ['gallery_type', 'manga'],
    ['page', '5'],
  ]) {
    const query = new URLSearchParams(params)
    query.delete('page')
    query.set(name, value)
    const result = await (await getToplist(new Request('https://example.org/api/v1/toplist?' + query))).json()
    assert.deepEqual(result.items, [])
    assert.equal(result.matched_count, name === 'page' ? 4 : 0)
    assert.equal(result.next, null)
  }
})

test('译文按原文顺序核对前缀，独立保留三种逗号，不把前缀冲突当作可靠边界', () => {
  const originals = ['l:chinese', 'p:wake up girls', 'a:artist']
  for (const label of ['Wake Up, Girls!', '名字,别名', '名字，别名']) {
    const value = 'p:' + label
    const tags = translatedTags(originals, 'l:中文, ' + value + ', a:artist')
    assert.deepEqual(tags, ['l:中文', value, 'a:artist'])
    assert.deepEqual(parseTag(value), { namespace: 'parody', label })
    assert.deepEqual(searchTags(tags, label.toLowerCase()), [value])
  }
  assert.equal(translatedTags(originals, 'l:中文, p:甲, p:乙, a:画师'), null)
  assert.equal(translatedTags(originals, 'l:中文, a:画师, p:作品'), null)
})

test('完整标签数组直接投影到 18 个公开字段，原始整榜查询只带当前且同步成功的图片尺寸', async t => {
  const { db } = setupToplistDb(t)
  db.exec(exampleBoard)
  const read = async () => (await queryToplistItems('2026-12-24', 'day'))[0]
  const row = await read()
  assert.equal(row.tags_zh, 'l:中文, p:Wake Up, Girls!')
  const tags = ['l:chinese', 'p:wake up girls']
  const zh = ['l:中文', 'p:Wake Up, Girls!']
  assert.deepEqual(translatedTags(tags, row.tags_zh), zh)
  const item = fullItem({ ...row, private_column: 'ignored' }, tags, zh)
  assert.equal(Object.keys(item).length, 18)
  assert.equal(Object.keys(compactItem(row)).length, 5)
  assert.deepEqual(item.tags, tags)
  assert.deepEqual(item.tags_zh, zh)
  assert.deepEqual([item.preview_width, item.preview_height], [250, 340])
  db.exec("UPDATE gallery_preview_assets SET sync_status='failed'")
  assert.equal((await read()).preview_width, null)
  db.exec("UPDATE gallery_preview_assets SET sync_status='synced', source_url='https://ehgt.org/old.webp'")
  assert.equal((await read()).preview_height, null)
})

const board = '?list_date=2026-12-24&period_type=day'
const zhBoard = board + '&locale=zh'
const commaTag = 'p%3AWake%20Up%2C%20Girls%21'
const twoTags = commaTag + ',l%3A%E4%B8%AD%E6%96%87'
const combined = zhBoard + '&gallery_type=Manga,Doujinshi&tag=' + twoTags + '&tag_mode=or&view=full&limit=1'

async function readApi(query, options = false) {
  const path = options ? TOPLIST_OPTIONS_PATH : TOPLIST_API_PATH
  const request = new Request(new URL(query, 'https://example.org' + path))
  const response = await (options ? getOptions : getToplist)(request)
  assert.equal(response.status, 200, request.url)
  return response.json()
}

test('从完整中文候选到双数组组合查询，逐页按原名次读完，切换视图不改变结果', async t => {
  const { db } = setupToplistDb(t)
  db.exec(exampleBoard)
  const candidates = await readApi(zhBoard + '&tag_search=Wake%20Up%2C', true)
  const value = 'p:Wake Up, Girls!'
  assert.deepEqual(candidates.tags, [{ value, namespace: 'parody', label: 'Wake Up, Girls!' }])
  assert.deepEqual(candidates.gallery_types, ['Doujinshi', 'Manga'])
  assert.deepEqual(
    [candidates.archived_count, candidates.type_count, candidates.tag_count, candidates.matched_tag_count],
    [4, 2, 3, 1],
  )
  assert.equal(candidates.next, null)
  const tag = encodeURIComponent(candidates.tags[0].value)
  assert.deepEqual(
    (await readApi(zhBoard + '&tag=' + tag)).items.map(item => item.rank),
    [21, 23],
  )
  for (const fragment of ['p%3AWake%20Up', 'Girls%21']) {
    const result = await readApi(zhBoard + '&tag=' + fragment)
    assert.deepEqual([result.matched_count, result.page_count, result.items, result.next], [0, 0, [], null])
  }

  for (const view of ['full', 'compact']) {
    const query = combined.replace('view=full', 'view=' + view)
    let next = query
    for (const [i, [rank, id]] of [
      [21, 101],
      [23, 103],
      [28, 108],
    ].entries()) {
      const result = await readApi(next)
      assert.deepEqual([result.archived_count, result.range_count, result.matched_count], [4, 4, 3])
      assert.deepEqual([result.page, result.page_size, result.page_count], [i + 1, 1, 3])
      assert.deepEqual(
        result.items.map(item => [item.rank, item.gallery_id]),
        [[rank, id]],
      )
      const item = result.items[0]
      assert.equal(Object.keys(item).length, view === 'full' ? 18 : 5)
      if (view === 'full' && i < 2) assert.equal(item.tags_zh[1], value)
      next = result.next
      assert.equal(next, i === 2 ? null : SITE_ORIGIN + TOPLIST_API_PATH + query + '&page=' + (i + 2))
    }
  }

  const all = await readApi(board)
  assert.deepEqual(
    all.items.map(row => row.rank),
    [21, 23, 28, 35],
  )
  assert.deepEqual(
    all.items.map(row => row.points),
    [0, null, 7, null],
  )
  assert.equal(all.items[3].gallery_name, 'ID 115')
  const range = await readApi(board + '&rank_from=21&rank_to=23')
  assert.deepEqual(
    range.items.map(item => item.rank),
    [21, 23],
  )
  assert.equal((await readApi(board + '&rank_from=22&rank_to=22')).range_count, 0)
  const pastEnd = await readApi(combined + '&page=4')
  assert.deepEqual(
    [pastEnd.matched_count, pastEnd.page_count, pastEnd.page, pastEnd.items, pastEnd.next],
    [3, 3, 4, [], null],
  )
})

test('页面和 API 按完整中文标签筛选，译名中的逗号不拆分', async t => {
  const { db } = setupToplistDb(t)
  db.exec(exampleBoard)
  const data = await queryToplistItems('2026-12-24', 'day')
  const selected = new Set(['p:Wake Up, Girls!', 'l:中文'])
  for (const [mode, expected] of [
    ['or', [101, 103, 108]],
    ['and', [101]],
  ]) {
    const filters = buildColumnFilters(selected, null, mode)
    const rows = model(data, 20, filters, 'zh').getFilteredRowModel().rows
    assert.deepEqual(
      rows.map(row => row.original.gallery_id),
      expected,
    )
    const result = await readApi(zhBoard + '&tag=' + twoTags + '&tag_mode=' + mode)
    assert.deepEqual(
      result.items.map(row => row.gallery_id),
      expected,
    )
  }
  const render = await createTableRenderer(t)
  for (const layout of ['Compact', 'Extended']) {
    const html = render(data, 20, 'zh', { layout })
    assert.equal(html.match(/title="parody:Wake Up, Girls!"/g)?.length, 2)
    assert.doesNotMatch(html, /title="other:Girls!"|title="parody:Wake Up"/)
  }
})

test('页面和 API 的 AND 要求包含所有已选标签，允许额外标签，单选与 OR 一致', async t => {
  const { db } = setupToplistDb(t)
  // 缺少译文时，中文页面和 API 都按原文完整匹配。第 5 名的重复标签不能代替缺少的 B。
  const tags = ['a:A', 'p:B', 'a:A, p:B', 'a:A, p:B, g:C', 'a:A, a:A', 'g:C', null]
  const item = db.prepare("INSERT INTO toplist_items_2026 VALUES(?,?,'2026-12-24','day',NULL)")
  const gallery = db.prepare('INSERT INTO galleries(gallery_id,tags) VALUES(?,?)')
  for (const [i, value] of tags.entries()) {
    item.run(i + 1, i + 1)
    gallery.run(i + 1, value)
  }
  const data = await queryToplistItems('2026-12-24', 'day')
  for (const [selected, mode, expected] of [
    [['a:A', 'p:B'], 'or', [1, 2, 3, 4, 5]],
    [['a:A', 'p:B'], 'and', [3, 4]],
    [['a:A', 'p:B', 'g:C'], 'and', [4]],
    [['a:A'], 'or', [1, 3, 4, 5]],
    [['a:A'], 'and', [1, 3, 4, 5]],
    [['a:A', 'p:b'], 'and', []],
    [['a:A', 'g:B'], 'and', []],
    [['a:A', 'p:missing'], 'and', []],
  ]) {
    const filters = buildColumnFilters(new Set(selected), null, mode)
    const rows = model(data, 20, filters, 'zh').getFilteredRowModel().rows
    const query = zhBoard + '&tag=' + selected.map(encodeURIComponent).join(',') + '&tag_mode=' + mode
    const result = await readApi(query)
    assert.deepEqual(
      rows.map(row => row.original.rank),
      expected,
      query,
    )
    assert.deepEqual(
      result.items.map(row => row.rank),
      expected,
      query,
    )
    assert.equal(result.matched_count, expected.length, query)
  }
})

test('前缀冲突的历史译文整行回退原文，候选、筛选、详情和页面都不使用疑似残片', async t => {
  const { db } = setupToplistDb(t)
  db.exec(exampleBoard)
  db.exec("UPDATE galleries SET tags='p:first, p:second', tags_zh='p:甲, p:乙, p:丙' WHERE gallery_id=101")
  const expected = ['p:first', 'p:second']
  const data = await queryToplistItems('2026-12-24', 'day')
  assert.deepEqual(localizedTags(data[0], 'zh'), expected)
  const options = await readApi(zhBoard + '&tag_search=p%3A', true)
  assert.deepEqual(
    options.tags.map(tag => tag.value),
    ['p:Wake Up, Girls!', ...expected],
  )
  const result = await readApi(zhBoard + '&tag=p%3Afirst&view=full')
  assert.equal(result.items.length, 1)
  assert.deepEqual(result.items[0].tags_zh, expected)
  assert.equal((await readApi(zhBoard + '&tag=p%3A%E4%B9%99')).matched_count, 0)
})

test('候选搜索只过滤标签，每页都返回完整类型，末页、无匹配和空榜使用不同计数', async t => {
  const { db } = setupToplistDb(t)
  db.exec(exampleBoard)
  const first = await readApi(zhBoard + '&tag_search=L%3A&limit=1', true)
  const second = await readApi(first.next, true)
  assert.deepEqual(
    [first, second].map(page => page.tags[0].value),
    ['l:中文', 'l:日语'],
  )
  for (const page of [first, second]) {
    assert.deepEqual([page.tag_count, page.matched_tag_count, page.page_count], [3, 2, 2])
    assert.deepEqual(page.gallery_types, ['Doujinshi', 'Manga'])
  }
  assert.equal(second.next, null)
  const none = await readApi(zhBoard + '&tag_search=absent', true)
  assert.deepEqual(
    [none.archived_count, none.type_count, none.matched_tag_count, none.page_count, none.tags, none.next],
    [4, 2, 0, 0, [], null],
  )
  const pastEnd = await readApi(zhBoard + '&page=2', true)
  assert.deepEqual(
    [pastEnd.tag_count, pastEnd.matched_tag_count, pastEnd.page_count, pastEnd.tags, pastEnd.next],
    [3, 3, 1, [], null],
  )
  const empty = await readApi('', true)
  assert.deepEqual(
    [empty.list_date, empty.archive.latest_date, empty.period_type, empty.locale],
    ['2026-12-26', '2026-12-26', 'day', 'en'],
  )
  assert.deepEqual(
    [
      empty.archived_count,
      empty.type_count,
      empty.tag_count,
      empty.page_count,
      empty.gallery_types,
      empty.tags,
      empty.next,
    ],
    [0, 0, 0, 0, [], [], null],
  )
})

test('D1 译名中的中英文逗号、加号、&、字面 %2C 和缺译回退均能从候选精确查询', async t => {
  const { db } = setupToplistDb(t)
  db.exec(exampleBoard)
  const originals = ['p:first', 'p:second', 'x:same', 'f:same', 'a:fallback']
  const translated = ['p:甲,乙', 'p:丙，丁', 'x:A+B & %2C', 'f:A+B & %2C', 'a:fallback']
  db.prepare('UPDATE galleries SET tags=?, tags_zh=?, gallery_type=? WHERE gallery_id IN (101,103)').run(
    originals.join(', '),
    translated.join(', '),
    'Art,CG',
  )
  db.exec('UPDATE galleries SET tags_zh = NULL WHERE gallery_id=108')
  const result = await readApi(zhBoard, true)
  assert.deepEqual(
    result.tags.map(item => item.value),
    [...translated, 'l:chinese'].sort(),
  )
  assert.deepEqual(result.gallery_types, ['Art,CG', 'Manga'])
  for (const value of translated) {
    const suffix = '&gallery_type=Art%2CCG,Manga&tag=' + encodeURIComponent(value) + '&view=full&limit=1'
    const first = await readApi(zhBoard + suffix)
    assert.equal(first.next, SITE_ORIGIN + TOPLIST_API_PATH + zhBoard + suffix + '&page=2')
    const second = await readApi(first.next)
    assert.deepEqual([first.items[0].rank, second.items[0].rank], [21, 23])
    assert.deepEqual(second.items[0].tags, originals)
    assert.deepEqual(second.items[0].tags_zh, translated)
    assert.equal(second.next, null)
  }
  assert.equal((await readApi(zhBoard + '&tag=l%3Achinese')).items[0].rank, 28)
  assert.equal((await readApi(board + '&tag=p%3Afirst')).matched_count, 2)
  assert.equal((await readApi(zhBoard + '&tag=p%3Afirst')).matched_count, 0)
})

test('失效链接各自返回 null，缺详情保留原名次，上传者编码独立于画廊，保留日期精度和零评分', async t => {
  const { db } = setupToplistDb(t)
  db.exec(exampleBoard)
  db.exec(`
    UPDATE galleries SET gallery_url='https://e-hentai.org/g/999/bad/', uploader=' 名字 A+/#%? ',
      published_time='2026-12-12', rating=0 WHERE gallery_id=101;
    UPDATE galleries SET uploader='(Disowned)', rating=6, preview_url='https://invalid.example/a',
      torrents_url='https://e-hentai.org/gallerytorrents.php?gid=101&t=abcd' WHERE gallery_id=103;
    UPDATE galleries SET uploader='..',gallery_name='  ' WHERE gallery_id=108;
  `)
  const {
    items: [a, b, c, missing],
  } = await readApi(board + '&view=full')
  assert.deepEqual([a.gallery_url, a.exhentai_url, a.rating, a.published_time], [null, null, 0, '2026-12-12'])
  assert.equal(a.torrents_url, 'https://e-hentai.org/gallerytorrents.php?gid=101&t=abcd')
  assert.equal(a.uploader_url, 'https://e-hentai.org/uploader/' + encodeURIComponent('名字 A+/#%?'))
  assert.deepEqual([a.preview_url, a.preview_width, a.preview_height], ['https://ehgt.org/example.webp', 250, 340])
  assert.deepEqual(
    [b.rating, b.uploader, b.uploader_url, b.torrents_url, b.preview_url, b.preview_width],
    Array(6).fill(null),
  )
  assert.equal(b.exhentai_url, 'https://exhentai.org/g/103/bb/')
  assert.deepEqual([c.gallery_name, c.uploader, c.uploader_url], ['ID 108', '..', null])
  assert.equal(Object.keys(missing).length, 18)
  assert.deepEqual([missing.rank, missing.gallery_name, missing.tags, missing.tags_zh], [35, 'ID 115', [], []])
  assert.deepEqual([missing.rating, missing.points, missing.preview_url, missing.gallery_type], Array(4).fill(null))
})

function rows(size) {
  return Array.from({ length: size }, (_, i) => ({
    rank: i + 1,
    gallery_id: i + 1,
    gallery_name: 'Title ' + (i + 1),
    tags: !i ? null : i <= 37 ? 'a:selected, b:other' : 'b:other',
    gallery_type: !i ? null : i <= 37 ? 'Art' : 'Other',
    points: i === 0 ? null : i - 1,
    gallery_url: `https://e-hentai.org/g/${i + 1}/abcd/`,
    preview_url: `https://ehgt.org/${i + 1}.webp`,
  }))
}

// 使用和 DataTable 相同的 TanStack 过滤和分页模型，覆盖四种页长与末页筛选。
function model(data, pageSize, filters = [], locale = 'en') {
  const table = createTable({
    data,
    columns: [
      { id: 'tags', accessorFn: row => localizedTags(row, locale), filterFn: filterTags },
      { accessorKey: 'gallery_type', filterFn: filterType },
    ],
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    state: { pagination: { pageIndex: 0, pageSize }, columnFilters: filters },
    onStateChange: updater => table.setOptions(old => ({ ...old, state: updater(old.state) })),
  })
  return table
}

test('少量页码全部显示，长榜首尾和中间页均保留九个位置', () => {
  assert.deepEqual(getPageItems(1, 1), [1])
  assert.deepEqual(getPageItems(2, 2), [1, 2])
  assert.deepEqual(getPageItems(5, 9), [1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.deepEqual(getPageItems(1, 100), [1, 2, 3, 4, 5, 6, 7, 'after', 100])
  assert.deepEqual(getPageItems(5, 10), [1, 2, 3, 4, 5, 6, 7, 'after', 10])
  assert.deepEqual(getPageItems(6, 10), [1, 'before', 4, 5, 6, 7, 8, 9, 10])
  assert.deepEqual(getPageItems(25, 50), [1, 'before', 23, 24, 25, 26, 27, 'after', 50])
  assert.deepEqual(getPageItems(50, 50), [1, 'before', 44, 45, 46, 47, 48, 49, 50])
})

test('页码只接受范围内的十进制整数，筛选后按新的总页数校验', async () => {
  const table = model(rows(1000), 20)
  const parse = value => parsePageInput(value, table.getPageCount())
  for (const input of ['', ' ', 'abc', '1.5', '2.0', '1e1', '0x10', '12x', '-1', '0', '51']) {
    assert.equal(parse(input), null, input)
  }
  assert.equal(parse('1'), 1)
  assert.equal(parse('25'), 25)
  assert.equal(parse('50'), 50)
  table.setColumnFilters(buildColumnFilters(null, new Set(['Art']), 'or'))
  assert.equal(parse('50'), null)
  assert.equal(parse('2'), 2)
  await Promise.resolve()
  table.lastPage()
  const last = table.getRowModel().rows
  assert.equal(last.length, 17)
  assert.deepEqual([last[0].original.rank, last.at(-1).original.rank], [22, 38])
})

test('仅无有效偏好时默认每页 20 条，旧 Cookie 和部分本地偏好保留每页 10 条及列设置', () => {
  assert.equal(deserializeTablePreferences(undefined).pageSize, 20)
  for (const pageSize of [0, -1, 25, 10.5, '10']) assert.equal(normalizeTablePreferences({ pageSize }).pageSize, 20)
  const saved = {
    ...defaultTablePreferences,
    pageSize: 10,
    columnSizing: { rank: 90 },
    columnVisibility: { ...defaultTablePreferences.columnVisibility, preview_url: false },
  }
  const initial = deserializeTablePreferences(serializeTablePreferences(saved))
  assert.deepEqual(initial, saved)
  assert.deepEqual(normalizeTablePreferences(undefined, initial), saved)
  assert.deepEqual(normalizeTablePreferences({ pageSize: 50 }, initial), { ...saved, pageSize: 50 })
})

test('布局菜单顺序与画稿一致，旧偏好和无效布局回退到 Archive，合法布局可往返 Cookie', () => {
  assert.deepEqual(TABLE_LAYOUTS, ['Archive', 'Minimal', 'Minimal+', 'Compact', 'Extended', 'Thumbnail'])
  for (const layout of [undefined, null, '', 'unknown', ['Compact']]) {
    assert.equal(normalizeTablePreferences({ layout }).layout, 'Archive')
  }
  for (const layout of TABLE_LAYOUTS) {
    const saved = { ...defaultTablePreferences, layout }
    assert.deepEqual(deserializeTablePreferences(serializeTablePreferences(saved)), saved)
  }
})

// 分别记录两份存储的实际读写，避免只检查内存状态而漏掉筛选时的重复写入。
function mockTableStorage(t, saved = null) {
  const storage = {
    getItem: t.mock.fn(() => saved),
    setItem: t.mock.fn(),
  }
  const setCookie = t.mock.fn()
  const browser = { localStorage: storage, document: Object.defineProperty({}, 'cookie', { set: setCookie }) }
  for (const [name, value] of Object.entries(browser)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    })
  }

  function checkCookie(expected) {
    const [cookie] = setCookie.mock.calls.at(-1).arguments
    const [name, encoded] = cookie.split(';')[0].split('=')
    assert.equal(name, 'data-table-preferences')
    assert.deepEqual(JSON.parse(decodeURIComponent(encoded)), expected)
  }

  return {
    storage,
    setCookie,
    checkCookie,
    checkPreferences(expected) {
      const [key, value] = storage.setItem.mock.calls.at(-1).arguments
      assert.equal(key, 'data-table-store')
      assert.deepEqual(JSON.parse(value), { state: expected, version: 0 })
      checkCookie(expected)
    },
  }
}

test('服务端请求独立使用 Cookie，首屏不读取本地记录，两者都缺失时默认 20 条', async t => {
  const { storage, checkPreferences } = mockTableStorage(t)
  const initial = deserializeTablePreferences(serializeTablePreferences({ layout: 'Compact', pageSize: 10 }))
  const first = createTableStore(initial)
  const second = createTableStore(deserializeTablePreferences(undefined))
  assert.equal(first.getInitialState().layout, 'Compact')
  assert.equal(first.getState().pageSize, 10)
  assert.equal(first.getState().hasHydrated, false)
  assert.equal(second.getInitialState().layout, 'Archive')
  assert.equal(second.getState().pageSize, 20)
  assert.equal(storage.getItem.mock.callCount(), 0)
  assert.equal(storage.setItem.mock.callCount(), 0)

  await first.persist.rehydrate()
  checkPreferences(initial)
  first.getState().setPageSize(50)
  assert.equal(first.getInitialState().pageSize, 10)
  await second.persist.rehydrate()
  assert.equal(second.getState().pageSize, 20)
  assert.equal(first.getState().pageSize, 50)
  checkPreferences(defaultTablePreferences)
})

test('仅有本地偏好时保留旧页长 10 并补写 Cookie，恢复前不按默认页长清理 URL 页码', async t => {
  const { storage, checkPreferences } = mockTableStorage(t, JSON.stringify({ state: { pageSize: 10 }, version: 0 }))
  const store = createTableStore(defaultTablePreferences)
  const page = state => parsePageInput('3', Math.ceil(21 / state.pageSize))
  const readyPages = []
  store.subscribe(state => {
    if (state.hasHydrated) readyPages.push(page(state))
  })
  assert.equal(page(store.getState()), null)
  assert.equal(store.getState().hasHydrated, false)
  await store.persist.rehydrate()
  assert.deepEqual(readyPages, [3])
  assert.deepEqual(storage.getItem.mock.calls[0].arguments, ['data-table-store'])
  checkPreferences({ ...defaultTablePreferences, pageSize: 10 })
})

test('只用有效的本地字段和列设置覆盖 Cookie，忽略旧记录中的临时筛选和页码', async t => {
  const initial = normalizeTablePreferences({
    layout: 'Compact',
    pageSize: 10,
    columnSizing: { rank: 90, tags: 200 },
    columnVisibility: { preview_url: false, gallery_type: true },
    tagFilterMode: 'and',
    preserveTagSelection: true,
    useExhentaiGalleryLinks: true,
  })
  const state = {
    layout: 'bad',
    pageSize: 50,
    columnSizing: { rank: -1, gallery_name: 240, tags: 'wrong' },
    columnVisibility: { preview_url: 'true', points: true },
    tagFilterMode: null,
    preserveTypeSelection: true,
    useExhentaiGalleryLinks: false,
    tagSelectionIntent: ['a:test'],
    typeSelectionIntent: ['Art'],
    page: 3,
    quickType: 'Other',
  }
  const { checkPreferences } = mockTableStorage(t, JSON.stringify({ state, version: 0 }))
  const store = createTableStore(initial)
  await store.persist.rehydrate()
  assert.equal(store.getState().tagSelectionIntent, null)
  assert.equal(store.getState().typeSelectionIntent, null)
  checkPreferences({
    ...initial,
    pageSize: 50,
    columnSizing: { ...initial.columnSizing, gallery_name: 240 },
    columnVisibility: { ...initial.columnVisibility, points: true },
    preserveTypeSelection: true,
    useExhentaiGalleryLinks: false,
  })
})

test('本地存储被禁用时仍能完成表格初始化，沿用 Cookie 并允许会话内修改', async t => {
  const { checkCookie } = mockTableStorage(t)
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      throw new DOMException('Storage disabled', 'SecurityError')
    },
  })
  const store = createTableStore(normalizeTablePreferences({ pageSize: 10 }))
  await store.persist.rehydrate()
  assert.equal(store.getState().hasHydrated, true)
  assert.equal(store.getState().pageSize, 10)
  store.getState().setPageSize(100)
  assert.equal(store.getState().pageSize, 100)
  checkCookie({ ...defaultTablePreferences, pageSize: 100 })
})

test('本地 JSON 损坏时沿用 Cookie 的 10 条，手动改为 100 条立即生效', async t => {
  const { checkPreferences } = mockTableStorage(t, '{')
  const initial = normalizeTablePreferences({ pageSize: 10 })
  const store = createTableStore(initial)
  await store.persist.rehydrate()
  assert.equal(store.getState().hasHydrated, true)
  assert.equal(store.getState().pageSize, 10)
  checkPreferences(initial)
  store.getState().setPageSize(100)
  assert.equal(store.getState().pageSize, 100)
  checkPreferences({ ...initial, pageSize: 100 })
})

test('本地写入被拒绝时仍能恢复偏好并修改页长，Cookie 写入不受影响', async t => {
  const { storage, checkCookie } = mockTableStorage(t, JSON.stringify({ state: { pageSize: 10 }, version: 0 }))
  storage.setItem.mock.mockImplementation(() => {
    throw new DOMException('Storage full', 'QuotaExceededError')
  })
  const store = createTableStore(defaultTablePreferences)
  await store.persist.rehydrate()
  assert.equal(store.getState().hasHydrated, true)
  assert.equal(store.getState().pageSize, 10)
  store.getState().setPageSize(100)
  assert.equal(store.getState().pageSize, 100)
  checkCookie({ ...defaultTablePreferences, pageSize: 100 })
})

test('本地读取和 Cookie 写入都失败时仍能操作并写入本地偏好', async t => {
  const { storage, setCookie } = mockTableStorage(t)
  const denied = () => {
    throw new DOMException('Storage disabled', 'SecurityError')
  }
  storage.getItem.mock.mockImplementation(denied)
  setCookie.mock.mockImplementation(denied)
  const store = createTableStore(normalizeTablePreferences({ pageSize: 10 }))
  await store.persist.rehydrate()
  assert.equal(store.getState().hasHydrated, true)
  assert.equal(store.getState().pageSize, 10)
  store.getState().setLayout('Extended')
  assert.equal(store.getState().layout, 'Extended')
  assert.equal(JSON.parse(storage.setItem.mock.calls.at(-1).arguments[1]).state.layout, 'Extended')
})

test('八项表格偏好写入两份存储，跨榜筛选只留在内存，关闭保留时清除', async t => {
  const { storage, setCookie, checkPreferences } = mockTableStorage(t)
  const store = createTableStore(defaultTablePreferences)
  await store.persist.rehydrate()
  const actions = store.getState()
  actions.setPreserveTagSelection(true)
  actions.setPreserveTypeSelection(true)
  actions.setTagSelectionIntent(['a:selected'], 'en')
  actions.setTypeSelectionIntent([])
  assert.deepEqual(store.getState().tagSelectionIntent, ['a:selected'])
  assert.deepEqual(store.getState().typeSelectionIntent, [])
  assert.equal(storage.setItem.mock.callCount(), 3)
  assert.equal(setCookie.mock.callCount(), 3)

  actions.setLayout('Thumbnail')
  actions.setPageSize(50)
  actions.setColumnSizing({ rank: 90 })
  actions.setColumnSizing(old => ({ ...old, tags: 280 }))
  actions.setColumnVisibility(old => ({ ...old, preview_url: false }))
  actions.setTagFilterMode('and')
  actions.setUseExhentaiGalleryLinks(true)
  checkPreferences({
    layout: 'Thumbnail',
    pageSize: 50,
    columnSizing: { rank: 90, tags: 280 },
    columnVisibility: { ...defaultTablePreferences.columnVisibility, preview_url: false },
    tagFilterMode: 'and',
    useExhentaiGalleryLinks: true,
    preserveTagSelection: true,
    preserveTypeSelection: true,
  })
  actions.setPreserveTagSelection(false)
  actions.setPreserveTypeSelection(false)
  assert.equal(store.getState().tagSelectionIntent, null)
  assert.equal(store.getState().tagSelectionIntentLocale, null)
  assert.equal(store.getState().typeSelectionIntent, null)
})

test('按筛选结果分页，历史、部分榜和空榜没有固定页数，切换页长偏好可恢复', async t => {
  for (const [length, counts] of [
    [1000, [100, 50, 20, 10]],
    [200, [20, 10, 4, 2]],
    [237, [24, 12, 5, 3]],
    [37, [4, 2, 1, 1]],
    [0, [0, 0, 0, 0]],
  ]) {
    for (const [i, pageSize] of [10, 20, 50, 100].entries()) {
      const saved = serializeTablePreferences({ ...defaultTablePreferences, pageSize })
      const table = model(rows(length), deserializeTablePreferences(saved).pageSize)
      assert.equal(table.getPageCount(), counts[i])
      if (!length) continue
      await Promise.resolve()
      table.lastPage()
      const last = table.getRowModel().rows
      assert.equal(last[0].original.rank, (counts[i] - 1) * pageSize + 1)
      assert.equal(last.at(-1).original.rank, length)
      if (length === 1000) {
        const start = performance.now()
        table.setColumnFilters(buildColumnFilters(new Set(['a:selected']), null, 'or'))
        assert.equal(table.getFilteredRowModel().rows.length, 37)
        await Promise.resolve()
        assert.equal(table.getState().pagination.pageIndex, 0)
        assert.equal(table.getPageCount(), Math.ceil(37 / pageSize))
        assert.equal(table.getRowModel().rows[0].original.rank, 2)
        t.diagnostic(`filter 1000 -> 37 (page size ${pageSize}) ${(performance.now() - start).toFixed(2)} ms`)
      }
    }
  }
})

test('默认全选不排除空标签或空类型，保留跨榜选择、主动清空和 OR/AND 语义', () => {
  const data = rows(1000)
  const selected = (tags = null, types = null, mode = 'or', items = data) =>
    model(items, 10, buildColumnFilters(tags, types, mode)).getFilteredRowModel().rows
  assert.equal(selected().length, 1000)
  assert.equal(
    selected(
      null,
      null,
      'and',
      data.map(r => ({ ...r, tags: null, gallery_type: null })),
    ).length,
    1000,
  )
  assert.equal(selected(new Set()).length, 0)
  assert.equal(selected(new Set(), null, 'and').length, 0)
  assert.equal(selected(null, new Set()).length, 0)
  assert.equal(selected(new Set(['missing'])).length, 0)
  assert.equal(selected(new Set(['missing', 'a:selected'])).length, 37)
  assert.equal(selected(new Set(['missing', 'a:selected']), null, 'and').length, 0)
  assert.equal(selected(null, new Set(['Art'])).length, 37)
  assert.equal(selected(new Set(['a:selected']), new Set(['Other'])).length, 0)
  assert.equal(selected(new Set(['b:other']), null, 'and').length, 999)
  assert.equal(selected(new Set(['b:other', 'a:selected']), null, 'and').length, 37)
})

test('全部标签模式下，页面默认全选不启用标签过滤，保留无标签的首行和全部 1,000 条', async t => {
  const render = await createTableRenderer(t)
  const html = render(rows(1000), 10, 'en', { tagFilterMode: 'and' })
  assert.match(html, />Title 1</)
  assert.match(html, /1,000 total/)
  assert.match(html, /Page 1 of 100/)
  assert.doesNotMatch(html, /[\d,]+ matched/)
})

test('任一标签和全部标签在默认全选时都不高亮', async t => {
  const render = await createTableRenderer(t)
  for (const tagFilterMode of ['or', 'and']) {
    for (const layout of ['Archive', 'Compact', 'Extended']) {
      const html = render(rows(2), 10, 'en', { layout, tagFilterMode })
      if (layout === 'Archive') {
        assert.match(html, />a:selected, b:other</)
      } else {
        assert.match(html, /title="artist:selected"/)
        assert.doesNotMatch(html, /title="artist:selected"[^>]*bg-primary/)
      }
    }
  }
})

async function createTableRenderer(t) {
  // tsx 在 Node 中将 next/image 的 CommonJS 默认导出多包了一层。仅在测试加载时解包。
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== 'next/image') return next(specifier, context)
      const { url } = next(specifier, context)
      return {
        url:
          'data:text/javascript,'
          + encodeURIComponent(
            `import Image from "${url}"; export default Image.default ?? Image; export const getImageProps = Image.getImageProps`,
          ),
        shortCircuit: true,
      }
    },
  })
  t.after(() => hooks.deregister())
  const { DataTable } = await import('../src/components/data-table.tsx')
  const originalMode = process.env.NODE_ENV
  process.env.NODE_ENV = 'test'
  const original = globalThis.React
  globalThis.React = React
  t.after(() => {
    if (originalMode === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalMode
    if (original === undefined) delete globalThis.React
    else globalThis.React = original
  })
  return (items, pageSize = defaultTablePreferences.pageSize, locale = 'en', preferences = {}, query = '') => {
    const params = new URLSearchParams(query)
    return renderToStaticMarkup(
      React.createElement(
        NextIntlClientProvider,
        { locale, messages: locale === 'zh' ? zhMessages : messages, timeZone: 'UTC' },
        React.createElement(
          SearchParamsContext.Provider,
          { value: params },
          React.createElement(
            TableStoreProvider,
            {
              initialPreferences: {
                ...defaultTablePreferences,
                pageSize,
                columnVisibility: { ...defaultTablePreferences.columnVisibility, points: true },
                ...preferences,
              },
            },
            React.createElement(DataTable, {
              data: items,
              listParams: { dateParam: params.get('date'), periodTypeParam: params.get('period_type') },
            }),
          ),
        ),
      ),
    )
  }
}

test('跨榜返回时，旧榜单不能用自己的页数校正目标榜单的页码', () => {
  const params = new URLSearchParams('date=2026-12-11&period_type=day&page=2')
  assert.equal(getListPageParam(params, { dateParam: '2026-12-11', periodTypeParam: 'month' }), null)
  assert.equal(getListPageParam(params, { dateParam: '2026-12-10', periodTypeParam: 'day' }), null)
  assert.equal(getListPageParam(params, { dateParam: '2026-12-11', periodTypeParam: 'day' }), '2')
  assert.equal(getListPageParam(new URLSearchParams('page=3'), { dateParam: null, periodTypeParam: null }), '3')
})

test('六种布局首屏读取 URL 页码，按实际记录和保存的页长校验，非法及越界页回到首页', async t => {
  const render = await createTableRenderer(t)
  const data = rows(21)
  for (const layout of TABLE_LAYOUTS) {
    const last = render(data, 10, 'en', { layout }, 'date=2026-12-11&period_type=day&page=3')
    assert.match(last, /Page 3 of 3/)
    assert.match(last, />Title 21</)
    assert.doesNotMatch(last, />Title 20</)
    assert.match(render(data, 20, 'en', { layout }, 'page=3'), /Page 1 of 2/)
  }
  for (const page of ['0', '4', '-2', '2.5', '1e1', '']) {
    assert.match(render(data, 10, 'zh', { layout: 'Compact' }, 'page=' + page), /第 1 \/ 3 页/)
  }
  assert.match(render([], 10, 'en', {}, 'page=2'), /No archive/)
})

test('显式翻页新增历史记录，重置只移除页码，路径、榜单、重复参数及锚点不变', t => {
  const href = 'https://example.org/zh?date=2026-12-11&period_type=year&extra=a&extra=b#list'
  const entries = []
  const location = { href }
  const record = method => (_state, _title, url) => {
    location.href = url.href
    entries.push([method, url.href])
  }
  globalThis.window = { location, history: { pushState: record('push'), replaceState: record('replace') } }
  t.after(() => {
    delete globalThis.window
  })
  writePage(2, 'push')
  writePage(2, 'push')
  writePage(3, 'push')
  writePage(1, 'replace')
  writePage(1, 'replace')
  assert.deepEqual(entries, [
    ['push', href.replace('#list', '&page=2#list')],
    ['push', href.replace('#list', '&page=3#list')],
    ['replace', href],
  ])
})

test('预览停留 100 毫秒才低优先级加载本页相邻封面，离开取消，重复、缺图和无效链接跳过', async t => {
  await createTableRenderer(t)
  const { scheduleAdjacentCovers } = await import('../src/components/gallery-layouts.tsx')
  const images = []
  globalThis.window = {
    location: new URL('https://example.org/zh'),
    Image: class {
      constructor() {
        images.push(this)
      }
    },
  }
  t.after(() => {
    delete globalThis.window
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const data = rows(12)
  const visible = model(
    data.filter(item => item.rank % 2),
    4,
  ).getRowModel().rows
  const requested = new Set()
  const hover = index => scheduleAdjacentCovers(visible, visible[index].original, requested)
  const cancel = hover(0)
  t.mock.timers.tick(99)
  assert.equal(images.length, 0)
  cancel()
  t.mock.timers.tick(200)
  assert.equal(images.length, 0)

  hover(2)
  t.mock.timers.tick(100)
  assert.deepEqual(
    images.map(image => new URL(image.src, 'https://example.org').searchParams.get('url')),
    [data[2].preview_url, data[6].preview_url],
  )
  assert.ok(images.every(image => image.fetchPriority === 'low' && image.sizes === '250px' && image.srcset))
  hover(2)
  t.mock.timers.tick(100)
  hover(3)
  t.mock.timers.tick(100)
  assert.equal(images.length, 2)

  requested.clear()
  data[2].gallery_url = 'https://e-hentai.org/g/4/abcd/'
  data[6].preview_url = 'https://invalid.example/cover.webp'
  hover(2)
  t.mock.timers.tick(100)
  data[2].gallery_url = 'https://e-hentai.org/g/3/abcd/'
  data[2].preview_url = null
  data[6].preview_url = data[4].preview_url
  hover(2)
  t.mock.timers.tick(100)
  data[2].preview_url = 'https://ehgt.org/cover.svg?version=1'
  hover(2)
  t.mock.timers.tick(100)
  assert.equal(images.length, 2)
})

test('封面和隐藏列预加载只输出代理地址，跳过 Next 会直连的 SVG，API 保留原始链接', async t => {
  const render = await createTableRenderer(t)
  const data = rows(3)
  data[0].preview_url = 'https://ehgt.org/cover.svg?version=1'
  data[1].preview_url = 'https://ehgt.org/cover.webp#cover.svg'
  assert.equal(fullItem(data[0], [], []).preview_url, data[0].preview_url)
  for (const preferences of [{}, { columnVisibility: { preview_url: false } }, { layout: 'Thumbnail' }]) {
    const html = render(data, 10, 'en', preferences)
    assert.equal((html.match(/<img /g) ?? []).length, 1)
    assert.match(html, /<img [^>]*src="\/_next\/image\?url=https%3A%2F%2Fehgt.org%2F3.webp/)
    assert.doesNotMatch(html, /cover\.svg/)
  }
})

test('列表浮层显示完整元数据，保留真实零分和日期精度，分类不抢占点击', async t => {
  await createTableRenderer(t)
  const { GalleryTitle } = await import('../src/components/gallery-details.tsx')
  const item = { ...rows(2)[1], published_time: '2026-12-12', rating: 0, gallery_length: 24 }
  const markup = renderToStaticMarkup(
    React.createElement(
      NextIntlClientProvider,
      { locale: 'zh', messages: zhMessages, timeZone: 'UTC' },
      React.createElement(GalleryTitle, {
        item,
        href: item.gallery_url,
        titleClassName: 'truncate',
        preview: { side: 'left', open: true, onOpenChange: t.mock.fn() },
      }),
    ),
  )
  assert.match(markup, /<img [^>]*sizes="250px"/)
  assert.match(markup, />Art<.*>2026-12-12<.*title="0 \/ 5".*>24 页</s)
  assert.doesNotMatch(markup, /00:00|<button/)
  assert.equal(markup.match(/<a /g).length, 1)
})

test('实际表格首屏保留空字段、无链接和缺图行，积分区分 0 和未知，仅渲染当前页图片', async t => {
  const render = await createTableRenderer(t)
  const data = rows(1000)
  Object.assign(data[0], { gallery_name: 'ID 1', gallery_url: null, preview_url: null })
  Object.assign(data[2], { gallery_url: 'invalid', preview_url: 'https://invalid.example/a.jpg' })
  const markup = render(data, 10)
  t.diagnostic('10-row table HTML bytes ' + Buffer.byteLength(markup))
  assert.match(markup, /ID 1</)
  assert.match(markup, /—</)
  assert.match(markup, />0</)
  assert.doesNotMatch(markup, /invalid.example|href="invalid"|Title 11</)
  assert.equal((markup.match(/<img /g) ?? []).length, 8)
  assert.match(markup, /Page 1 of 100/)
  assert.match(markup, /1,000 total/)
  assert.match(markup, /placeholder="1–100"/)
  assert.match(markup, /<button[^>]*title="First page"[^>]*disabled/)
  assert.match(markup, /<button[^>]*title="Previous page"[^>]*disabled/)
  assert.doesNotMatch(markup, /<button[^>]*title="(Next|Last) page"[^>]*disabled/)
  assert.match(render(data, 100), /Page 1 of 10/)
  assert.match(render(data.slice(0, 200)), /Page 1 of 10/)
  assert.match(render(data.map(r => ({ ...r, tags: null, gallery_type: null }))), /Page 1 of 50/)
  const zh = render(data, undefined, 'zh')
  assert.match(zh, /共 1,000 条/)
  assert.match(zh, /第 1 \/ 50 页/)
  assert.match(zh, /跳至<input[^>]*placeholder="1–50"[^>]*>页/)
  assert.match(zh, /Title 20</)
  assert.doesNotMatch(zh, /Title 21</)
  const single = render(data.slice(0, 17))
  assert.match(single, /17 total/)
  assert.match(single, /Rows per page/)
  assert.match(single, /Page 1 of 1</)
  assert.equal(single.match(/<button[^>]*title="[^"]+ page"[^>]*disabled/g)?.length, 4)
  assert.doesNotMatch(single, /Go to page/)
  const empty = render([])
  assert.match(empty, /No archive/)
  assert.doesNotMatch(empty, /Rows per page|<nav|Go to page/)
})

test('Archive 在原位置加粗完整命中项，窄屏只折叠靠后的普通标签', async t => {
  await createTableRenderer(t)
  const { ArchiveTags } = await import('../src/components/gallery-tags.tsx')
  const tags = ['l:中文', 'p:Wake Up, Girls!', 'a:甲', 'g:乙', 'c:丙', 'o:风景', 'o:全彩']
  const render = highlightedTags =>
    renderToStaticMarkup(
      React.createElement(
        NextIntlClientProvider,
        { locale: 'zh', messages: zhMessages, timeZone: 'UTC' },
        React.createElement(ArchiveTags, { tags, highlightedTags }),
      ),
    )

  const unfiltered = render(null)
  assert.match(unfiltered, /展开其余 2 个标签/)
  assert.doesNotMatch(unfiltered, /font-semibold/)
  const html = render(new Set(['o:全彩']))
  assert.match(html, /展开其余 1 个标签/)
  const folded = html.match(/<span class="max-md:hidden">.*?<\/span>/g)
  assert.equal(folded?.length, 1)
  assert.match(folded[0], /o:风景/)
  assert.match(html, /font-semibold[^>]*>o:全彩</)
  assert.equal(html.split('<button')[0].replace(/<[^>]+>/g, ''), tags.join(', '))
  const multiple = render(new Set(['o:全彩', 'o:风景']))
  assert.doesNotMatch(multiple, /<button/)
  assert.match(multiple, /font-semibold[^>]*>o:风景<.*font-semibold[^>]*>o:全彩</)
})

test('五种固定布局只展示当前页，沿用链接校验和打开方式，缺图、缺评分及空榜均可展示', async t => {
  const render = await createTableRenderer(t)
  const data = rows(21)
  Object.assign(data[0], {
    gallery_name: 'ID 1',
    gallery_url: 'https://e-hentai.org/g/2/abcd/',
    preview_url: 'https://invalid.example/a.jpg',
    torrents_url: 'https://e-hentai.org/gallerytorrents.php?gid=2&t=abcd',
    rating: null,
  })
  Object.assign(data[1], {
    rating: 0,
    published_time: '2026-12-11 08:57',
    gallery_length: 24,
    torrents_url: 'https://e-hentai.org/gallerytorrents.php?gid=2&t=abcd',
  })
  data[2].rating = 4.51
  data[2].published_time = '2026-12-12'

  for (const layout of TABLE_LAYOUTS.slice(1)) {
    const preferences = {
      layout,
      useExhentaiGalleryLinks: true,
      columnVisibility: { preview_url: false, gallery_name: false },
    }
    const html = render(data, 10, 'en', preferences)
    assert.match(html, /ID 1</)
    assert.match(html, /Title 10</)
    assert.doesNotMatch(html, /Title 11|invalid.example|Columns|2026-12-12 00:00/)
    assert.match(html, />2026-12-11 08:57</)
    assert.match(html, />2026-12-12</)
    assert.match(html, /title="Show only Art"/)
    assert.doesNotMatch(html, /Show only —/)
    assert.match(html, /title="View torrent page"/)
    assert.match(html, /title="0 \/ 5"/)
    assert.match(html, /title="4.51 \/ 5"/)
    assert.equal((html.match(/title="[^"]+ \/ 5"/g) ?? []).length, 2)
    assert.match(html, /Page 1 \/ 3/)
    assert.match(html, /Page 1 of 3/)
    assert.match(html, /21 total/)
    assert.equal((html.match(/gallerytorrents\.php/g) ?? []).length, 1)
    const covers = layout === 'Extended' || layout === 'Thumbnail'
    assert.equal((html.match(/<img /g) ?? []).length, covers ? 9 : 0)
    assert.equal((html.match(/href="https:\/\/exhentai\.org\/g\/2\//g) ?? []).length, covers ? 2 : 1)
    if (covers) {
      assert.match(html, /No Preview/)
      assert.match(html, /<div title="Title 2"[^>]*>.*?<img [^>]*alt="Title 2"/)
    }
    if (layout.startsWith('Minimal')) assert.doesNotMatch(html, /24 pages|selected</)
    else assert.match(html, /24 pages/)

    const empty = render([], 10, 'zh', preferences)
    assert.match(empty, /当天暂无存档/)
    assert.doesNotMatch(empty, /每页|<nav|列设置/)
  }
})

test('固定布局保留缺页原排名和当期积分，上传者独立编码，缺失值不生成链接', async t => {
  const render = await createTableRenderer(t)
  const data = rows(4)
  Object.assign(data[0], { rank: 17, points: null, uploader: ' 名字 A+/#%? ' })
  Object.assign(data[1], { rank: 301, points: 0, uploader: null })
  Object.assign(data[2], { rank: 1000, points: 12345, uploader: '  ' })
  Object.assign(data[3], { rank: null, points: null, uploader: '(Disowned)' })

  for (const layout of TABLE_LAYOUTS.slice(1)) {
    const options = { layout, useExhentaiGalleryLinks: true }
    const html = render(data, 10, 'en', options)
    assert.deepEqual(html.match(/>#\d+</g), ['>#17<', '>#301<', '>#1000<'])
    assert.deepEqual(html.match(/title="Points: [^"]*"/g), ['title="Points: 0"', 'title="Points: 12345"'])
    assert.match(render(data, 10, 'zh', options), /title="积分：0">#301</)
    const uploaderLinks = html.match(/<a\b[^>]*href="[^"]+\/uploader\/[^"]*"[^>]*>.*?<\/a>/g) ?? []
    assert.equal(uploaderLinks.length, layout === 'Thumbnail' ? 0 : 1)
    if (layout !== 'Thumbnail') {
      assert.ok(uploaderLinks[0].includes('href="https://e-hentai.org/uploader/%E5%90%8D%E5%AD%97%20A%2B%2F%23%25%3F"'))
      assert.match(uploaderLinks[0], /target="_blank".*>名字 A\+\/#%\?<\/a>/)
    }
  }
})

test('固定布局标题使用原生画廊链接，Compact 和 Extended 包含标签，无效画廊仅显示内容', async t => {
  const render = await createTableRenderer(t)
  const data = rows(2)
  Object.assign(data[0], { tags: 'a:inside', torrents_url: 'https://e-hentai.org/gallerytorrents.php?gid=1&t=abcd' })
  Object.assign(data[1], { gallery_url: 'https://e-hentai.org/g/3/abcd/', tags: 'a:outside', preview_url: null })
  for (const layout of TABLE_LAYOUTS.slice(1)) {
    const html = render(data, 10, 'en', { layout })
    const links = html.match(/<a\b[^>]*>.*?<\/a>/gs) ?? []
    const title = links.find(link => link.includes('>Title 1<'))
    assert.ok(title)
    assert.match(title, /href="https:\/\/e-hentai\.org\/g\/1\/abcd\/"/)
    assert.match(title, /target="_blank"/)
    assert.match(title, /\svisited:text-\[#696969\]/)
    assert.match(title, /\sdark:visited:text-\[#a3a3a3\]/)
    assert.doesNotMatch(title, /gallerytorrents|<img |<a\b.*<a\b/s)
    assert.doesNotMatch(links.join(''), /Title 2|>outside</)
    assert.match(html, />Title 2</)
    if (layout === 'Compact' || layout === 'Extended') {
      assert.match(title, />inside</)
      assert.match(html, />outside</)
    }
  }
})

test('Compact 默认显示前 12 个标签，Extended 保留分组，两者提示完整前缀、中文译文和缺译回退', async t => {
  const render = await createTableRenderer(t)
  const data = rows(2)
  data[0].tags_zh = ['l:日语', 'a:甲', 'loc:江户', 'a:乙', ...Array.from({ length: 9 }, (_, n) => 'o:标签' + n)].join(
    ', ',
  )
  data[1].tags = 'artist:author, unknown:test:value, no prefix'
  const compact = render(data, 20, 'zh', { layout: 'Compact' })
  assert.match(compact, />标签7</)
  assert.doesNotMatch(compact, /标签8/)
  assert.match(compact, /title="artist:甲"[^>]*opacity-75/)
  const extended = render(data, 20, 'zh', { layout: 'Extended' })
  assert.doesNotMatch(extended, /title="artist:甲"[^>]*opacity-/)
  for (const html of [compact, extended]) {
    assert.match(html, /title="artist:甲"/)
    assert.match(html, /title="artist:author"/)
    assert.match(html, /title="unknown:test:value"/)
    assert.match(html, /title="other:no prefix"/)
  }
  assert.match(extended, />标签8</)
  assert.match(extended, /画师.*>甲<.*>乙<.*地点.*>江户</)
  assert.match(extended, />author<.*unknown.*>test:value<.*>no prefix</)
})

test('OR 和 AND 命中同一画廊时，Compact 稳定置顶完整标签，Extended 在原分组内高亮', async t => {
  await createTableRenderer(t)
  const { CompactTags, ExtendedTags } = await import('../src/components/gallery-tags.tsx')
  const tags = ['l:日语', 'g:甲', ...Array.from({ length: 10 }, (_, i) => 'o:标签' + i), 'a:甲', 'a:乙'].join(', ')
  const highlightedTags = new Set(['a:乙', 'a:甲'])
  const data = [{ ...rows(1)[0], tags }]
  const render = (component, mode) => {
    const filtered = model(data, 10, buildColumnFilters(highlightedTags, null, mode)).getRowModel().rows
    assert.equal(filtered.length, 1)
    return renderToStaticMarkup(
      React.createElement(
        NextIntlClientProvider,
        { locale: 'zh', messages: zhMessages, timeZone: 'UTC' },
        React.createElement(component, { tags: filtered[0].getValue('tags'), highlightedTags }),
      ),
    )
  }
  const compact = render(CompactTags, 'or')
  assert.equal(render(CompactTags, 'and'), compact)
  assert.equal(compact.match(/<span /g).length, 12)
  assert.match(compact, /artist:甲.*artist:乙.*language:日语.*group:甲.*other:标签7/)
  assert.doesNotMatch(compact, /标签8|标签9/)
  assert.doesNotMatch(compact, /<div[^>]*opacity-/)
  assert.match(compact, /title="group:甲"[^>]*opacity-75/)
  const extended = render(ExtendedTags, 'or')
  assert.equal(render(ExtendedTags, 'and'), extended)
  assert.match(extended, /语言.*社团.*其他.*标签9.*画师.*artist:甲.*artist:乙/)
  assert.doesNotMatch(extended, /opacity-/)
  for (const html of [compact, extended]) {
    assert.equal(html.match(/title="artist:[甲乙]"[^>]*bg-primary\b/g)?.length, 2)
    assert.doesNotMatch(html, /title="artist:[甲乙]"[^>]*opacity-/)
    assert.doesNotMatch(html, /title="group:甲"[^>]*bg-primary/)
  }
})
