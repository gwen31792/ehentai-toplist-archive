import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { crawlToplistPage, parseToplistHtml } from '../src/crawl-toplist.ts'
import { syncGalleryPreviewAsset } from '../src/preview-assets.ts'
import { parsedGallerySchema } from '../src/schemas.ts'
import { handleUpdateGallery } from '../src/update-gallery.ts'

const galleryUrl = 'https://e-hentai.org/g/101/0123456789/'

// 用内存 SQLite 执行 Drizzle 生成的 SQL，只模拟抓取任务使用的 D1 和网络接口。
function setup(t, fetch) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 5, 15) })
  db.exec(`
    CREATE TABLE galleries (
      gallery_id INTEGER PRIMARY KEY, gallery_name TEXT, gallery_type TEXT, tags TEXT, tags_zh TEXT,
      published_time TEXT, uploader TEXT, gallery_length INTEGER, points INTEGER, rating REAL,
      torrents_url TEXT, preview_url TEXT, gallery_url TEXT, updated_at TEXT
    );
    CREATE TABLE toplist_items_2026 (gallery_id INTEGER, rank INTEGER, list_date TEXT, period_type TEXT);
  `)
  const env = {
    DB: {
      prepare(sql) {
        const statement = db.prepare(sql)
        return {
          bind: (...params) => ({
            raw: () => statement.all(...params).map(Object.values),
            run: () => statement.run(...params),
          }),
        }
      },
      batch: statements => statements.map(statement => statement.run()),
    },
    KV: { get: async () => new Map() },
    FETCH_DO: { idFromName: name => name, get: () => ({ fetch }) },
  }
  return { db, env }
}

test('榜单拒绝空白标题、非法详情链接和非正整数页数', () => {
  const gallery = { gallery_id: 101, gallery_name: ' Test ', gallery_url: ` ${galleryUrl} `, published_time: null }
  for (const gallery_url of [
    null,
    undefined,
    '',
    ' \t',
    'invalid',
    'https://example.org/g/101/abc/',
    'https://e-hentai.org/g/102/abc/',
    'https://e-hentai.org/g/101/',
    'https://e-hentai.org/g/101/abc def/',
    'https://e-hentai.org/g/101/abc/extra',
  ]) {
    assert.equal(parsedGallerySchema.safeParse({ ...gallery, gallery_url }).success, false, String(gallery_url))
  }
  assert.equal(parsedGallerySchema.safeParse({ ...gallery, gallery_name: '  ' }).success, false)
  for (const gallery_length of [0, -1, 1.5]) {
    assert.equal(parsedGallerySchema.safeParse({ ...gallery, gallery_length }).success, false)
  }
  const parsed = parsedGallerySchema.parse({ ...gallery, gallery_length: 12 })
  assert.equal(parsed.gallery_name, 'Test')
  assert.equal(parsed.gallery_url, galleryUrl)
})

test('预览图尺寸同步跳过历史外站链接和占位值，不发起请求', async t => {
  const fetch = t.mock.fn()
  const { db, env } = setup(t, fetch)
  db.exec(
    readFileSync(new URL('../../../packages/db/sql/create-gallery-preview-assets-table.sql', import.meta.url), 'utf8'),
  )
  const insert = db.prepare('INSERT INTO galleries (gallery_id, preview_url) VALUES (?, ?)')
  for (const [index, source_url] of ['unavailable', 'https://example.org/a', 'http://ehgt.org/a'].entries()) {
    const gallery_id = index + 1
    insert.run(gallery_id, source_url)
    const result = await syncGalleryPreviewAsset(env, { gallery_id, source_url })
    assert.deepEqual(result, { status: 'skipped', reason: 'invalid-url' })
  }
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(db.prepare("SELECT count(*) AS n FROM gallery_preview_assets WHERE sync_status = 'skipped'").get().n, 3)
})

test('详情回填解析原站种子链接，缺图占位值不覆盖已有预览图', async t => {
  const html = `<div id="gleft"><div id="gd1"><div style="background:url(unavailable)"></div></div></div>
    <a onclick="return popUp('https://e-hentai.org/gallerytorrents.php?gid=101&amp;t=0123456789',610,590)">Torrent Download</a>
    <div id="taglist"><table><tr><td class="tc">artist:</td><td><div class="gt"><a>test</a></div></td></tr></table></div>`
  const { db, env } = setup(t, () => new Response(html))
  t.mock.method(globalThis, 'setTimeout', callback => callback())
  t.mock.method(console, 'log', () => undefined)
  const previewUrl = 'https://ehgt.org/w/cover.webp'
  db.prepare('INSERT INTO galleries (gallery_id, gallery_url, preview_url) VALUES (101, ?, ?)').run(
    galleryUrl,
    previewUrl,
  )
  await handleUpdateGallery(env)
  const row = db.prepare('SELECT * FROM galleries WHERE gallery_id = 101').get()
  assert.equal(row.torrents_url, 'https://e-hentai.org/gallerytorrents.php?gid=101&t=0123456789')
  assert.equal(row.preview_url, previewUrl)
  assert.equal(row.updated_at, '2026-06-15')
})

