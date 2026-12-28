import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { handleUpdateGallery } from '../src/update-gallery.ts'

import { setup, ingestSample } from './gallery-fixture.mjs'

const HOUR = 3600
const tokenFor = gid => 'abc' + gid
const urlFor = gid => `https://e-hentai.org/g/${gid}/${tokenFor(gid)}`
const metadata = (gid, fields = {}) => ({ gid, token: tokenFor(gid), filecount: '38', ...fields })
const responseFor = pairs => Response.json({ gmetadata: pairs.map(([gid]) => metadata(gid)) })

// 保留原请求，断言放在任务外面，避免被爬虫的异常处理吞掉。
function setupApi(t, size, respond = responseFor) {
  const requests = []
  const waits = []
  const { db, env } = setup(t, (url, init) => {
    const target = new URL(url).searchParams.get('to')
    const body = init?.body && JSON.parse(init.body)
    requests.push({ target, init, body })
    return respond(body?.gidlist, target)
  })
  env.IPB_MEMBER_ID = 'test'
  env.STAR = 'test'
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    waits.push(ms)
    callback()
  })
  const log = t.mock.method(console, 'log', () => undefined)
  const info = t.mock.method(console, 'info', () => undefined)
  const warn = t.mock.method(console, 'warn', () => undefined)
  const insert = db.prepare('INSERT INTO galleries(gallery_id, gallery_url) VALUES(?,?)')
  for (let gid = 1; gid <= size; gid++) insert.run(gid, urlFor(gid) + (gid % 2 ? '/' : ''))
  const row = id => db.prepare('SELECT * FROM galleries WHERE gallery_id=?').get(id)
  return { db, env, requests, waits, row, log, info, warn }
}

test('核对 SQL 区分当日上榜、跨年首次上榜、首次入库以及全库详情候选', async t => {
  const { db, env, requests } = setupApi(t, 10)
  db.exec(`
    INSERT INTO toplist_items_2026 VALUES
      (1,1,'2026-06-15','day',3), (2,2,'2026-06-15','day',2), (3,3,'2026-06-15','day',1),
      (2,1,'2026-06-15','all',2), (1,1,'2026-06-14','year',4);
    CREATE TABLE toplist_items_2025(gallery_id INTEGER, list_date TEXT);
    INSERT INTO toplist_items_2025 VALUES(2,'2025-12-31');
    UPDATE galleries SET created_at='2026-06-15' WHERE gallery_id IN (2,4);
    UPDATE galleries SET updated_at='2026-05-14' WHERE gallery_id IN (1,5);
    UPDATE galleries SET updated_at='2026-05-15' WHERE gallery_id=7;
    UPDATE galleries SET gallery_url='invalid' WHERE gallery_id=3;
    UPDATE galleries SET gallery_url='https://e-hentai.org/g/7/abc' WHERE gallery_id=8;
    UPDATE galleries SET gallery_url=gallery_url || 'extra' WHERE gallery_id=9;
    UPDATE galleries SET gallery_url=gallery_url || '-' WHERE gallery_id=10;
  `)
  const checks = readFileSync(new URL('../../../packages/db/sql/check-toplist.sql', import.meta.url), 'utf8')
    .replaceAll('{DATE}', '2026-06-15')
    .replaceAll('{YEAR}', '2026')
    .split(';')
  const check = name => db.prepare(checks.find(query => query.includes(' AS ' + name))).get()
  assert.deepEqual({ ...check('unique_ids') }, { unique_ids: 3, unchecked: 2, missing: 0 })
  assert.equal(check('new_galleries').new_galleries, 2)
  assert.equal(db.prepare(check('first_ranked_sql').first_ranked_sql).get().first_ranked, 1)
  assert.deepEqual({ ...check('pending_first_check') }, { pending_first_check: 3, due_recheck: 2 })
  await handleUpdateGallery(env)
  assert.deepEqual(
    requests[0].body.gidlist.map(([gid]) => gid),
    [2, 4, 6, 1, 5],
  )
  assert.deepEqual({ ...check('pending_first_check') }, { pending_first_check: 0, due_recheck: 0 })
  assert.equal(check('new_galleries').new_galleries, 2)
})

