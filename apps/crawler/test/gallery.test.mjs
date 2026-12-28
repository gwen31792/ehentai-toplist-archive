import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseToplistHtml, storeToplistGalleries } from '../src/crawl-toplist.ts'
import { listGalleryPreviewAssetsToSync, syncGalleryPreviewAsset } from '../src/preview-assets.ts'
import { parsedGallerySchema } from '../src/schemas.ts'
import { utcDate } from '../src/toplist-plan.ts'
import { handleUpdateGallery } from '../src/update-gallery.ts'

import { setup, ingestSample } from './gallery-fixture.mjs'

const galleryUrl = 'https://e-hentai.org/g/101/0123456789/'

// 每次只提交一条画廊 UPSERT，用 changes() 区分跳过更新和写回相同值。
function setupGalleryWrites(t) {
  const { db, env } = setup(t, () => assert.fail('不应发起网络请求'))
  const row = () => db.prepare('SELECT * FROM galleries WHERE gallery_id = 101').get()
  async function save(fields) {
    await storeToplistGalleries(env, [{ gallery_id: 101, gallery_url: galleryUrl, ...fields }], utcDate())
    return db.prepare('SELECT changes() AS n').get().n
  }
  return { db, env, row, save }
}

test('榜单插入新画廊，首次详情检查前只补写变化的资料，检查后不再覆盖', async t => {
  const { db, env, row, save } = setupGalleryWrites(t)
  const prepare = t.mock.method(env.DB, 'prepare')
  assert.equal(await save({ gallery_name: 'A' }), 1)
  const first = row()
  assert.equal(first.created_at, '2026-06-15')
  assert.equal(first.updated_at, null)

  assert.equal(await save({ gallery_name: 'A' }), 0)
  assert.deepEqual(row(), first)
  assert.equal(await save({ gallery_name: 'B' }), 1)
  assert.deepEqual({ ...row() }, { ...first, gallery_name: 'B' })

  db.prepare('UPDATE galleries SET updated_at = ? WHERE gallery_id = 101').run(utcDate())
  const checked = row()
  assert.equal(await save({ gallery_name: 'C' }), 0)
  assert.deepEqual(row(), checked)
  assert.equal(prepare.mock.callCount(), 4)
})

test('榜单按合并后的时间、预览图和译文判断变化，补写时保留缺省字段和创建日期', async t => {
  const { db, env, row, save } = setupGalleryWrites(t)
  db.prepare(`INSERT INTO galleries (gallery_id, gallery_url, gallery_name, published_time, preview_url,
    tags, tags_zh, uploader, created_at) VALUES (101, ?, 'A', '2026-06-01 12:34',
    'https://ehgt.org/cover.webp', 'a:test', 'a:测试', 'Author', '2026-06-10')`).run(galleryUrl)
  const first = row()
  const summary = { gallery_name: 'A', published_time: '2026-06-01', preview_url: 'unavailable', tags: 'a:test' }
  assert.equal(await save(summary), 0)
  assert.deepEqual(row(), first)

  // 只有页数从 NULL 变为已知，其他字段仍按原规则合并。
  assert.equal(await save({ ...summary, gallery_length: 42 }), 1)
  assert.deepEqual({ ...row() }, { ...first, gallery_length: 42 })
  env.KV.get = async () => new Map([['a:test', '新译文']])
  assert.equal(await save(summary), 1)
  assert.deepEqual({ ...row() }, { ...first, gallery_length: 42, tags_zh: 'a:新译文' })
  assert.equal(await save(summary), 0)

  // 只有同日才能沿用时分，日期改变时不能把旧时分带过去。
  assert.equal(await save({ ...summary, published_time: '2026-06-02' }), 1)
  assert.equal(row().published_time, '2026-06-02')
  assert.equal(await save({ ...summary, published_time: null }), 0)
})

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

const oldPreview = { gallery_id: 101, source_url: 'https://ehgt.org/old.webp' }
const newPreview = { gallery_id: 101, source_url: 'https://ehgt.org/new.webp' }

// 只提供 200×300 的 WebP 文件头，走实际的流式尺寸探测。
function previewResponse() {
  const header = Buffer.from('UklGRhYAAABXRUJQVlA4WAoAAAAAAAAAxwAAKwEA', 'base64')
  return new Response(header, { headers: { 'Content-Type': 'Image/WebP; charset=binary', 'Content-Length': '1234' } })
}

function setupPreview(t, initial, fetch) {
  const { db, env } = setup(t, fetch)
  db.prepare('INSERT INTO galleries (gallery_id, preview_url) VALUES (?, ?)').run(
    initial.gallery_id,
    initial.source_url,
  )
  const cached = () => db.prepare('SELECT * FROM gallery_preview_assets WHERE gallery_id = ?').get(initial.gallery_id)
  const change = url =>
    db.prepare('UPDATE galleries SET preview_url = ? WHERE gallery_id = ?').run(url, initial.gallery_id)
  return { db, env, cached, change }
}

