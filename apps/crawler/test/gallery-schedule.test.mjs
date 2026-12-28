import assert from 'node:assert/strict'
import { test } from 'node:test'

import { handleSyncPreviewAssets, SYNC_PREVIEW_ASSETS_MESSAGE } from '../src/preview-assets.ts'
import { handleUpdateGallery, UPDATE_GALLERY_MESSAGE } from '../src/update-gallery.ts'

import { setup } from './gallery-fixture.mjs'
import worker from './worker-fixture.mjs'

const at = (hour, minute = 0, second = 0) => Date.UTC(2026, 5, 15, hour, minute, second)

function setupJobs(t, fetch = () => assert.fail('不应发起外部请求')) {
  const { db, env } = setup(t, fetch)
  env.QUEUE = { send: t.mock.fn() }
  t.mock.method(console, 'log', () => undefined)
  t.mock.method(console, 'info', () => undefined)
  return { db, env }
}

test('预览图改到每三小时整点，详情仍在一刻钟，迟到的 Cron 不入队', async t => {
  const { env } = setupJobs(t)
  const scheduled = (cron, scheduledTime) => worker.scheduled({ cron, scheduledTime }, env)
  await scheduled('0 */3 * * *', at(0))
  t.mock.timers.setTime(at(0, 15))
  await scheduled('15 * * * *', at(0, 15))
  t.mock.timers.setTime(at(0, 25))
  await scheduled('15 * * * *', at(0, 15))
  t.mock.timers.setTime(at(1))
  await scheduled('0 */3 * * *', at(0))
  assert.deepEqual(
    env.QUEUE.send.mock.calls.map(c => c.arguments[0]),
    [SYNC_PREVIEW_ASSETS_MESSAGE, UPDATE_GALLERY_MESSAGE],
  )
})

test('详情和预览图消息在 :25 或下一小时才送达时直接确认，不查库、不续跑', async t => {
  const { env } = setupJobs(t)
  const prepare = t.mock.method(env.DB, 'prepare')
  for (const now of [at(0, 25), at(0, 45), at(1, 1)]) {
    t.mock.timers.setTime(now)
    const messages = [UPDATE_GALLERY_MESSAGE, SYNC_PREVIEW_ASSETS_MESSAGE].map(body => ({
      body,
      timestamp: new Date(at(0, 15)),
      ack: t.mock.fn(),
    }))
    await worker.queue({ queue: 'ehentai-toplist-archive', messages }, env)
    assert.ok(messages.every(m => m.ack.mock.callCount() === 1))
  }
  assert.equal(prepare.mock.callCount(), 0)
  assert.equal(env.QUEUE.send.mock.callCount(), 0)
})

test('详情组间等待越过 :25，已完成组保留，未请求的画廊留到下轮', async t => {
  const fetch = t.mock.fn(() => Response.json({ gmetadata: [] }))
  const { db, env } = setupJobs(t, fetch)
  const insert = db.prepare('INSERT INTO galleries(gallery_id,gallery_url) VALUES(?,?)')
  for (let id = 1; id <= 26; id++) insert.run(id, `https://e-hentai.org/g/${id}/abc/`)
  const pending = () => db.prepare('SELECT count(*) AS n FROM galleries WHERE updated_at IS NULL').get().n
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    t.mock.timers.tick(ms)
    callback()
  })
  t.mock.timers.setTime(at(0, 24, 58))
  await handleUpdateGallery(env)
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(pending(), 1)
  t.mock.timers.setTime(at(1, 15))
  await handleUpdateGallery(env)
  assert.equal(fetch.mock.callCount(), 2)
  assert.equal(pending(), 0)
})

// 默认使用无效图片地址，触发本地跳过记录和正常续跑逻辑，无需请求图片。
function setupPreviews(t, fetch) {
  const { db, env } = setupJobs(t, fetch)
  t.mock.method(console, 'warn', () => undefined)
  const insert = db.prepare("INSERT INTO galleries(gallery_id,preview_url) VALUES(?,'unavailable')")
  for (let id = 1; id <= 21; id++) insert.run(id)
  return { db, env }
}

test('满批次的预览图全部过期时，探测中和未开始的任务都不计入续跑进度', async t => {
  const { db, env } = setupPreviews(t, () => {
    db.exec("UPDATE galleries SET preview_url = 'https://ehgt.org/new.webp'")
    return new Response(null, { status: 503 })
  })
  db.exec("UPDATE galleries SET preview_url = 'https://ehgt.org/old.webp'")
  t.mock.method(console, 'error', () => undefined)
  assert.deepEqual(await handleSyncPreviewAssets(env), { selected: 20, synced: 0, failed: 0, skipped: 0 })
  assert.equal(db.prepare('SELECT count(*) AS n FROM gallery_preview_assets').get().n, 0)
  assert.equal(env.QUEUE.send.mock.callCount(), 0)
})

test('满批次的预览图均未落库时不续跑，仅一条失败状态落库也可续跑', async t => {
  const { db, env } = setupPreviews(t, () => new Response(null, { status: 503 }))
  t.mock.method(console, 'error', () => undefined)
  db.exec(`CREATE TEMP TRIGGER block_writes BEFORE INSERT ON gallery_preview_assets
    WHEN NEW.sync_status = 'skipped' BEGIN SELECT RAISE(ABORT, 'write failed'); END`)
  assert.deepEqual(await handleSyncPreviewAssets(env), { selected: 20, synced: 0, failed: 0, skipped: 0 })
  assert.equal(env.QUEUE.send.mock.callCount(), 0)
  db.exec("UPDATE galleries SET preview_url = 'https://ehgt.org/cover.webp' WHERE gallery_id = 1")
  assert.deepEqual(await handleSyncPreviewAssets(env), { selected: 20, synced: 0, failed: 1, skipped: 0 })
  assert.equal(db.prepare('SELECT sync_status FROM gallery_preview_assets').get().sync_status, 'failed')
  assert.equal(env.QUEUE.send.mock.callCount(), 1)
})

for (const [minute, second, sends] of [
  [23, 59, 1],
  [24, 0, 0],
]) {
  test(`预览图在 :${minute}:${String(second).padStart(2, '0')} 处理满批次，计入一分钟延迟后续跑 ${sends} 次`, async t => {
    const { env } = setupPreviews(t)
    t.mock.timers.setTime(at(0, minute, second))
    assert.equal((await handleSyncPreviewAssets(env)).skipped, 20)
    assert.equal(env.QUEUE.send.mock.callCount(), sends)
    if (sends)
      assert.deepEqual(env.QUEUE.send.mock.calls[0].arguments, [SYNC_PREVIEW_ASSETS_MESSAGE, { delaySeconds: 60 }])
  })
}

test('预览图处理中到达 :25，只收尾已领取的图片，余下的下一轮继续', async t => {
  const { db, env } = setupPreviews(t)
  t.mock.timers.setTime(at(0, 24, 59))
  db.function('reach_deadline', () => t.mock.timers.setTime(at(0, 25)))
  db.exec('CREATE TEMP TRIGGER reach_cutoff AFTER INSERT ON gallery_preview_assets BEGIN SELECT reach_deadline(); END')
  const first = await handleSyncPreviewAssets(env)
  assert.equal(first.skipped, 3)
  assert.equal(first.failed, 0)
  assert.equal(env.QUEUE.send.mock.callCount(), 0)
  db.exec('DROP TRIGGER reach_cutoff')
  t.mock.timers.setTime(at(3))
  assert.equal((await handleSyncPreviewAssets(env)).skipped, 18)
  assert.equal(db.prepare('SELECT count(*) AS n FROM gallery_preview_assets').get().n, 21)
})