for (const [size, batches] of [
  [0, []],
  [1, [1]],
  [25, [25]],
  [26, [25, 1]],
  [100, [25, 25, 25, 25]],
]) {
  test(`详情任务对 ${size} 条记录只发 ${batches.length} 次匿名 gdata 请求`, async t => {
    const { env, requests, waits, db } = setupApi(t, size)
    await handleUpdateGallery(env)
    assert.deepEqual(
      requests.map(r => r.body.gidlist.length),
      batches,
    )
    for (const { target, init, body } of requests) {
      assert.equal(target, 'https://api.e-hentai.org/api.php')
      assert.equal(init.method, 'POST')
      assert.equal(init.redirect, 'manual')
      assert.ok(init.signal instanceof AbortSignal)
      const headers = new Headers(init.headers)
      assert.equal(headers.get('Content-Type'), 'application/json')
      assert.equal(headers.has('Cookie'), false)
      assert.equal(body.method, 'gdata')
      assert.equal(body.namespace, 1)
    }
    assert.deepEqual(
      requests.flatMap(r => r.body.gidlist),
      Array.from({ length: size }, (_, i) => [i + 1, tokenFor(i + 1)]),
    )
    assert.deepEqual(
      waits,
      batches.slice(1).map(() => 5000),
    )
    assert.equal(db.prepare("SELECT count(*) AS n FROM galleries WHERE updated_at='2026-06-15'").get().n, size)
  })
}

test('100 条均无有效详情时只写检查日期，下一轮选中第 101 条，仍按月复查', async t => {
  const { env, db, requests, row, log } = setupApi(t, 101, pairs => {
    if (pairs[0][0] === 101) return responseFor(pairs)
    return Response.json({ gmetadata: pairs.map(([gid]) => ({ gid, error: 'unavailable' })) })
  })
  db.exec("UPDATE galleries SET tags='a:old', gallery_length=27")
  db.exec("UPDATE galleries SET updated_at='2025-12-01' WHERE gallery_id=101")
  const now = Date.now()
  await handleUpdateGallery(env)
  assert.equal(requests.length, 4)
  assert.equal(
    db
      .prepare(
        "SELECT count(*) AS n FROM galleries WHERE updated_at='2026-06-15' AND tags='a:old' AND gallery_length=27",
      )
      .get().n,
    100,
  )
  assert.equal(row(101).updated_at, '2025-12-01')

  t.mock.timers.setTime(now + HOUR * 1000)
  await handleUpdateGallery(env)
  assert.deepEqual(requests[4].body.gidlist, [[101, tokenFor(101)]])
  assert.ok(log.mock.calls.some(call => call.arguments[0] === 'Total galleries needing update: 1'))
  assert.equal(requests.length, 5)
  assert.equal(row(101).updated_at, '2026-06-15')
  assert.equal(row(101).gallery_length, 38)

  t.mock.timers.setTime(Date.UTC(2026, 6, 15))
  await handleUpdateGallery(env)
  assert.equal(requests.length, 5)
  t.mock.timers.setTime(Date.UTC(2026, 6, 16))
  await handleUpdateGallery(env)
  assert.equal(requests.length, 9)
  assert.equal(row(1).updated_at, '2026-07-16')
})

test('重复、缺项、错误 token、空详情、非法数字和图片只写检查日期，不影响有效条目', async t => {
  const { env, row, log, info, warn } = setupApi(t, 12, () =>
    Response.json({
      gmetadata: [
        metadata(12, { filecount: 66 }),
        metadata(99),
        metadata(2),
        { gid: 2, error: 'duplicate' },
        { gid: 3, error: 'key missing' },
        metadata(4, { token: 'wrong' }),
        { gid: 5, token: tokenFor(5), tags: [] },
        metadata(6, { rating: '' }),
        metadata(7, { filecount: 0 }),
        metadata(8, { posted: '9999999999999999' }),
        metadata(9, { thumb: 'https://example.com/wrong' }),
        metadata(10, { filecount: '1.5' }),
        metadata(11, { rating: '5.1' }),
        null,
      ],
    }),
  )
  await handleUpdateGallery(env)
  for (let id = 1; id <= 11; id++) {
    assert.equal(row(id).updated_at, '2026-06-15')
    assert.equal(row(id).gallery_length, null)
    assert.equal(row(id).torrents_url, null)
  }
  assert.equal(row(12).gallery_length, 66)
  assert.equal(row(99), undefined)
  assert.doesNotMatch(
    JSON.stringify([...log.mock.calls, ...info.mock.calls, ...warn.mock.calls].map(c => c.arguments)),
    /abc12|key missing|https:/,
  )
})

