import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import React from 'react'

import { TOPLIST_PERIOD_TYPES } from '@ehentai-toplist-archive/db'
import { createTable, getCoreRowModel, getFilteredRowModel, getPaginationRowModel } from '@tanstack/react-table'
import { NextIntlClientProvider } from 'next-intl'
import { renderToStaticMarkup } from 'react-dom/server'

import { migrateToplist } from '../../../packages/db/sql/migrate-toplist.mjs'
import { GET } from '../src/app/api/data/route.ts'
import { buildColumnFilters, filterTags, filterType } from '../src/lib/table-filters.ts'
import {
  defaultTablePreferences,
  deserializeTablePreferences,
  serializeTablePreferences,
} from '../src/lib/table-preferences.ts'
import { queryToplistItems } from '../src/lib/toplist-data.ts'

const date = '2026-06-15'
const messages = JSON.parse(readFileSync(new URL('../messages/en.json', import.meta.url), 'utf8'))

// 在实际查询执行前记录同一 SQL 和参数的查询计划，避免手写简化 SQL 掩盖额外的排序。
function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(date + 'T12:00:00Z') })
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`CREATE TABLE toplist_items_2026(gallery_id INTEGER, rank INTEGER, list_date TEXT, period_type TEXT, points INTEGER,
    PRIMARY KEY(gallery_id,rank,list_date,period_type));
    CREATE INDEX list_date_idx_2026 ON toplist_items_2026(list_date);
    CREATE TABLE galleries (gallery_id INTEGER PRIMARY KEY, gallery_name TEXT, gallery_type TEXT, tags TEXT, tags_zh TEXT,
      published_time TEXT, uploader TEXT, gallery_length INTEGER, points INTEGER, rating REAL,
      torrents_url TEXT, preview_url TEXT, gallery_url TEXT, updated_at TEXT);
    ${readFileSync(new URL('../../../packages/db/sql/create-gallery-preview-assets-table.sql', import.meta.url), 'utf8')}`)
  const insert = db.prepare('INSERT INTO toplist_items_2026 VALUES(?,?,?,?,?)')
  const gallery = db.prepare(
    'INSERT INTO galleries(gallery_id,gallery_name,points,gallery_type,tags,preview_url,gallery_url) VALUES(?,?,999999,?,?,?,?)',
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
  const plans = []
  const context = Symbol.for('__cloudflare-context__')
  const previous = globalThis[context]
  globalThis[context] = {
    env: {
      DB: {
        prepare(sql) {
          return {
            bind: (...params) => ({
              raw: () => {
                plans.push(
                  db
                    .prepare('EXPLAIN QUERY PLAN ' + sql)
                    .all(...params)
                    .map(r => r.detail),
                )
                return db
                  .prepare(sql)
                  .all(...params)
                  .map(Object.values)
              },
            }),
          }
        },
      },
    },
  }
  t.after(() => {
    if (previous === undefined) delete globalThis[context]
    else globalThis[context] = previous
  })
  return { db, plans }
}

test('页面与 API 四榜各 1,000 行，联合索引按榜单顺序读取，移除旧索引不改变查询结果', async t => {
  const { db, plans } = setup(t)
  const request = period => GET(new Request(`https://example.org/api/data?list_date=${date}&period_type=${period}`))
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
        items.map(r => [r.rank, r.gallery_id, r.points]),
        Array.from({ length: 1000 }, (_, n) => [n + 1, n + 1, 1000 * (i + 1) - n - 1]),
      )
      const missing = items[200]
      assert.equal(missing.gallery_name, 'ID 201')
      assert.equal(missing.gallery_url, null)
      assert.equal(missing.preview_url, null)
      assert.equal(items[0].tags, null)
      assert.equal(items[1].gallery_type, null)
      const response = await request(period)
      assert.equal(response.status, 200)
      const body = await response.text()
      assert.deepEqual(JSON.parse(body), items)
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
  db.exec("INSERT INTO galleries(gallery_id, gallery_name,points) VALUES(201,'Restored',-1)")
  assert.equal((await queryToplistItems(date, 'day'))[200].gallery_name, 'Restored')
  db.exec("DELETE FROM toplist_items_2026 WHERE period_type='day' AND rank=5 AND list_date='2026-06-15'")
  assert.equal((await queryToplistItems(date, 'day'))[4].rank, 6)
  const old = await queryToplistItems('2026-06-14', 'day')
  assert.equal(old.length, 200)
  assert.ok(old.every(row => row.points === null))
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
function model(data, pageSize, filters = []) {
  const table = createTable({
    data,
    columns: [
      { accessorKey: 'tags', filterFn: filterTags },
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
  assert.equal(selected(null, new Set()).length, 0)
  assert.equal(selected(new Set(['missing'])).length, 0)
  assert.equal(selected(new Set(['missing', 'a:selected'])).length, 37)
  assert.equal(selected(null, new Set(['Art'])).length, 37)
  assert.equal(selected(new Set(['a:selected']), new Set(['Other'])).length, 0)
  assert.equal(selected(new Set(['b:other']), null, 'and').length, 962)
  assert.equal(selected(new Set(['b:other', 'a:selected']), null, 'and').length, 999)
})

test('实际表格首屏保留空字段、无链接和缺图行，积分区分 0 和未知，仅渲染当前页图片', async t => {
  // tsx 在 Node 中将 next/image 的 CommonJS 默认导出多包了一层。仅在测试加载时解包。
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== 'next/image') return next(specifier, context)
      const { url } = next(specifier, context)
      return {
        url:
          'data:text/javascript,'
          + encodeURIComponent(`import Image from "${url}"; export default Image.default ?? Image`),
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
  const data = rows(1000)
  Object.assign(data[0], { gallery_name: 'ID 1', gallery_url: null, preview_url: null })
  Object.assign(data[2], { gallery_url: 'invalid', preview_url: 'https://invalid.example/a.jpg' })
  const render = (items, pageSize = 10) =>
    renderToStaticMarkup(
      React.createElement(
        NextIntlClientProvider,
        { locale: 'en', messages, timeZone: 'UTC' },
        React.createElement(DataTable, {
          data: items,
          initialPreferences: {
            ...defaultTablePreferences,
            pageSize,
            columnVisibility: { ...defaultTablePreferences.columnVisibility, points: true },
          },
        }),
      ),
    )
  const markup = render(data)
  t.diagnostic('10-row table HTML bytes ' + Buffer.byteLength(markup))
  assert.match(markup, /ID 1</)
  assert.match(markup, /—</)
  assert.match(markup, />0</)
  assert.doesNotMatch(markup, /invalid.example|href="invalid"|Title 11</)
  assert.equal((markup.match(/<img /g) ?? []).length, 8)
  assert.match(markup, /Page 1 of 100/)
  assert.match(render(data, 100), /Page 1 of 10/)
  assert.match(render(data.slice(0, 200)), /Page 1 of 20/)
  assert.match(render(data.map(r => ({ ...r, tags: null, gallery_type: null }))), /Page 1 of 100/)
  const empty = render([])
  assert.match(empty, /No archive/)
  assert.doesNotMatch(empty, /Items per page/)
})