test('大图探测只计入已读文件头，识别后取消原始流，不多读下一块', async t => {
  const header = await previewResponse().bytes()
  const info = t.mock.method(console, 'info', () => undefined)
  const warn = t.mock.method(console, 'warn', () => undefined)
  const cancel = t.mock.fn()
  const pull = t.mock.fn(controller => controller.enqueue(header))
  const { env, cached } = setupPreview(
    t,
    newPreview,
    () =>
      new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }), {
        headers: { 'Content-Length': '10000000' },
      }),
  )
  assert.deepEqual(await syncGalleryPreviewAsset(env, newPreview), { status: 'synced' })
  assert.equal(pull.mock.callCount(), 1)
  assert.equal(cancel.mock.callCount(), 1)
  assert.equal(cached().byte_size, 10000000)
  assert.equal(cached().width, 200)
  assert.equal(warn.mock.callCount(), 0)
  assert.deepEqual(info.mock.calls[0].arguments[0], {
    message: 'crawler.download',
    resource: 'preview',
    status: 200,
    bytesRead: header.length,
    elapsedMs: 0,
    records: 1,
  })
})

test('旧任务不请求图片，也不改动新图的尺寸、状态和更新时间', async t => {
  const fetch = t.mock.fn(previewResponse)
  const { env, cached } = setupPreview(t, newPreview, fetch)
  assert.deepEqual(await syncGalleryPreviewAsset(env, newPreview), { status: 'synced' })
  const before = cached()
  assert.deepEqual(
    { ...before },
    {
      ...newPreview,
      width: 200,
      height: 300,
      mime_type: 'image/webp',
      byte_size: 1234,
      sync_status: 'synced',
      updated_at: new Date().toISOString(),
    },
  )
  assert.deepEqual(await listGalleryPreviewAssetsToSync(env), [])
  t.mock.timers.tick(1000)
  assert.deepEqual(await syncGalleryPreviewAsset(env, oldPreview), { status: 'skipped', reason: 'stale-url' })
  assert.equal(fetch.mock.callCount(), 1)
  assert.deepEqual(cached(), before)
  assert.deepEqual(await listGalleryPreviewAssetsToSync(env), [])
})

for (const { scenario, remove, cacheNew, fail } of [
  { scenario: '换图且新图尚未同步' },
  { scenario: '换图且新尺寸已写入', cacheNew: true },
  { scenario: '换图后旧请求失败', cacheNew: true, fail: true },
  { scenario: '画廊被删除', remove: true },
]) {
  test(`预览图请求期间${scenario}，旧结果不能插入或更新缓存`, async t => {
    let beforeResponse
    const { db, env, cached, change } = setupPreview(t, oldPreview, () => {
      if (remove) db.exec('DELETE FROM galleries WHERE gallery_id = 101')
      else change(newPreview.source_url)
      if (cacheNew) {
        db.prepare(`INSERT INTO gallery_preview_assets (gallery_id, source_url, width, height, updated_at)
          VALUES (101, ?, 120, 180, 'previous')`).run(newPreview.source_url)
      }
      beforeResponse = cached()
      return fail ? new Response(null, { status: 503 }) : previewResponse()
    })
    assert.deepEqual(await syncGalleryPreviewAsset(env, oldPreview), { status: 'skipped', reason: 'stale-url' })
    assert.deepEqual(cached(), beforeResponse)
    assert.deepEqual(await listGalleryPreviewAssetsToSync(env), remove || cacheNew ? [] : [newPreview])
  })
}

test('无效地址在写入前被替换时，不为旧地址留下跳过记录', async t => {
  const placeholder = { gallery_id: 101, source_url: 'unavailable' }
  const fetch = t.mock.fn()
  const { env, cached, change } = setupPreview(t, placeholder, fetch)
  // 在最后一次独立读取之后才换图，确保写语句本身也检查地址。
  const prepare = env.DB.prepare
  env.DB.prepare = sql => {
    if (/^insert /i.test(sql)) change(newPreview.source_url)
    return prepare(sql)
  }
  assert.deepEqual(await syncGalleryPreviewAsset(env, placeholder), { status: 'skipped', reason: 'stale-url' })
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(cached(), undefined)
  assert.deepEqual(await listGalleryPreviewAssetsToSync(env), [newPreview])
})