test('原站不可见的旧占位记录仍用可用元数据回填，标题和旧版 ID 保持不变', async t => {
  const sample = {
    current_gid: 99,
    category: 'Doujinshi',
    posted: '1797431077',
    rating: '4.51',
    uploader: 'Author',
    thumb: 'https://ehgt.org/w/cover.webp',
    torrentcount: '0',
    expunged: false,
    title: 'Changed',
    tags: ['male:first', 'artist:test', 'female:second', 'artist:extra', 'language:english', 'unknown:name'],
  }
  const { db, env, row } = setupApi(
    t,
    3,
    () =>
      new Response(
        JSON.stringify({
          gmetadata: [
            metadata(2, { ...sample, expunged: true }),
            metadata(1, sample),
            metadata(3, { expunged: true, rating: '0', tags: [], uploader: '(Disowned)', thumb: 'unavailable' }),
          ],
        }),
        { headers: { 'Content-Type': 'text/html' } },
      ),
  )
  db.exec(`UPDATE galleries SET gallery_name='Original', gallery_length=-1, published_time='unavailable', uploader='unavailable', preview_url='unavailable', torrents_url='unavailable', updated_at='2026-04-01';
    UPDATE galleries SET tags='a:old',tags_zh='a:旧',preview_url='https://ehgt.org/old.webp',uploader='Old',published_time='2026-02-04 12:54' WHERE gallery_id=3`)
  const translate = t.mock.method(
    env.KV,
    'get',
    async () =>
      new Map([
        ['a:test', '测试'],
        ['l:english', '英语'],
      ]),
  )
  await handleUpdateGallery(env)
  for (const id of [1, 2]) {
    assert.deepEqual(
      { ...row(id) },
      {
        gallery_id: id,
        gallery_url: urlFor(id) + (id === 1 ? '/' : ''),
        gallery_name: 'Original',
        gallery_type: 'Doujinshi',
        gallery_length: 38,
        published_time: '2026-12-16 14:24',
        rating: 4.51,
        uploader: 'Author',
        preview_url: 'https://ehgt.org/w/cover.webp',
        torrents_url: `https://e-hentai.org/gallerytorrents.php?gid=${id}&t=${tokenFor(id)}`,
        tags: 'l:english, a:test, a:extra, f:second, m:first, unknown:name',
        tags_zh: 'l:英语, a:测试, a:extra, f:second, m:first, unknown:name',
        updated_at: '2026-06-15',
        created_at: null,
      },
    )
  }
  assert.equal(translate.mock.callCount(), 1)
  assert.equal(translate.mock.calls[0].arguments[0].length, 6)
  assert.equal(row(99), undefined)
  const old = row(3)
  assert.equal(old.rating, 0)
  assert.equal(old.uploader, 'Old')
  assert.equal(old.published_time, '2026-02-04 12:54')
  assert.equal(old.preview_url, 'https://ehgt.org/old.webp')
  assert.equal(old.tags, 'a:old')
  assert.equal(old.tags_zh, 'a:旧')
})

test('无命名空间的标签按 temp 缩写并查询译文，其他详情照常写入', async t => {
  const { env, row } = setupApi(t, 1, () =>
    Response.json({
      gmetadata: [metadata(1, { rating: '4.51', tags: ['  new group  ', 'artist:test', 'temp:existing', 'sample'] })],
    }),
  )
  const translate = t.mock.method(env.KV, 'get', async () => new Map([['t:new group', '新社团']]))
  await handleUpdateGallery(env)

  const updated = row(1)
  assert.equal(updated.tags, 'a:test, t:new group, t:existing, t:sample')
  assert.equal(updated.tags_zh, 'a:test, t:新社团, t:existing, t:sample')
  assert.deepEqual(translate.mock.calls[0].arguments[0], ['a:test', 't:new group', 't:existing', 't:sample'])
  assert.equal(updated.rating, 4.51)
  assert.equal(updated.gallery_length, 38)
})