test('前 100 条链接为空时，首轮就能选中有效链接，计数与取数一致', async t => {
  const requests = []
  const { db, env } = setup(t, url => {
    requests.push(new URL(url).searchParams.get('to'))
    return new Response(`<table><tr><td class="gdt1">Length:</td><td class="gdt2">42 pages</td></tr></table>
      <div id="taglist"><table><tr><td class="tc">artist:</td><td><div class="gt"><a>test</a></div></td></tr></table></div>`)
  })
  // 本地模拟请求无需等待真实抓取间隔。
  t.mock.method(globalThis, 'setTimeout', callback => callback())
  const insert = db.prepare('INSERT INTO galleries (gallery_id, gallery_url, updated_at) VALUES (?, ?, ?)')
  for (let id = 1; id <= 100; id++) insert.run(id, '', null)
  insert.run(101, galleryUrl, '2026-04-15')
  insert.run(102, ' \t ', null)
  insert.run(103, 'invalid', null)
  insert.run(104, null, null)
  insert.run(105, 'https://e-hentai.org/g/105/abc/', '2026-05-15')
  insert.run(106, 'https://e-hentai.org/g/106/abc def/', null)
  insert.run(107, 'https://e-hentai.org/g/107/abc/extra', null)
  insert.run(108, galleryUrl, null)
  insert.run(109, 'https://example.org/g/109/abc/', null)
  const log = t.mock.method(console, 'log', () => undefined)
  await handleUpdateGallery(env)
  assert.deepEqual(requests, [galleryUrl])
  assert.ok(log.mock.calls.some(call => call.arguments[0] === 'Total galleries needing update: 1'))
  const updated = db.prepare('SELECT * FROM galleries WHERE gallery_id = 101').get()
  assert.equal(updated.gallery_length, 42)
  assert.equal(updated.tags, 'a:test')
  assert.equal(updated.updated_at, '2026-06-15')
  await handleUpdateGallery(env)
  assert.deepEqual(requests, [galleryUrl])
  assert.ok(log.mock.calls.some(call => call.arguments[0] === 'Total galleries needing update: 0'))
})

test('榜单缺少可选字段时保留已有数据，缺少链接时不覆盖旧链接', async t => {
  const html = `<table><tr></tr><tr></tr><tr>
    <td><p>#1</p><p>5</p></td><td></td>
    <td><img alt="New title"><div><div></div><div><div></div><div>
      <div></div><div onclick="popup('gid=101')"></div>
    </div></div></div></td>
    <td><a href="${galleryUrl}"></a></td><td></td>
  </tr></table>`
  const { galleries } = await parseToplistHtml(html, 'day', '2026-06-15')
  assert.equal(galleries.length, 1)
  assert.equal(galleries[0].gallery_length, undefined)
  let responseHtml = html
  const { db, env } = setup(t, () => new Response(responseHtml))
  db.prepare(`INSERT INTO galleries (gallery_id, gallery_length, preview_url, tags, tags_zh, uploader)
    VALUES (101, 42, 'cover', 'tag', '标签', 'author')`).run()
  await crawlToplistPage(env, 'day', 'https://e-hentai.org/toplist.php')
  const row = db.prepare('SELECT * FROM galleries').get()
  assert.equal(row.gallery_name, 'New title')
  assert.equal(row.gallery_url, galleryUrl)
  assert.equal(row.gallery_length, 42)
  assert.equal(row.preview_url, 'cover')
  assert.equal(row.tags, 'tag')
  assert.equal(row.tags_zh, '标签')
  assert.equal(row.uploader, 'author')
  responseHtml = html.replace(`href="${galleryUrl}"`, '').replace('New title', 'Missing link')
  await crawlToplistPage(env, 'month', 'https://e-hentai.org/toplist.php')
  assert.deepEqual(db.prepare('SELECT * FROM galleries').get(), row)
  assert.equal(db.prepare("SELECT rank FROM toplist_items_2026 WHERE period_type = 'month'").get().rank, 1)
})