test('当前图片探测失败时清除旧尺寸并记录失败，换图后可再次同步', async t => {
  const fetch = t.mock.fn(previewResponse)
  const { env, cached, change } = setupPreview(t, oldPreview, fetch)
  await syncGalleryPreviewAsset(env, oldPreview)
  change(newPreview.source_url)
  fetch.mock.mockImplementationOnce(() => new Response(null, { status: 503, statusText: 'Unavailable' }))
  const result = await syncGalleryPreviewAsset(env, newPreview)
  assert.equal(result.status, 'failed')
  assert.match(result.error, /503/)
  assert.deepEqual(
    { ...cached() },
    {
      ...newPreview,
      width: null,
      height: null,
      mime_type: null,
      byte_size: null,
      sync_status: 'failed',
      updated_at: new Date().toISOString(),
    },
  )
  assert.deepEqual(await listGalleryPreviewAssetsToSync(env), [])
  change(oldPreview.source_url)
  assert.deepEqual(await syncGalleryPreviewAsset(env, oldPreview), { status: 'synced' })
  assert.equal(cached().width, 200)
  assert.equal(cached().sync_status, 'synced')
  assert.deepEqual(await listGalleryPreviewAssetsToSync(env), [])
})

test('预览图探测匿名请求一次，遇到跳转按探测失败处理', async t => {
  const fetch = t.mock.fn(() => Response.redirect('https://example.org/other.webp', 302))
  const { env, cached } = setupPreview(t, newPreview, fetch)
  env.IPB_MEMBER_ID = 'test'
  env.STAR = 'test'
  const result = await syncGalleryPreviewAsset(env, newPreview)
  assert.equal(fetch.mock.callCount(), 1)
  const [url, init] = fetch.mock.calls[0].arguments
  assert.equal(new URL(url).searchParams.get('to'), newPreview.source_url)
  assert.equal(init.method, 'GET')
  assert.equal(init.redirect, 'manual')
  assert.equal(new Headers(init.headers).has('Cookie'), false)
  assert.equal(result.status, 'failed')
  assert.match(result.error, /302/)
  assert.equal(cached().sync_status, 'failed')
  assert.equal(cached().width, null)
})

test('预览图尺寸同步跳过历史外站链接和占位值，不发起请求', async t => {
  const fetch = t.mock.fn()
  const { db, env } = setup(t, fetch)
  const insert = db.prepare('INSERT INTO galleries (gallery_id, preview_url) VALUES (?, ?)')
  const invalidUrls = [
    'unavailable',
    'https://example.org/a',
    'http://ehgt.org/a',
    'https://ehgt.org:8443/a',
    ' unavailable ',
  ]
  for (const [index, source_url] of invalidUrls.entries()) {
    const gallery_id = index + 1
    insert.run(gallery_id, source_url)
    const result = await syncGalleryPreviewAsset(env, { gallery_id, source_url })
    assert.deepEqual(result, { status: 'skipped', reason: 'invalid-url' })
  }
  assert.equal(fetch.mock.callCount(), 0)
  const skipped = db.prepare("SELECT count(*) AS n FROM gallery_preview_assets WHERE sync_status = 'skipped'")
  assert.equal(skipped.get().n, invalidUrls.length)
  assert.deepEqual(await listGalleryPreviewAssetsToSync(env), [])
})

test('零种子也还原原站种子页链接，缺图占位值不覆盖已有预览图', async t => {
  const { db, env } = setup(t, () =>
    Response.json({
      gmetadata: [{ gid: 101, token: '0123456789', filecount: '38', torrentcount: '0', thumb: 'unavailable' }],
    }),
  )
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
  const { db, env } = setup(t, (url, init) => {
    requests.push(JSON.parse(init.body).gidlist)
    return Response.json({ gmetadata: [{ gid: 101, token: '0123456789', filecount: '42', tags: ['artist:test'] }] })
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
  assert.deepEqual(requests, [[[101, '0123456789']]])
  assert.ok(log.mock.calls.some(call => call.arguments[0] === 'Total galleries needing update: 1'))
  const updated = db.prepare('SELECT * FROM galleries WHERE gallery_id = 101').get()
  assert.equal(updated.gallery_length, 42)
  assert.equal(updated.tags, 'a:test')
  assert.equal(updated.updated_at, '2026-06-15')
  await handleUpdateGallery(env)
  assert.deepEqual(requests, [[[101, '0123456789']]])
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
  await ingestSample(db, env, 'day')
  const row = db.prepare('SELECT * FROM galleries').get()
  assert.equal(row.gallery_name, 'New title')
  assert.equal(row.gallery_url, galleryUrl)
  assert.equal(row.gallery_length, 42)
  assert.equal(row.preview_url, 'cover')
  assert.equal(row.tags, 'tag')
  assert.equal(row.tags_zh, '标签')
  assert.equal(row.uploader, 'author')
  responseHtml = html.replace(`href="${galleryUrl}"`, '').replace('New title', 'Missing link')
  await ingestSample(db, env, 'month')
  assert.deepEqual(db.prepare('SELECT * FROM galleries').get(), row)
  assert.equal(db.prepare("SELECT rank FROM toplist_items_2026 WHERE period_type = 'month'").get().rank, 1)
})