test('空标签和格式错误的命名空间仍然不能作为临时标签入库', async t => {
  const tags = ['   ', ':name', 'artist:']
  const { env, row } = setupApi(t, tags.length, () =>
    Response.json({ gmetadata: tags.map((tag, i) => metadata(i + 1, { tags: [tag] })) }),
  )
  await handleUpdateGallery(env)
  for (let id = 1; id <= tags.length; id++) {
    assert.equal(row(id).updated_at, '2026-06-15')
    assert.equal(row(id).gallery_length, null)
  }
})

test('expunged 为真、为假或未提供时都用有效详情覆盖旧值，原文和译文一起更新', async t => {
  const sample = {
    category: 'Manga',
    posted: '1797431077',
    uploader: 'New',
    filecount: '66',
    rating: '0',
    tags: ['artist:new'],
    thumb: 'https://ehgt.org/new.webp',
  }
  const { db, env, row } = setupApi(t, 3, () =>
    Response.json({
      gmetadata: [
        metadata(1, { ...sample, expunged: true }),
        metadata(2, { ...sample, expunged: false }),
        metadata(3, sample),
      ],
    }),
  )
  // 复现已有原文和日期，却缺少译文和时分的历史记录。
  db.exec(`UPDATE galleries SET gallery_type='Misc', published_time='2026-12-16', uploader='Old',
    gallery_length=18, rating=4, tags='a:old', tags_zh='a:旧', preview_url='https://ehgt.org/old.webp',
    torrents_url='https://e-hentai.org/gallerytorrents.php?gid=' || gallery_id || '&t=old', updated_at='2026-04-01';
    UPDATE galleries SET tags_zh=NULL WHERE gallery_id=1`)
  env.KV.get = async () => new Map([['a:new', '新']])
  await handleUpdateGallery(env)
  for (const id of [1, 2, 3]) {
    const updated = row(id)
    assert.equal(updated.gallery_type, 'Manga')
    assert.equal(updated.published_time, '2026-12-16 14:24')
    assert.equal(updated.uploader, 'New')
    assert.equal(updated.gallery_length, 66)
    assert.equal(updated.rating, 0)
    assert.equal(updated.tags, 'a:new')
    assert.equal(updated.tags_zh, 'a:新')
    assert.equal(updated.preview_url, 'https://ehgt.org/new.webp')
    assert.equal(updated.torrents_url, `https://e-hentai.org/gallerytorrents.php?gid=${id}&t=${tokenFor(id)}`)
    assert.equal(updated.updated_at, '2026-06-15')
  }
})

test('详情复查日期仍须严格早于一个月前', async t => {
  const { env, requests } = setupApi(t, 1)
  await handleUpdateGallery(env)
  t.mock.timers.setTime(Date.UTC(2026, 6, 15))
  await handleUpdateGallery(env)
  assert.equal(requests.length, 1)
  t.mock.timers.setTime(Date.UTC(2026, 6, 16))
  await handleUpdateGallery(env)
  assert.equal(requests.length, 2)
})

test('首次获取空结果与复查无资料都写日期，榜单仍写入名次但不再覆盖资料', async t => {
  const { db, env, row, requests } = setupApi(t, 2, () => Response.json({ gmetadata: [] }))
  db.exec("UPDATE galleries SET updated_at='2026-02-01',gallery_name='Old', tags='a:old' WHERE gallery_id=2")
  await handleUpdateGallery(env)
  const html =
    '<table><tr></tr><tr></tr>'
    + [1, 2]
      .map(
        gid => `<tr>
  <td><p>#${gid}</p><p>5</p></td><td></td>
  <td><img alt="New"><div><div></div><div><div></div><div>
    <div></div><div onclick="popup('gid=${gid}')"></div>
  </div></div></div></td>
  <td><a href="${urlFor(gid)}/"></a><div></div><div><div title="artist:new">new</div></div></td><td></td></tr>`,
      )
      .join('')
    + '</table>'
  const toplistEnv = { ...env, FETCH_DO: { ...env.FETCH_DO, get: () => ({ fetch: () => new Response(html) }) } }
  await ingestSample(db, toplistEnv, 'day')
  assert.equal(row(1).gallery_name, null)
  assert.equal(row(1).tags, null)
  assert.equal(row(1).updated_at, '2026-06-15')
  assert.equal(row(2).gallery_name, 'Old')
  assert.equal(row(2).tags, 'a:old')
  assert.equal(row(2).updated_at, '2026-06-15')
  assert.equal(db.prepare('SELECT count(*) AS n FROM toplist_items_2026 WHERE points=5').get().n, 2)
  await handleUpdateGallery(env)
  assert.equal(requests.length, 1)
})

test('KV 或单条 D1 写入异常时保留原日期，其他画廊仍能成功', async t => {
  const { db, env, row } = setupApi(t, 3, () =>
    Response.json({ gmetadata: [metadata(1, { tags: ['artist:test'] }), metadata(2), metadata(3)] }),
  )
  env.KV.get = async () => {
    throw new Error('KV unavailable')
  }
  db.exec(`CREATE TRIGGER fail_write BEFORE UPDATE ON galleries
    WHEN OLD.gallery_id=2 BEGIN SELECT RAISE(ABORT,'write failed'); END;`)
  await handleUpdateGallery(env)
  assert.equal(row(1).updated_at, null)
  assert.equal(row(2).updated_at, null)
  assert.equal(row(1).gallery_length, null)
  assert.equal(row(2).gallery_length, null)
  assert.equal(row(3).gallery_length, 38)
})

test('超时、HTTP 503、无效 JSON、顶层错误不改日期，下一轮仍有资格入选', async t => {
  let recovered = false
  const { env, db, row, requests } = setupApi(t, 100, pairs => {
    if (recovered) return responseFor(pairs)
    switch (pairs[0][0]) {
      case 1:
        throw new DOMException('Timed out', 'TimeoutError')
      case 26:
        return new Response('', { status: 503 })
      case 51:
        return new Response('<!DOCTYPE html>')
      default:
        return Response.json({ error: 'bad request', gmetadata: [metadata(76)] })
    }
  })
  db.exec("UPDATE galleries SET updated_at='2026-04-10',tags='a:old' WHERE gallery_id=100")
  await handleUpdateGallery(env)
  assert.equal(requests.length, 4)
  assert.equal(db.prepare('SELECT count(*) AS n FROM galleries WHERE updated_at IS NULL').get().n, 99)
  assert.equal(row(100).updated_at, '2026-04-10')
  assert.equal(row(100).tags, 'a:old')
  t.mock.timers.setTime(Date.now() + HOUR * 1000)
  recovered = true
  await handleUpdateGallery(env)
  assert.equal(requests.length, 8)
  assert.equal(db.prepare("SELECT count(*) AS n FROM galleries WHERE updated_at='2026-06-15'").get().n, 100)
})

test('详情正文复用缓冲区时跨块解码中文，长度头偏小也会告警并写入完整资料', async t => {
  const json = JSON.stringify({ gmetadata: [metadata(1, { uploader: '中文' })] })
  // 让第一个汉字的首字节落在第八个 64 KiB 缓冲区的末尾。
  const body = ' '.repeat(512 * 1024 - json.indexOf('中') - 1) + json
  const { env, info, warn, row } = setupApi(t, 1, () => new Response(body, { headers: { 'Content-Length': '1' } }))
  await handleUpdateGallery(env)
  assert.equal(row(1).uploader, '中文')
  assert.equal(warn.mock.callCount(), 1)
  assert.equal(warn.mock.calls[0].arguments[0].warningBytes, 512 * 1024)
  assert.equal(info.mock.calls[0].arguments[0].bytesRead, Buffer.byteLength(body))
  assert.equal(info.mock.calls[0].arguments[0].records, 1)
})

test('详情流中断只统计已读数据，不泄露内容或写检查日期，下一组独立计数', async t => {
  const partial = Buffer.from('{"gmetadata":[{"gid":1,"token":"abc1"}')
  let sent = false
  const { env, info, row } = setupApi(t, 26, pairs => {
    if (pairs[0][0] === 26) return responseFor(pairs)
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (sent) return controller.error(new Error('private connection details'))
          sent = true
          controller.enqueue(partial)
        },
      }),
    )
  })
  await handleUpdateGallery(env)
  assert.equal(row(1).updated_at, null)
  assert.equal(row(25).updated_at, null)
  assert.equal(row(26).gallery_length, 38)
  const common = { message: 'crawler.download', resource: 'gdata', status: 200, elapsedMs: 0 }
  assert.deepEqual(
    info.mock.calls.map(call => call.arguments),
    [
      [{ ...common, bytesRead: partial.length, records: null }],
      [{ ...common, bytesRead: (await responseFor([[26]]).bytes()).length, records: 1 }],
    ],
  )
})

test('API 端点 404 不能当成单个画廊已下架', async t => {
  const { env, row } = setupApi(t, 1, () => new Response('', { status: 404 }))
  await handleUpdateGallery(env)
  assert.equal(row(1).updated_at, null)
})

test('限流停止本轮，已完成的组保留日期，当前组和未发出组等下一轮调度', async t => {
  let blocked = true
  const { env, row, requests } = setupApi(t, 60, pairs =>
    pairs[0][0] === 26 && blocked ? new Response('', { status: 429 }) : responseFor(pairs),
  )
  await handleUpdateGallery(env)
  assert.equal(requests.length, 2)
  assert.equal(row(25).updated_at, '2026-06-15')
  assert.equal(row(26).updated_at, null)
  assert.equal(row(51).updated_at, null)
  blocked = false
  t.mock.timers.setTime(Date.now() + HOUR * 1000)
  await handleUpdateGallery(env)
  assert.equal(requests.length, 4)
  assert.equal(requests[2].body.gidlist[0][0], 26)
  assert.equal(row(60).updated_at, '2026-06-15')
})

for (const [scenario, reply] of [
  ['HTTP 200 顶层限流错误', () => Response.json({ error: 'Rate limit exceeded' })],
  ['临时封禁', () => new Response('This IP address has been temporarily banned')],
  ['HTTP 403', () => new Response('', { status: 403 })],
  ['HTTP 451 + GB', () => new Response('', { status: 451 })],
]) {
  test(scenario + ' 停止后续请求且不改检查日期', async t => {
    const { env, requests, row, warn } = setupApi(t, 30, (_, target) =>
      target === 'https://cloudflare.com/cdn-cgi/trace' ? new Response('loc=GB') : reply(),
    )
    await handleUpdateGallery(env)
    assert.equal(row(1).updated_at, null)
    assert.equal(row(30).updated_at, null)
    assert.equal(requests.length, scenario.includes('451') ? 2 : 1)
    if (scenario.includes('451')) assert.ok(warn.mock.calls.some(c => c.arguments[0].includes('GB')))
  })
}

for (const { scenario, checked, title, preview } of [
  { scenario: '首日详情请求整组失败，次日资料相同，跳过更新' },
  { scenario: '首日详情请求整组失败，次日补到有效预览图', preview: 'https://ehgt.org/cover.webp' },
  { scenario: '首日详情返回空数组，次日标题变化也不覆盖', checked: true, title: 'B' },
]) {
  test(`跨榜和跨天分别保存排名与积分，${scenario}`, async t => {
    let html
    const { db, env, row, requests } = setupApi(t, 0, pairs => {
      if (!pairs) return new Response(html)
      return checked ? Response.json({ gmetadata: [] }) : new Response(null, { status: 503 })
    })
    // 排名和进度提交会覆盖 changes()，用临时触发器单独统计画廊更新。
    const updated = t.mock.fn()
    db.function('gallery_updated', updated)
    db.exec('CREATE TEMP TRIGGER track_update AFTER UPDATE ON galleries BEGIN SELECT gallery_updated(); END')
    async function ingest(period, rank, points, name = 'A', src = '') {
      html = `<table><tr><td><p>#${rank}</p><p>${points}</p></td><td></td>
        <td><img alt="${name}" src="${src}"></td><td><a href="${urlFor(1)}"></a></td><td></td></tr></table>`
      await ingestSample(db, env, period)
    }

    await ingest('month', 3, 100)
    await ingest('year', 9, 500)
    assert.equal(updated.mock.callCount(), 0)
    await handleUpdateGallery(env)
    const first = row(1)
    assert.equal(first.gallery_name, 'A')
    assert.equal(first.preview_url, 'unavailable')
    assert.equal(first.created_at, '2026-06-15')
    assert.equal(first.updated_at, checked ? '2026-06-15' : null)

    updated.mock.resetCalls()
    t.mock.timers.tick(86400000)
    await ingest('month', 2, 120, title, preview)
    assert.equal(updated.mock.callCount(), preview ? 1 : 0)
    assert.deepEqual({ ...row(1) }, { ...first, preview_url: preview ?? first.preview_url })
    assert.deepEqual(
      db
        .prepare(
          'SELECT list_date,period_type,rank,points FROM toplist_items_2026 WHERE gallery_id=1 ORDER BY list_date,period_type',
        )
        .all()
        .map(Object.values),
      [
        ['2026-06-15', 'month', 3, 100],
        ['2026-06-15', 'year', 9, 500],
        ['2026-06-16', 'month', 2, 120],
      ],
    )

    await handleUpdateGallery(env)
    const checks = requests.filter(r => r.body).map(r => r.body.gidlist)
    const group = [[1, tokenFor(1)]]
    assert.deepEqual(checks, checked ? [group] : [group, group])
  })
}

// 同一套写入流程覆盖生产保留旧列和以后删列两种情况。
async function checkGalleryWrites(t, withLegacyPoints) {
  const { db, env, row } = setupApi(t, 0, () =>
    Response.json({
      gmetadata: [
        metadata(1, {
          expunged: true,
          tags: ['artist:old', 'no prefix'],
          posted: '1797431077',
          thumb: 'https://ehgt.org/old.webp',
        }),
      ],
    }),
  )
  if (withLegacyPoints) db.exec('ALTER TABLE galleries ADD COLUMN points INTEGER')
  const prepare = t.mock.method(env.DB, 'prepare')
  env.KV.get = async () =>
    new Map([
      ['a:old', '历史'],
      ['t:no prefix', '临时'],
      ['a:new', '新'],
    ])
  const ingest = async (period, points, title = 'First') => {
    const html = `<table><tr><td><p>#1</p><p>${points}</p></td><td></td>
      <td><img alt="${title}"><div onclick="popup('gid=1')"></div></td>
      <td><a href="${urlFor(1)}"></a><div></div><div><div title="artist:new">new</div></div></td><td></td></tr></table>`
    await ingestSample(
      db,
      { ...env, FETCH_DO: { ...env.FETCH_DO, get: () => ({ fetch: () => new Response(html) }) } },
      period,
    )
  }
  await ingest('day', '0')
  assert.equal(row(1).tags_zh, 'a:新')
  assert.equal(row(1).updated_at, null)
  if (withLegacyPoints) {
    assert.equal(row(1).points, null)
    db.exec('UPDATE galleries SET points=5000 WHERE gallery_id=1')
  }
  await ingest('year', '111', 'Updated')
  assert.equal(row(1).gallery_name, 'Updated')
  await handleUpdateGallery(env)
  const detail = row(1)
  assert.equal(detail.gallery_name, 'Updated')
  if (withLegacyPoints) assert.equal(detail.points, 5000)
  assert.equal(detail.tags, 'a:old, t:no prefix')
  assert.equal(detail.tags_zh, 'a:历史, t:临时')
  assert.equal(detail.published_time, '2026-12-16 14:24')
  assert.equal(detail.preview_url, 'https://ehgt.org/old.webp')
  await ingest('month', '9,876')
  t.mock.timers.tick(86400000)
  await ingest('day', '37')
  assert.deepEqual(row(1), detail)
  const inserts = prepare.mock.calls.map(call => call.arguments[0]).filter(sql => /insert into "galleries"/i.test(sql))
  assert.equal(inserts.length, 4)
  for (const sql of inserts) assert.doesNotMatch(sql, /\bpoints\b/i)
  assert.deepEqual(
    db
      .prepare('SELECT list_date,period_type,rank,points FROM toplist_items_2026 ORDER BY list_date,period_type')
      .all()
      .map(Object.values),
    [
      ['2026-06-15', 'day', 1, 0],
      ['2026-06-15', 'month', 1, 9876],
      ['2026-06-15', 'year', 1, 111],
      ['2026-06-16', 'day', 1, 37],
    ],
  )
}

for (const withLegacyPoints of [false, true]) {
  test(`画廊表${withLegacyPoints ? '有' : '无'}旧积分列时，榜单补写保留下架详情、译文和各期积分`, t =>
    checkGalleryWrites(t, withLegacyPoints))
}
