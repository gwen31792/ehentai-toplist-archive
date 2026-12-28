import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parsePoints, parseToplistHtml } from '../src/crawl-toplist.ts'
import { createPlan, nextSlot, TOPLIST_QUEUE_NAME } from '../src/toplist-plan.ts'

import { setup } from './gallery-fixture.mjs'
import worker, { FetchProxy } from './worker-fixture.mjs'

const date = '2026-06-15'
const at = (hour, minute = 0, second = 0) => Date.UTC(2026, 5, 15, hour, minute, second)
const periods = ['day', 'month', 'year', 'all']
const tl = [15, 13, 12, 11]
const points = (rank, period) => 1000 * (periods.indexOf(period) + 1) - rank

// 重建代理时仅保留 Durable Object 存储。
function proxyState() {
  const data = new Map()
  return {
    storage: {
      get: async key => data.get(key),
      put: async (key, value) => data.set(key, value),
    },
  }
}

// 队列测试可替换外部请求，回执始终经由同一份持久存储，不能依赖实例内存。
function proxyStub(state, fetch) {
  const proxy = new FetchProxy(state)
  return {
    fetch: fetch ?? ((url, init) => proxy.fetch(new Request(url, init))),
    saveRetryProof: proof => proxy.saveRetryProof(proof),
    getRetryProof: () => proxy.getRetryProof(),
  }
}

function html(page = 0, period = 'day', change = () => ({})) {
  const rows = Array.from({ length: 50 }, (_, i) => {
    const n = 50 * page + i + 1
    const {
      rank = n,
      id = n,
      score = points(n, period).toLocaleString('en-US'),
      title = 'Title ' + n,
      omit,
    } = change(n)
    if (omit) return ''
    return `<tr><td><p>#${rank.toLocaleString('en-US')}</p><p>${score}</p></td><td><div>Art</div></td>
      <td><img alt="${title}" src="https://ehgt.org/${id}.webp"><div><div></div><div><div></div><div></div>
      <div>2026-06-01</div><div>38 pages</div></div></div><div onclick="popup('gid=${id}&amp;t=abcd')"></div></td>
      <td><a href="https://e-hentai.org/g/${id}/abcd/"></a><div></div><div><div title="artist:test">Test</div></div></td>
      <td><a>Author</a></td></tr>`
  })
  return '<table><tr></tr><tr></tr>' + rows.join('') + '</table>'
}

function makeMessage(body, time = Date.now(), attempts = 1) {
  const actions = []
  return {
    body,
    actions,
    id: 'test',
    attempts,
    timestamp: new Date(time),
    ack: () => actions.push('ack'),
    retry: options => actions.push(['retry', options?.delaySeconds]),
  }
}

// 模拟队列只记录到期时间，测试逐条推进时钟并实际调用 Worker 的 queue 入口。
async function fixture(t, respond, start = true) {
  const requests = [],
    deliveries = [],
    batches = [],
    other = []
  const state = proxyState()
  const { db, env } = setup(t)
  const fetch = (url, init) => {
    const target = new URL(new URL(url).searchParams.get('to'))
    const period = periods[tl.indexOf(Number(target.searchParams.get('tl')))]
    const page = Number(target.searchParams.get('p'))
    const request = { time: Date.now(), url: target.href, page, period, init }
    requests.push(request)
    return respond?.(request, requests.length) ?? new Response(html(page, period))
  }
  env.FETCH_DO.get = () => proxyStub(state, fetch)
  const batch = env.DB.batch
  env.DB.batch = statements => {
    batches.push(statements.map(s => [s.sql, s.params.length]))
    return batch(statements)
  }
  env.KV.get = async keys => new Map(keys.map(key => [key, '译文']))
  env.QUEUE = { send: async body => other.push(body) }
  env.TOPLIST_QUEUE = {
    send: async (body, { delaySeconds }) =>
      deliveries.push({ body, time: Date.now() + delaySeconds * 1000, delaySeconds }),
  }
  const logs = t.mock.method(console, 'info', () => undefined)
  const errors = t.mock.method(console, 'error', () => undefined)
  const warnings = t.mock.method(console, 'warn', () => undefined)
  const tick = time => t.mock.timers.setTime(time)
  const scheduled = (cron = '0 1 * * *', scheduledTime = Date.now()) => worker.scheduled({ cron, scheduledTime }, env)
  const run = (day = date) => db.prepare('SELECT * FROM toplist_crawl_runs WHERE list_date=?').get(day)
  const count = () => db.prepare('SELECT count(*) AS n FROM toplist_items_2026').get().n
  async function consume(item = deliveries.shift(), time = item.time, expected = 'ack') {
    tick(time)
    const before = requests.length
    const message = makeMessage(item.body, time, item.attempts)
    await worker.queue({ queue: TOPLIST_QUEUE_NAME, messages: [message] }, env)
    // 只有测试队列模拟原消息的下一次投递，生产者不能靠 send 刷新重试次数。
    if (expected === 'retry') {
      assert.equal(message.actions.length, 1)
      const [[action, delaySeconds]] = message.actions
      assert.equal(action, 'retry')
      assert.ok(message.attempts <= 3)
      assert.ok(Number.isInteger(delaySeconds) && delaySeconds > 0)
      assert.equal(deliveries.length, 0)
      deliveries.push({
        body: item.body,
        time: Date.now() + delaySeconds * 1000,
        attempts: message.attempts + 1,
        delaySeconds,
      })
    } else assert.deepEqual(message.actions, [expected])
    assert.ok(requests.length - before <= 1)
    return requests.length - before
  }
  tick(at(1))
  if (start) await scheduled()
  return {
    db,
    env,
    requests,
    deliveries,
    batches,
    other,
    tick,
    scheduled,
    run,
    count,
    consume,
    logs,
    errors,
    warnings,
    state,
  }
}

test('榜单下载慢时告警，按实际字节计量，页面仍按原计划写入和调度', async t => {
  const body = html(0, 'day', () => ({ title: '中文' }))
  const f = await fixture(t, () => {
    t.mock.timers.tick(20_000)
    return new Response(body, { headers: { 'Content-Length': '99999999' } })
  })
  await f.consume()
  assert.equal(f.count(), 50)
  assert.equal(f.deliveries[0].time, at(1, 12))
  assert.equal(f.warnings.mock.callCount(), 1)
  assert.deepEqual(f.warnings.mock.calls[0].arguments[0], {
    message: 'crawler.download',
    resource: 'toplist',
    status: 200,
    bytesRead: Buffer.byteLength(body),
    elapsedMs: 20_000,
    warningMs: 20_000,
    records: 50,
  })
})

test('严格解析整数字符串，缩减深度后逐轮连续编号，时隙不累加耗时', () => {
  for (const [text, value] of [
    ['0', 0],
    [' 1,234 ', 1234],
    ['12,345,678', 12345678],
    ['1234', 1234],
  ])
    assert.equal(parsePoints(text), value)
  for (const bad of ['', ' ', '-1', '1.2', '1,,234', '1,23', '0123,000', '12abc', '1e3', '9007199254740992'])
    assert.equal(parsePoints(bad), null, bad)
  const plan = createPlan(date, [3, 1, 2, 1])
  assert.deepEqual(
    plan.map(p => p.period_type + p.page),
    ['day0', 'month0', 'year0', 'all0', 'day1', 'year1', 'day2'],
  )
  assert.deepEqual(
    plan.map(p => p.sequence),
    [1, 2, 3, 4, 5, 6, 7],
  )
  assert.throws(() => createPlan(date, [21, 1, 1, 1]))
  assert.equal(nextSlot(plan[0], at(1, 13)), at(1, 17))
  assert.equal(nextSlot(plan[0], at(1, 7)), at(1, 7))
})

for (const scenario of ['正常', '第 60 项重试', '第 60 项延误']) {
  test(scenario + '逐条跑完全日，验证每个时隙、写入分组和四榜首尾资料', async t => {
    const retry = scenario !== '正常'
    const late = scenario.endsWith('延误')
    const f = await fixture(t, (_, i) => {
      if (retry && i === 60) throw new Error('network')
      t.mock.timers.tick(i === 60 ? 8000 : (i % 11) * 1000)
    })
    assert.equal(f.requests.length, 0)
    assert.equal(f.deliveries.length, 1)
    assert.equal(f.deliveries[0].delaySeconds, 420)
    assert.equal(f.run().plan_id, '20,20,20,20,67,5')
    assert.equal(f.run().sequence, 1)
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM toplist_crawl_runs').get().n, 1)
    await f.scheduled()
    assert.equal(f.deliveries.length, 1)
    for (let i = 0; i < 80; i++) {
      const item = f.deliveries.shift()
      const page = Math.floor(i / 4),
        period = periods[i % 4]
      const planned = at(1, 7 + i * 5)
      assert.equal(item.time, planned + (late && i >= 60 ? 5 * 60_000 : 0))
      assert.equal(item.body.list_date, date)
      assert.equal(item.body.page, page)
      assert.equal(item.body.period_type, period)
      assert.equal(f.run().sequence, i + 1)
      assert.equal(f.run().not_before, item.time)
      assert.equal(await f.consume(item, item.time, retry && i === 59 ? 'retry' : 'ack'), 1)
      const request = f.requests.at(-1)
      assert.equal(request.url, `https://e-hentai.org/toplist.php?tl=${tl[i % 4]}${page ? '&p=' + page : ''}`)
      assert.ok(request.init.signal instanceof AbortSignal)
      assert.equal(request.init.redirect, 'manual')
      if (retry && i === 59) {
        const again = f.deliveries.shift()
        assert.equal(again.time, at(6, 3))
        assert.equal(again.body, item.body)
        assert.equal(again.attempts, 2)
        assert.equal(f.run().sequence, 60)
        assert.equal(await f.consume(again, late ? at(6, 9) : again.time), 1)
        assert.equal(f.requests.at(-1).url, request.url)
      }
      assert.equal(f.run().sequence, i + 2)
      assert.equal(f.run().status, i < 79 ? 'queued' : 'complete')
      assert.equal(f.run().failed_pages, 0)
      assert.equal(f.deliveries.length, i < 79 ? 1 : 0)
      if (i === 59 && !retry) assert.equal(f.deliveries[0].delaySeconds, 292)
      for (const rank of [page * 50 + 1, page * 50 + 50]) {
        const g = f.db.prepare('SELECT * FROM galleries WHERE gallery_id=?').get(rank)
        assert.deepEqual(
          [g.gallery_name, g.gallery_type, g.tags, g.tags_zh, g.gallery_length, g.updated_at],
          ['Title ' + rank, 'Art', 'a:test', 'a:译文', 38, null],
        )
        assert.equal(g.gallery_url, `https://e-hentai.org/g/${rank}/abcd/`)
        assert.equal(g.torrents_url, `https://e-hentai.org/gallerytorrents.php?gid=${rank}&t=abcd`)
        assert.equal(g.published_time, '2026-06-01')
        assert.equal(g.uploader, 'Author')
        assert.equal(g.preview_url, `https://ehgt.org/${rank}.webp`)
        assert.equal(g.created_at, date)
      }
    }
    assert.equal(f.requests.length, retry ? 81 : 80)
    assert.equal(new Set(f.requests.map(r => r.url)).size, 80)
    assert.equal(f.requests.at(-1).time, late ? at(7, 47) : at(7, 42))
    assert.equal(f.count(), 4000)
    const rankBatches = f.batches.filter(b => b[0][0].includes('insert into "toplist_items_'))
    assert.equal(rankBatches.length, 80)
    assert.ok(
      rankBatches.every(
        b =>
          b.length === 6
          && b.slice(0, 5).every(([, params]) => params === 50)
          && b[5][0].includes('update "toplist_crawl_runs"'),
      ),
    )
    assert.equal(f.batches.filter(b => b.length === 10 && b[0][0].includes('insert into "galleries"')).length, 400)
    assert.ok(f.batches.every(b => b.every(([, n]) => n <= 100)))
    for (const period of periods) {
      const rows = f.db
        .prepare(
          'SELECT rank,gallery_id,points FROM toplist_items_2026 WHERE list_date=? AND period_type=? ORDER BY rank',
        )
        .all(date, period)
      assert.deepEqual(
        rows.map(Object.values),
        Array.from({ length: 1000 }, (_, i) => [i + 1, i + 1, points(i + 1, period)]),
      )
    }
    assert.equal(f.logs.mock.calls.at(-1).arguments[1].status, 'complete')
    assert.equal(f.db.prepare('SELECT count(*) n FROM toplist_crawl_runs').get().n, 1)
    assert.equal(f.db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name='toplist_crawl_pages'").get().n, 0)
  })
}

test('同一页缺行、损坏积分、错误分页后补齐，缺画廊资料不影响积分，其他日期单独存', async t => {
  const f = await fixture(t, (_, i) => {
    if (i === 1) return new Response(html(0, 'day', n => ({ omit: n === 1, score: n === 2 ? '1,23' : undefined })))
    if (i === 2) return new Response(html(1))
    if (i === 3) return new Response(html(0, 'day', n => (n === 2 ? { title: '' } : {})))
    return new Response(html(0, 'day', n => ({ score: n })))
  })
  f.db.exec("INSERT INTO galleries(gallery_id,updated_at) VALUES(1,'2026-05-01')")
  await f.consume(undefined, undefined, 'retry')
  assert.deepEqual(Object.values(f.db.prepare('SELECT count(*),count(points) FROM toplist_items_2026').get()), [49, 48])
  assert.equal(f.db.prepare('SELECT points FROM toplist_items_2026 WHERE rank=2').get().points, null)
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.run().failure, 'wrong_page')
  assert.equal(f.count(), 49)
  await f.consume()
  assert.equal(f.run().sequence, 2)
  assert.equal(f.db.prepare('SELECT points FROM toplist_items_2026 WHERE rank=2').get().points, 998)
  assert.equal(f.db.prepare('SELECT updated_at FROM galleries WHERE gallery_id=1').get().updated_at, '2026-05-01')
  assert.equal(f.count(), 50)
  f.deliveries.length = 0
  f.tick(at(25))
  await f.scheduled()
  await f.consume()
  assert.equal(f.db.prepare('SELECT created_at FROM galleries WHERE gallery_id=1').get().created_at, null)
  assert.equal(f.db.prepare('SELECT created_at FROM galleries WHERE gallery_id=2').get().created_at, date)
  assert.deepEqual(
    f.db
      .prepare('SELECT list_date,points FROM toplist_items_2026 WHERE rank=1 ORDER BY list_date')
      .all()
      .map(Object.values),
    [
      [date, 999],
      ['2026-06-16', 1],
    ],
  )
})

test('积分缺失和资料校验失败互相独立，不覆盖已知值，错位或重复 ID 不能标为成功', async t => {
  const f = await fixture(
    t,
    (_, i) =>
      new Response(
        html(0, 'day', n => {
          if (i === 1) return { title: n === 1 ? '' : undefined, score: n === 2 ? '' : undefined }
          if (i === 2) return n === 2 ? { id: 1 } : {}
          if (i === 3) return n === 3 ? { id: 500 } : n === 4 ? { id: 600 } : {}
          return n === 5 ? { score: 99 } : {}
        }),
      ),
  )
  f.db.exec("INSERT INTO toplist_items_2026 VALUES(500,51,'2026-06-15','day',55)")
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.run().failure, 'missing_points')
  assert.equal(f.db.prepare('SELECT * FROM galleries WHERE gallery_id=1').get(), undefined)
  assert.equal(f.db.prepare('SELECT points FROM toplist_items_2026 WHERE gallery_id=1').get().points, 999)
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.run().failure, 'duplicate')
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.run().failure, 'rank_conflict')
  assert.equal(f.db.prepare('SELECT count(*) n FROM toplist_items_2026 WHERE gallery_id IN (500,600)').get().n, 1)
  await f.consume()
  assert.equal(f.logs.mock.calls.at(-1).arguments[1].failure, 'points_conflict')
  assert.equal(f.run().failed_pages, 1)
  assert.equal(f.db.prepare('SELECT points FROM toplist_items_2026 WHERE rank=5').get().points, 995)
  assert.equal(f.deliveries[0].body.period_type, 'month')
})

for (const [n, status, body = '<h1>Forbidden</h1>'] of [
  [1, 503],
  [41, 503],
  [80, 503],
  [1, 302],
  [1, 401],
  [1, 403],
  [1, 404],
  [1, 408],
  [41, 451],
  [1, 200, '<h1>Access denied</h1>'],
  [1, 200, 'Access denied'],
  [1, 200, '<div>Forbidden</div>'],
]) {
  const reason = status === 200 ? 'denied' : 'http_' + status
  test(`第 ${n} 项 HTTP ${status} ${body} 普通重试耗尽后只记当前页失败`, async t => {
    const f = await fixture(
      t,
      () => new Response(`<html><head><title>Notice</title></head><body>${body}</body></html>`, { status }),
    )
    const p = createPlan(date)[n - 1]
    f.db.prepare('UPDATE toplist_crawl_runs SET sequence=?,not_before=?').run(n, p.scheduled_at)
    Object.assign(f.deliveries[0].body, { page: p.page, period_type: p.period_type })
    f.deliveries[0].time = p.scheduled_at
    for (const delay of [60, 300, 900]) {
      await f.consume(undefined, undefined, 'retry')
      assert.equal(f.run().sequence, n)
      assert.equal(f.run().failure, reason)
      assert.equal(f.deliveries[0].delaySeconds, delay)
    }
    await f.consume()
    assert.equal(f.run().sequence, n + 1)
    assert.equal(f.run().failed_pages, 1)
    assert.equal(f.requests.length, 4)
    assert.equal(f.deliveries.length, n === 80 ? 0 : 1)
    if (n === 80) assert.equal(f.run().status, 'incomplete')
    else {
      assert.equal(f.run().status, 'queued')
      assert.equal(f.deliveries[0].body.period_type, 'month')
      assert.equal(f.deliveries[0].time, p.scheduled_at + 25 * 60_000)
    }
  })
}

test('第 3 组排名失败回滚整页和完成标记，平台重投单独恢复，已落库后超时可重放', async t => {
  const f = await fixture(t)
  f.db.exec(
    "CREATE TRIGGER fail_batch BEFORE INSERT ON toplist_items_2026 WHEN NEW.rank=21 BEGIN SELECT RAISE(ABORT,'batch failed'); END",
  )
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.count(), 0)
  assert.equal(f.run().sequence, 1)
  assert.equal(f.run().status, 'retry')
  assert.equal(f.run().failure, 'storage')
  assert.equal(f.deliveries[0].attempts, 2)
  f.db.exec('DROP TRIGGER fail_batch')
  const batch = f.env.DB.batch
  let fail = true
  f.env.DB.batch = statements => {
    const result = batch(statements)
    if (fail && statements[0].sql.includes('insert into "toplist_items_')) {
      fail = false
      throw new Error('D1 DB storage operation exceeded timeout')
    }
    return result
  }
  await f.consume()
  assert.equal(f.count(), 50)
  assert.equal(f.run().sequence, 2)
  assert.equal(f.requests.length, 2)
  assert.ok(f.requests[1].time - f.requests[0].time >= 5000)
  assert.equal(f.deliveries.length, 1)
})

test('提交后发送下一页失败或发送后记账失败，重投只补发，重复到达不重新抓', async t => {
  const f = await fixture(t)
  const first = f.deliveries.shift()
  const send = f.env.TOPLIST_QUEUE.send
  f.env.TOPLIST_QUEUE.send = async () => {
    throw new Error('queue down')
  }
  await f.consume(first, first.time, ['retry', 60])
  assert.equal(f.count(), 50)
  assert.equal(f.run().status, 'pending')
  assert.deepEqual(f.errors.mock.calls[0].arguments[1], { date, sequence: 2, sent: false })
  f.env.TOPLIST_QUEUE.send = send
  f.db.exec(
    "CREATE TRIGGER fail_ack BEFORE UPDATE OF status ON toplist_crawl_runs WHEN NEW.status='queued' BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  )
  assert.equal(await f.consume(first, at(1, 8), ['retry', 60]), 0)
  assert.ok(f.errors.mock.calls.some(c => c.arguments[1]?.sent === true))
  f.db.exec('DROP TRIGGER fail_ack')
  assert.equal(await f.consume(first, at(1, 9)), 0)
  assert.equal(await f.consume(first, at(1, 10)), 0)
  assert.equal(f.deliveries.length, 2)
  assert.equal(f.run().status, 'queued')
  assert.notEqual(f.deliveries[0].body.dispatch_id, f.deliveries[1].body.dispatch_id)
  assert.equal(await f.consume(), 0)
  assert.equal(await f.consume(), 1)
  assert.equal(f.count(), 100)
  assert.equal(f.deliveries.length, 1)
})

const limited = () => new Response('', { status: 429, headers: { 'Retry-After': '7200' } })

test('临时封禁和 429 遵守秒数或 HTTP 日期，第四次 429 后下一页也要等到冷却结束', async t => {
  const f = await fixture(t, (_, i) => {
    if (i === 1) return new Response('This IP address has been temporarily banned')
    if (i === 2) return limited()
    if (i > 4) return
    const until = i === 3 ? at(6, 7) : at(8, 8)
    return new Response('', { status: 429, headers: { 'Retry-After': new Date(until).toUTCString() } })
  })
  const first = f.deliveries.shift()
  await f.consume(first, first.time, 'retry')
  assert.equal(f.deliveries[0].time, at(2, 7))
  assert.equal(await f.consume(first, at(1, 20)), 0)
  assert.equal(await f.consume({ body: { ...first.body, period_type: 'month' } }, at(1, 20)), 0)
  assert.equal(await f.consume(f.deliveries[0], at(1, 30), ['retry', 2220]), 0)
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.deliveries[0].time, at(4, 7))
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.deliveries[0].time, at(6, 7))
  await f.consume()
  assert.equal(f.requests.length, 4)
  assert.deepEqual([f.run().status, f.run().sequence, f.run().failed_pages], ['queued', 2, 1])
  assert.equal(f.run().not_before, at(8, 12))
  assert.equal(f.deliveries.length, 1)
  assert.equal(f.deliveries[0].body.period_type, 'month')
  assert.equal(f.deliveries[0].time, at(8, 12))
  assert.equal(await f.consume(first, at(7)), 0)
  assert.equal(await f.consume(f.deliveries[0], at(8, 7), ['retry', 300]), 0)
  assert.equal(await f.consume(), 1)
  assert.equal(f.requests[4].time, at(8, 12))
  assert.equal(f.run().sequence, 3)
  assert.equal(f.run().failed_pages, 1)
  assert.equal(f.deliveries[0].time, at(8, 17))
})

test('连续四次临时封禁只跳过当页，下一页按最后一次封禁冷却一小时', async t => {
  const f = await fixture(t, () => new Response('This IP address has been temporarily banned'))
  for (const hour of [2, 3, 4]) {
    await f.consume(undefined, undefined, 'retry')
    assert.equal(f.run().failure, 'temporary_ban')
    assert.equal(f.deliveries[0].time, at(hour, 7))
  }
  await f.consume()
  assert.equal(f.requests.length, 4)
  assert.deepEqual([f.run().status, f.run().sequence, f.run().failed_pages], ['queued', 2, 1])
  assert.equal(f.deliveries.length, 1)
  assert.equal(f.deliveries[0].body.period_type, 'month')
  assert.equal(f.deliveries[0].time, at(5, 7))
})

test('429 冷却超出当日时停止，已有数据和缺页可核对', async t => {
  const f = await fixture(t, (_, i) =>
    i === 1 ? undefined : new Response('', { status: 429, headers: { 'Retry-After': '86400' } }),
  )
  await f.consume()
  const second = f.deliveries.shift()
  await f.consume(second)
  assert.equal(f.run().failure, 'http_429')
  assert.equal(f.run().status, 'stopped')
  assert.equal(f.run().sequence, 2)
  assert.equal(f.count(), 50)
  assert.equal(await f.consume(second), 0)
  assert.equal(f.deliveries.length, 0)
})

test('第四次限流后当日已无可用时隙，记录失败页并禁止跨日请求', async t => {
  const f = await fixture(t, limited)
  const first = f.deliveries.shift()
  await f.consume({ ...first, attempts: 4 }, at(22))
  assert.deepEqual(
    [f.run().status, f.run().failure, f.run().sequence, f.run().failed_pages],
    ['stopped', 'no_slot', 2, 1],
  )
  assert.equal(f.deliveries.length, 0)
  assert.equal(f.requests.length, 1)
})

test('末页第四次限流后以不完整结束，不再投递', async t => {
  const f = await fixture(t, limited)
  const last = createPlan(date).at(-1)
  f.db.prepare('UPDATE toplist_crawl_runs SET sequence=?,not_before=?').run(last.sequence, last.scheduled_at)
  const { body } = f.deliveries.shift()
  await f.consume({ body: { ...body, period_type: last.period_type, page: last.page }, attempts: 4 }, at(23, 50))
  assert.deepEqual([f.run().status, f.run().sequence, f.run().failed_pages], ['incomplete', 81, 1])
  assert.equal(f.deliveries.length, 0)
  assert.equal(f.requests.length, 1)
})

for (const [scenario, sequence, attempts, status] of [
  ['首次限流', 1, 1, 'stopped'],
  ['第四次限流', 1, 4, 'stopped'],
  ['末页第四次限流', 80, 4, 'incomplete'],
  ['读取响应跨日', 80, 1, 'stopped'],
]) {
  test(`${scenario}后新归档日沿用冷却截止时间，只抓新榜`, async t => {
    const until = at(26, 50)
    const f = await fixture(t, (_, i) => {
      if (i !== 1) return
      if (scenario === '读取响应跨日') t.mock.timers.tick(2000)
      return new Response('', { status: 429, headers: { 'Retry-After': new Date(until).toUTCString() } })
    })
    const page = createPlan(date)[sequence - 1]
    f.db.prepare('UPDATE toplist_crawl_runs SET sequence=?,not_before=?').run(sequence, page.scheduled_at)
    const first = f.deliveries.shift()
    Object.assign(first.body, { page: page.page, period_type: page.period_type })
    await f.consume({ ...first, attempts }, scenario === '读取响应跨日' ? at(23, 59, 59) : at(20, 50))
    assert.equal(f.run().status, status)
    assert.equal(f.deliveries.length, 0)
    f.tick(at(25))
    await f.scheduled()
    const next = f.deliveries.shift()
    assert.equal(next.time, at(26, 52))
    assert.equal(next.body.list_date, '2026-06-16')
    assert.equal(next.body.period_type, 'day')
    assert.equal(next.body.page, 0)
    assert.equal(await f.consume(next, next.time - 1000, ['retry', 1]), 0)
    assert.equal(await f.consume(next), 1)
    assert.equal(f.count(), 50)
    assert.equal(f.db.prepare('SELECT DISTINCT list_date FROM toplist_items_2026').get().list_date, '2026-06-16')
  })
}

test('临时封禁可覆盖整个次日，隔日启动和人工恢复都向上取冷却后的首个时隙', async t => {
  const f = await fixture(
    t,
    () => new Response('This IP address has been temporarily banned', { headers: { 'Retry-After': '108060' } }),
  )
  // 20:50 加 30 小时 1 分钟，隔日 02:51 才能恢复。
  await f.consume(undefined, at(20, 50))
  f.tick(at(25))
  await f.scheduled()
  assert.equal(f.run('2026-06-16').status, 'stopped')
  assert.equal(f.deliveries.length, 0)
  f.tick(at(49))
  await worker.queue({ queue: 'ehentai-toplist-archive', messages: [makeMessage('crawl-toplists')] }, f.env)
  await f.scheduled()
  assert.equal(f.requests.length, 1)
  assert.equal(f.deliveries.length, 1)
  assert.equal(f.deliveries[0].time, at(50, 52))
})

test('午夜人工启动已发出新榜消息，旧请求随后返回 429 时仍需重新核对冷却', async t => {
  const f = await fixture(t, async (_, i) => {
    if (i !== 1) return new Response(html())
    f.tick(at(24, 0, 1))
    await worker.queue({ queue: 'ehentai-toplist-archive', messages: [makeMessage('crawl-toplists')] }, f.env)
    f.tick(at(24, 0, 2))
    return new Response('', { status: 429, headers: { 'Retry-After': '10800' } })
  })
  await f.consume(undefined, at(23, 59, 59))
  assert.equal(f.run().status, 'stopped')
  assert.equal(f.deliveries[0].time, at(25, 7))
  assert.equal(await f.consume(undefined, undefined, 'retry'), 0)
  assert.equal(f.deliveries[0].time, at(27, 2))
  assert.equal(f.run('2026-06-16').not_before, at(27, 2))
  assert.equal(await f.consume(), 1)
  assert.equal(f.count(), 50)
})

test('UTC 结算前最后一个时隙后不集中补抓；响应跨日不写入旧榜', async t => {
  const f = await fixture(t, (_, i) => {
    if (i === 2) t.mock.timers.tick(3000)
  })
  await f.consume(undefined, at(23, 59))
  assert.equal(f.run().failure, 'no_slot')
  assert.equal(f.count(), 50)
  f.tick(at(25))
  await f.scheduled()
  await f.consume(undefined, at(47, 59, 59))
  assert.equal(f.count(), 50)
  assert.equal(f.run('2026-06-16').failure, 'expired')
  assert.equal(f.deliveries.length, 0)
})

test('旧消息按原日期幂等启动，其他任务仍入原队列，提前、非法及过期消息不请求', async t => {
  const f = await fixture(t, undefined, false)
  const legacy = [makeMessage('crawl-toplists', at(-1)), makeMessage('crawl-toplists'), makeMessage('crawl-toplists')]
  await worker.queue({ queue: 'ehentai-toplist-archive', messages: legacy }, f.env)
  assert.ok(legacy.every(message => message.actions.join() === 'ack'))
  assert.equal(f.deliveries.length, 1)
  const first = f.deliveries.shift()
  assert.equal(await f.consume(first, at(1), ['retry', 420]), 0)
  for (const invalid of [
    { page: 20 },
    { page: -1 },
    { version: 1 },
    { attempt: 1 },
    { period_type: 'week' },
    { plan_id: '4,4,4,4' },
    { url: 'invalid' },
    { cookie: 'invalid' },
    { html: 'invalid' },
  ]) {
    assert.equal(await f.consume({ body: { ...first.body, ...invalid } }, at(1, 7)), 0)
  }
  for (const cron of ['15 * * * *', '0 */3 * * *', '0 13 * * 1']) await f.scheduled(cron)
  assert.deepEqual(f.other, ['update-gallery', 'sync-preview-assets', 'crawl-tags-translation'])
  assert.equal(await f.consume(first, at(24)), 0)
  assert.equal(f.run().failure, 'expired')
  assert.equal(f.requests.length, 0)
})

test('异常批量投递也只抓一页，队列丢消息后同日从未完成页恢复', async t => {
  const f = await fixture(t)
  const first = f.deliveries.shift()
  f.tick(first.time)
  const messages = [makeMessage(first.body), makeMessage({ ...first.body, period_type: 'month' })]
  await worker.queue({ queue: TOPLIST_QUEUE_NAME, messages }, f.env)
  assert.equal(f.requests.length, 1)
  assert.deepEqual(
    messages.map(m => m.actions),
    [['ack'], [['retry', undefined]]],
  )
  f.deliveries.length = 0
  f.tick(at(1, 36))
  await f.scheduled()
  assert.equal(f.deliveries[0].body.period_type, 'month')
  assert.equal(f.deliveries[0].time, at(1, 37))
  await f.consume()
  assert.equal(f.requests.length, 2)
})

test('FetchProxy RPC 兼容旧回执，重建后仍可读取，非法回执不能覆盖或放行', async () => {
  const state = proxyState()
  const proxy = new FetchProxy(state)
  const previous = { claim_id: crypto.randomUUID(), not_before: at(1, 8) }
  await state.storage.put('toplistRetry', previous)
  assert.deepEqual(await proxy.getRetryProof(), previous)

  const current = { claim_id: crypto.randomUUID(), not_before: at(3, 8) }
  await proxy.saveRetryProof(current)
  await assert.rejects(proxy.saveRetryProof({ ...current, claim_id: 'invalid' }))
  await assert.rejects(proxy.saveRetryProof({ ...current, not_before: 0 }))
  await assert.rejects(proxy.saveRetryProof({ ...current, extra: 'unexpected' }))
  assert.deepEqual(await new FetchProxy(state).getRetryProof(), current)
  assert.equal(await new FetchProxy(proxyState()).getRetryProof(), undefined)

  await state.storage.put('toplistRetry', { ...current, not_before: 'invalid' })
  assert.equal(await proxy.getRetryProof(), undefined)
})

test('FetchProxy 的旧 HTTP 地址不能再读写回执，也不会向外转发', async t => {
  const proxy = new FetchProxy(proxyState())
  const outgoing = t.mock.method(globalThis, 'fetch', async () => new Response('unexpected'))
  const url = 'https://internal/toplist-retry'
  const body = JSON.stringify({ claim_id: crypto.randomUUID(), not_before: at(1, 8) })
  assert.equal((await proxy.fetch(new Request(url, { method: 'PUT', body }))).status, 403)
  assert.equal((await proxy.fetch(new Request(url))).status, 403)
  assert.equal(await proxy.getRetryProof(), undefined)
  assert.equal(outgoing.mock.callCount(), 0)
})

test('FetchProxy 在等待和出站前拒绝未授权的目标和方法', async t => {
  const state = proxyState()
  const proxy = new FetchProxy(state)
  const outgoing = t.mock.method(globalThis, 'fetch', async () => new Response('unexpected'))
  const read = t.mock.method(state.storage, 'get')
  for (const [target, method = 'GET'] of [
    ['invalid'],
    ['https://example.org/a'],
    ['http://ehgt.org/a'],
    ['https://ehgt.org:8443/a'],
    ['https://ehgt.org.example.org/a'],
    ['https://user@ehgt.org/a'],
    ['https://ehgt.org/a', 'POST'],
    ['http://e-hentai.org/toplist.php'],
    ['https://e-hentai.org:8443/toplist.php'],
    ['https://e-hentai.org/g/1/token/'],
    ['https://e-hentai.org/toplist.php', 'POST'],
    ['https://api.e-hentai.org/api.php'],
    ['https://api.e-hentai.org/other', 'POST'],
    ['https://api.e-hentai.org:8443/api.php', 'POST'],
    ['https://cloudflare.com/cdn-cgi/trace', 'POST'],
    ['https://cloudflare.com/other'],
  ]) {
    const url = new URL('https://internal/fetch-proxy')
    url.searchParams.set('to', target)
    url.searchParams.set('date', new Date().toISOString().slice(0, 10))
    const response = await proxy.fetch(new Request(url, { method }))
    assert.ok(response.status === 400 || response.status === 403, method + ' ' + target)
  }
  assert.equal(outgoing.mock.callCount(), 0)
  assert.equal(read.mock.callCount(), 0)
})

test('FetchProxy 强制手动处理跳转，仅榜单携带 Cookie，匿名详情保留 JSON 正文', async t => {
  const proxy = new FetchProxy(proxyState())
  const requests = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    requests.push(new Request(input, init))
    return Response.redirect('https://example.org/other', 302)
  })
  const body = JSON.stringify({ method: 'gdata', gidlist: [[1, 'token']] })
  for (const [target, method, payload] of [
    ['https://ehgt.org:443/w/cover.webp', 'GET'],
    ['https://api.e-hentai.org/api.php', 'POST', body],
    ['https://cloudflare.com/cdn-cgi/trace', 'GET'],
    ['https://e-hentai.org/toplist.php?tl=15&p=2', 'GET'],
  ]) {
    const url = new URL('https://internal/fetch-proxy')
    url.searchParams.set('to', target)
    url.searchParams.set('date', new Date().toISOString().slice(0, 10))
    const response = await proxy.fetch(
      new Request(url, {
        method,
        headers: { 'Cookie': 'star=test', 'Authorization': 'Bearer test', 'Content-Type': 'application/json' },
        body: payload,
        redirect: 'follow',
      }),
    )
    assert.equal(response.status, 302)
    const request = requests.at(-1)
    assert.equal(request.url, new URL(target).href)
    assert.equal(request.method, method)
    assert.equal(request.redirect, 'manual')
    assert.equal(request.headers.get('Cookie'), target.startsWith('https://e-hentai.org/') ? 'star=test' : null)
    assert.equal(request.headers.has('Authorization'), false)
    if (payload) {
      assert.equal(request.headers.get('Content-Type'), 'application/json')
      assert.equal(await request.text(), payload)
    }
  }
  assert.equal(requests.length, 4)
})

test('FetchProxy 把客户端取消传给出站请求和正文读取', async t => {
  const controller = new AbortController()
  const proxy = new FetchProxy(proxyState())
  let outgoing
  t.mock.method(globalThis, 'fetch', async (req, init) => {
    outgoing = init.signal
    return new Response(
      new ReadableStream({
        start(c) {
          outgoing.addEventListener('abort', () => c.error(outgoing.reason))
        },
      }),
    )
  })
  const response = await proxy.fetch(
    new Request(
      'https://internal/fetch-proxy?date='
        + new Date().toISOString().slice(0, 10)
        + '&to=https%3A%2F%2Fe-hentai.org%2Ftoplist.php',
      {
        signal: controller.signal,
      },
    ),
  )
  const reading = response.text()
  controller.abort()
  assert.equal(outgoing.aborted, true)
  await assert.rejects(reading, { name: 'AbortError' })
})

test('沿用 D1 冻结的缩减计划，拒绝未安排的页和已完成消息', async t => {
  const f = await fixture(t, undefined, false)
  const plan = createPlan(date, [1, 2, 1, 1])
  f.db
    .prepare('INSERT INTO toplist_crawl_runs(list_date,plan_id,not_before) VALUES(?,?,?)')
    .run(date, plan[0].plan_id, plan[0].scheduled_at)
  await f.scheduled()
  const first = f.deliveries[0]
  assert.equal(await f.consume({ body: { ...first.body, page: 1 } }, first.time), 0)
  for (let i = 0; i < 5; i++) await f.consume()
  assert.equal(f.count(), 250)
  assert.equal(f.requests.at(-1).period, 'month')
  assert.equal(f.requests.at(-1).page, 1)
  assert.equal(f.deliveries.length, 0)
  assert.equal(f.run().status, 'complete')
  assert.equal(f.run().sequence, 6)
  assert.equal(await f.consume(first, at(4)), 0)
})

test('发布前已入队的第 60 页迟到后仍按原 15 分钟排期推进，次日才切换到 5 分钟', async t => {
  const f = await fixture(t, undefined, false)
  const dispatch_id = crypto.randomUUID()
  const plan_id = '20,20,20,20'
  f.db
    .prepare(`INSERT INTO toplist_crawl_runs(list_date,plan_id,sequence,not_before,status,dispatch_id)
      VALUES(?,?,60,?,'queued',?)`)
    .run(date, plan_id, at(15, 50), dispatch_id)
  f.tick(at(15, 49))
  await f.scheduled()
  assert.equal(f.deliveries.length, 0)

  // 第 61 项原定 16:05，错过后应顺延至 16:20。
  const body = { version: 2, list_date: date, period_type: 'all', page: 14, plan_id, dispatch_id }
  assert.equal(await f.consume({ body }, at(16, 8)), 1)
  assert.equal(f.deliveries[0].time, at(16, 20))
  assert.equal(f.deliveries[0].body.plan_id, plan_id)
  await f.consume()
  assert.equal(f.deliveries.shift().time, at(16, 35))

  f.tick(at(25))
  await f.scheduled()
  assert.equal(f.deliveries[0].time, at(25, 7))
  await f.consume()
  assert.equal(f.deliveries[0].time, at(25, 12))
})

test('请求和读取正文使用同一个 30 秒超时，超时只重投当前页', async t => {
  const controller = new AbortController()
  const timeout = t.mock.method(AbortSignal, 'timeout', () => controller.signal)
  // 先交付部分正文，等读取下一块才触发原请求的超时。
  const f = await fixture(t, ({ init }) => {
    const body = new ReadableStream({
      type: 'bytes',
      start(stream) {
        stream.enqueue(new TextEncoder().encode('<table>'))
      },
      pull() {
        controller.abort()
        init.signal.throwIfAborted()
      },
    })
    return new Response(body)
  })
  await f.consume(undefined, undefined, 'retry')
  assert.equal(timeout.mock.calls[0].arguments[0], 30000)
  assert.equal(f.run().failure, 'timeout')
  const sample = f.logs.mock.calls.find(call => call.arguments[0].message === 'crawler.download').arguments[0]
  assert.equal(sample.bytesRead, 7)
  assert.equal(sample.records, null)
  assert.equal(f.count(), 0)
  assert.equal(f.deliveries[0].attempts, 2)
  assert.equal(f.deliveries[0].delaySeconds, 60)
})

test('代理只延后紧随榜单的补全请求，避免两个队列同时出站', async t => {
  const proxy = new FetchProxy(proxyState())
  t.mock.timers.enable({ apis: ['Date'], now: at(1, 5) })
  const waits = []
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    waits.push(ms)
    t.mock.timers.tick(ms)
    callback()
  })
  t.mock.method(globalThis, 'fetch', async () => new Response('ok'))
  const send = (target, method = 'GET') =>
    proxy.fetch(
      new Request('https://internal/fetch-proxy?date=' + date + '&to=' + encodeURIComponent(target), { method }),
    )
  await send('https://e-hentai.org/toplist.php?tl=15')
  t.mock.timers.tick(1250)
  assert.equal((await send('https://api.e-hentai.org/api.php', 'POST')).status, 200)
  assert.deepEqual(waits, [3750])
  await send('https://ehgt.org/image.webp')
  assert.deepEqual(waits, [3750])
})

test('在元旦按 scheduledTime 归档到新分区，不允许去年遗留消息混入', async t => {
  const f = await fixture(t, undefined, false)
  const start = Date.UTC(2027, 0, 1, 1)
  const { readFileSync } = await import('node:fs')
  const template = readFileSync(new URL('../../../packages/db/sql/create-toplist-table.sql', import.meta.url), 'utf8')
  f.db.exec(template.replaceAll('{YEAR}', '2027'))
  f.tick(start + 10000)
  await f.scheduled('0 1 * * *', start - 86400000)
  assert.equal(f.deliveries.length, 0)
  await f.scheduled('0 1 * * *', start)
  assert.equal(f.deliveries[0].delaySeconds, 410)
  await f.consume()
  assert.equal(f.count(), 0)
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM toplist_items_2027 WHERE list_date='2027-01-01'").get().n, 50)
})

test('下一次计划时刻不足五秒时顺延，D1 写入前跨 UTC 零点则放弃排名', async t => {
  const f = await fixture(t)
  await f.consume(undefined, at(1, 11, 58))
  assert.equal(f.deliveries[0].time, at(1, 17))
  f.env.KV.get = async () => {
    f.tick(at(24))
    return new Map()
  }
  await f.consume(undefined, at(23, 59, 59))
  assert.equal(f.run().failure, 'expired')
  assert.equal(f.count(), 50)
})

test('并发 Cron 和旧队列只启动一次，迟到的恢复不能回退序号或重复请求', async t => {
  const f = await fixture(t, undefined, false)
  const legacy = () =>
    worker.queue({ queue: 'ehentai-toplist-archive', messages: [makeMessage('crawl-toplists')] }, f.env)
  await Promise.all([f.scheduled(), legacy(), legacy()])
  assert.equal(f.deliveries.length, 1)
  const first = f.deliveries.shift()
  const send = f.env.TOPLIST_QUEUE.send
  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  let entered
  const sending = new Promise(resolve => {
    entered = resolve
  })
  f.env.TOPLIST_QUEUE.send = async (body, options) => {
    await send(body, options)
    entered()
    await gate
  }
  f.tick(at(1, 23))
  const recovery = legacy()
  await sending
  f.env.TOPLIST_QUEUE.send = send
  const recovered = f.deliveries.shift()
  assert.notEqual(recovered.body.dispatch_id, first.body.dispatch_id)
  assert.equal(await f.consume(first, at(1, 24)), 0)
  // 发送已成功但旧任务还在等待返回。合法的新消息可能已到达并完成。
  assert.equal(await f.consume(recovered), 1)
  release()
  await recovery
  assert.equal(f.run().sequence, 2)
  assert.equal(f.run().status, 'queued')
  assert.equal(f.deliveries.length, 1)
  assert.equal(await f.consume(recovered, recovered.time + 2000), 0)
  assert.equal(f.requests.length, 1)
})

test('消费者读到 pending 后发送方先记为 queued，同一投递仍能认领且只处理一次', async t => {
  const f = await fixture(t, undefined, false)
  const { promise: claiming, resolve: reached } = Promise.withResolvers()
  const { promise: queued, resolve: release } = Promise.withResolvers()
  const prepare = f.env.DB.prepare
  // 在读状态和真正执行认领 SQL 之间让发送方完成记账。
  f.env.DB.prepare = sql => {
    const statement = prepare(sql)
    if (!sql.includes('returning')) return statement
    return {
      bind(...params) {
        const bound = statement.bind(...params)
        if (params[0] !== 'fetching') return bound
        return {
          ...bound,
          async raw() {
            reached()
            await queued
            return bound.raw()
          },
        }
      },
    }
  }
  const send = f.env.TOPLIST_QUEUE.send
  let first, consuming
  f.env.TOPLIST_QUEUE.send = async (body, options) => {
    assert.equal(options.delaySeconds, 0)
    f.env.TOPLIST_QUEUE.send = send
    first = { body, time: Date.now() }
    consuming = f.consume(first)
    await claiming
    assert.equal(f.run().status, 'pending')
  }
  f.tick(at(1, 7))
  await f.scheduled('0 1 * * *', at(1))
  assert.equal(f.run().status, 'queued')
  release()
  assert.equal(await consuming, 1)
  assert.equal(await f.consume(first), 0)
  assert.equal(f.count(), 50)
  assert.equal(f.run().sequence, 2)
  assert.equal(f.deliveries.length, 1)
})

// 必须先执行认领 SQL 再丢失回包。可选的读取故障持续到本次消费结束。
function loseClaimResponse(f, failRead = false) {
  const prepare = f.env.DB.prepare
  let errors = 0
  f.env.DB.prepare = sql => {
    if (failRead && errors && sql.startsWith('select')) throw new Error('read unavailable')
    const statement = prepare(sql)
    if (!sql.includes('returning')) return statement
    return {
      bind(...params) {
        const bound = statement.bind(...params)
        if (params[0] !== 'fetching') return bound
        return {
          ...bound,
          raw() {
            const rows = bound.raw()
            if (rows.length) {
              errors++
              throw new Error('D1 DB storage operation exceeded timeout')
            }
            return rows
          },
        }
      },
    }
  }
  return () => {
    f.env.DB.prepare = prepare
    return errors
  }
}

test('认领已成功但 D1 回包超时时回读确认，不会提前扣掉四次请求', async t => {
  const f = await fixture(t)
  const restore = loseClaimResponse(f)
  for (let i = 0; i < 4; i++) assert.equal(await f.consume(), 1)
  assert.equal(restore(), 4)
  assert.equal(f.run().sequence, 5)
  assert.equal(f.run().failed_pages, 0)
  assert.equal(f.count(), 200)
})

test('认领已提交但回包超时且随后读取失败，第二次投递前 D1 恢复', async t => {
  const f = await fixture(t)
  const restore = loseClaimResponse(f, true)
  assert.equal(await f.consume(undefined, undefined, 'retry'), 0)
  assert.equal(restore(), 1)
  assert.equal(f.run().status, 'fetching')
  assert.equal(f.deliveries[0].time, at(1, 8))
  assert.equal(await f.consume(), 1)
  assert.equal(f.requests[0].time, at(1, 8))
  assert.deepEqual([f.run().status, f.run().sequence], ['queued', 2])
  assert.equal(f.deliveries.length, 1)
  assert.equal(f.deliveries[0].time, at(1, 12))
})

test('连续四次读取失败耗尽投递，5 分钟排期仍须到期满 15 分钟才可补投', async t => {
  const f = await fixture(t)
  const first = f.deliveries.shift()
  const prepare = f.env.DB.prepare
  f.env.DB.prepare = () => {
    throw new Error('read unavailable')
  }
  for (let attempts = 1; attempts <= 4; attempts++) {
    assert.equal(await f.consume({ ...first, attempts }, at(1, 6 + attempts), ['retry', 60]), 0)
  }
  f.env.DB.prepare = prepare
  assert.equal(f.errors.mock.calls.filter(c => c.arguments[0].includes('budget exhausted')).length, 1)
  assert.equal(f.errors.mock.calls.filter(c => c.arguments[0].includes('read failed before request')).length, 4)
  assert.deepEqual([f.run().status, f.run().sequence], ['queued', 1])
  assert.equal(f.deliveries.length, 0)
  f.tick(at(1, 21, 59))
  await f.scheduled()
  assert.equal(f.deliveries.length, 0)
  f.tick(at(1, 22))
  await f.scheduled()
  assert.equal(f.deliveries.length, 1)
  assert.equal(f.deliveries[0].time, at(1, 22))
  assert.notEqual(f.deliveries[0].body.dispatch_id, first.body.dispatch_id)
  assert.equal(await f.consume(first, at(1, 22)), 0)
  assert.equal(await f.consume(), 1)
  assert.equal(f.run().sequence, 2)
  assert.equal(f.deliveries[0].time, at(1, 27))
})

test('只按 Queue 的 attempts 退避，提前送达的旧副本不触发新链', async t => {
  const f = await fixture(t, () => new Response('', { status: 503 }))
  const first = f.deliveries.shift()
  assert.equal(Object.hasOwn(first.body, 'attempt'), false)
  await f.consume({ ...first, attempts: 2 }, first.time, 'retry')
  assert.equal(f.deliveries[0].delaySeconds, 300)
  assert.equal(f.run().not_before, at(1, 12))
  assert.equal(await f.consume(first, at(1, 8)), 0)
  assert.equal(f.deliveries.length, 1)
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.deliveries[0].delaySeconds, 900)
  await f.consume()
  assert.equal(f.run().failed_pages, 1)
  assert.equal(f.deliveries[0].body.period_type, 'month')
})

for (const [status, delay] of [
  [403, 60],
  [451, 60],
  [429, 7200],
]) {
  test(`HTTP ${status} 遇到 D1 批写失败仍按原消息退避，恢复后继续下一榜`, async t => {
    const f = await fixture(t, (_, i) => {
      if (i !== 1) return
      const headers = status === 429 ? { 'Retry-After': '7200' } : {}
      return new Response('', { status, headers })
    })
    const batch = f.env.DB.batch
    f.env.DB.batch = () => {
      throw new Error('D1 batch unavailable')
    }
    const first = f.deliveries.shift()
    await f.consume(first, first.time, 'retry')
    f.env.DB.batch = batch
    f.tick(at(1, 7, 30))
    await f.scheduled()
    assert.equal(await f.consume(first, at(1, 7, 31)), 0)
    assert.equal(f.deliveries.length, 1)
    assert.equal(f.deliveries[0].time, first.time + delay * 1000)
    assert.equal(f.deliveries[0].attempts, 2)
    assert.equal(f.deliveries[0].body, first.body)
    await f.consume()
    assert.equal(f.requests[1].time, first.time + delay * 1000)
    assert.equal(f.requests[0].url, f.requests[1].url)
    assert.equal(f.run().failed_pages, 0)
    assert.equal(f.deliveries[0].body.period_type, 'month')
    assert.equal(f.deliveries[0].time, status === 429 ? at(3, 12) : at(1, 12))
  })
}

function rejectRunWrites(f) {
  f.db.exec(
    "CREATE TRIGGER reject_state BEFORE UPDATE ON toplist_crawl_runs WHEN OLD.status='fetching' BEGIN SELECT RAISE(ABORT,'unavailable'); END",
  )
  return () => f.db.exec('DROP TRIGGER reject_state')
}

test('跨日 429 遇到 D1 写入中断，次日按旧认领的代理回执顺延首条消息', async t => {
  const f = await fixture(t, (_, i) =>
    i === 1 ? new Response('', { status: 429, headers: { 'Retry-After': '21600' } }) : undefined,
  )
  const restore = rejectRunWrites(f)
  await f.consume(undefined, at(20, 50), 'retry')
  assert.equal(f.run().status, 'fetching')
  assert.deepEqual(await f.state.storage.get('toplistRetry'), {
    claim_id: f.run().claim_id,
    not_before: at(26, 50),
  })
  restore()
  const old = f.deliveries.shift()
  f.tick(at(25))
  await f.scheduled()
  assert.equal(f.run().failure, 'expired')
  assert.equal(f.deliveries[0].time, at(26, 52))
  assert.equal(await f.consume(old, at(25, 1)), 0)
  assert.equal(await f.consume(), 1)
  assert.deepEqual(
    f.requests.map(request => request.time),
    [at(20, 50), at(26, 52)],
  )
})

for (const [status, delays, next] of [
  [403, [60, 300, 900], at(1, 32)],
  [429, [7200, 7200, 7200], at(9, 7)],
]) {
  test(`HTTP ${status} 第四次失败没有排名待写，D1 批写不可用时仍可单独记账并续跑`, async t => {
    const f = await fixture(t, status === 429 ? limited : () => new Response('', { status }))
    f.env.DB.batch = () => {
      throw new Error('batch unavailable')
    }
    for (const delay of delays) {
      await f.consume(undefined, undefined, 'retry')
      assert.equal(f.deliveries[0].delaySeconds, delay)
    }
    await f.consume()
    assert.equal(f.requests.length, 4)
    assert.deepEqual([f.run().sequence, f.run().failed_pages], [2, 1])
    assert.equal(f.deliveries.length, 1)
    assert.equal(f.deliveries[0].body.period_type, 'month')
    assert.equal(f.run().not_before, next)
    assert.equal(f.deliveries[0].time, next)
  })
}

test('代理出站后断开且 D1 写入中断，不能把未知响应当作普通 502 放行', async t => {
  const f = await fixture(t)
  const outgoing = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('network')
  })
  f.env.FETCH_DO.get = () => proxyStub(f.state)
  const restore = rejectRunWrites(f)
  await f.consume(undefined, undefined, 'retry')
  restore()
  assert.equal(f.run().status, 'fetching')
  assert.equal(await f.state.storage.get('toplistRetry'), undefined)
  await f.consume()
  assert.equal(outgoing.mock.callCount(), 1)
  assert.equal(f.run().failure, 'unconfirmed_response')
  assert.equal(f.deliveries.length, 0)
})

for (const status of [403, 451, 429]) {
  test(`HTTP ${status} 后全部 D1 写入中断，原消息凭匹配的回执到时恢复`, async t => {
    const f = await fixture(t, (_, i) =>
      i === 1 ? (status === 429 ? limited() : new Response('', { status })) : undefined,
    )
    const restore = rejectRunWrites(f)
    await f.consume(undefined, undefined, 'retry')
    const due = status === 429 ? at(3, 7) : at(1, 8)
    assert.equal(f.run().status, 'fetching')
    assert.equal(f.run().sequence, 1)
    assert.equal(f.deliveries[0].time, due)
    restore()
    f.tick(status === 429 ? at(1, 45) : at(1, 7, 30))
    await f.scheduled()
    assert.equal(f.deliveries.length, 1)
    assert.equal(await f.consume(f.deliveries[0], due - 1000, ['retry', 1]), 0)
    assert.equal(await f.consume(), 1)
    assert.deepEqual(
      f.requests.map(r => r.time),
      [at(1, 7), due],
    )
    assert.equal(f.run().sequence, 2)
    assert.equal(f.deliveries.length, 1)
    assert.equal(f.deliveries[0].time, status === 429 ? at(3, 12) : at(1, 12))
  })
}

test('限流后全部 D1 写入中断且回执丢失，按 Retry-After 延后，未知结果保守停抓', async t => {
  const f = await fixture(t, limited)
  const restore = rejectRunWrites(f)
  f.state.storage.put = async () => {
    throw new Error('unavailable')
  }
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.run().status, 'fetching')
  assert.equal(f.deliveries[0].delaySeconds, 7200)
  restore()
  f.tick(at(1, 45))
  await f.scheduled()
  assert.equal(f.deliveries.length, 1)
  assert.equal(await f.consume(), 0)
  assert.equal(f.run().status, 'stopped')
  assert.equal(f.run().failure, 'unconfirmed_response')
  assert.equal(f.run().sequence, 1)
  assert.equal(f.requests.length, 1)
  assert.equal(f.deliveries.length, 0)
})

test('D1 写入中断后，重投时 RPC 读取回执失败则停止本轮，不再访问原站', async t => {
  const f = await fixture(t, limited)
  const restore = rejectRunWrites(f)
  await f.consume(undefined, undefined, 'retry')
  restore()
  assert.equal((await f.state.storage.get('toplistRetry')).claim_id, f.run().claim_id)
  t.mock.method(f.state.storage, 'get', async () => {
    throw new Error('unavailable')
  })
  assert.equal(await f.consume(), 0)
  assert.equal(f.run().failure, 'unconfirmed_response')
  assert.equal(f.run().status, 'stopped')
  assert.equal(f.requests.length, 1)
})

test('同一消息上次的回执不能放行本次限流，拒绝重复或提前的请求', async t => {
  const f = await fixture(t, (_, i) => (i === 1 ? new Response('', { status: 503 }) : limited()))
  const restore = rejectRunWrites(f)
  await f.consume(undefined, undefined, 'retry')
  const first = f.run()
  restore()
  f.state.storage.put = async () => {
    throw new Error('unavailable')
  }
  const batch = f.env.DB.batch
  f.env.DB.batch = () => {
    throw new Error('unavailable')
  }
  f.db.exec(
    "CREATE TRIGGER reject_retry BEFORE UPDATE ON toplist_crawl_runs WHEN NEW.status='retry' BEGIN SELECT RAISE(ABORT,'unavailable'); END",
  )
  await f.consume(undefined, undefined, 'retry')
  f.env.DB.batch = batch
  f.db.exec('DROP TRIGGER reject_retry')
  assert.notEqual(f.run().claim_id, first.claim_id)
  assert.equal(f.run().dispatch_id, first.dispatch_id)
  assert.equal(f.deliveries[0].time, at(3, 8))
  assert.equal(await f.consume(f.deliveries[0], at(1, 9)), 0)
  assert.equal(await f.consume(), 0)
  assert.equal(f.run().failure, 'unconfirmed_response')
  assert.equal(f.requests.length, 2)
  assert.equal(f.deliveries.length, 0)
})

test('跨日启动收尾中断的旧日计划，每天只建一行', async t => {
  const f = await fixture(t)
  await f.consume()
  const lost = f.deliveries.shift()
  f.tick(at(25))
  await f.scheduled()
  assert.equal(f.run().status, 'stopped')
  assert.equal(f.run().failure, 'expired')
  assert.equal(f.run('2026-06-16').sequence, 1)
  assert.equal(await f.consume(lost, at(25, 1)), 0)
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM toplist_crawl_runs').get().n, 2)
  await f.consume()
  assert.equal(f.run('2026-06-16').sequence, 2)
  assert.equal(f.count(), 100)
})

for (const rebuild of [false, true]) {
  test(`FetchProxy ${rebuild ? '重建' : '复用'}时按实际出站保证五秒间隔，等待跨日后不访问原站`, async t => {
    const state = proxyState()
    let proxy = new FetchProxy(state)
    const times = []
    t.mock.timers.enable({ apis: ['Date'], now: at(1, 19, 54) })
    t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
      t.mock.timers.tick(ms)
      callback()
    })
    t.mock.method(globalThis, 'fetch', async req => {
      times.push([Date.now(), req.url])
      return new Response('ok')
    })
    const target = 'https://e-hentai.org/toplist.php?tl=15'
    const send = () =>
      proxy.fetch(new Request('https://internal/fetch-proxy?date=' + date + '&to=' + encodeURIComponent(target)))
    t.mock.timers.tick(5500)
    await send()
    if (rebuild) proxy = new FetchProxy(state)
    t.mock.timers.tick(1000)
    await send()
    assert.deepEqual(times, [
      [at(1, 19, 59) + 500, target],
      [at(1, 20, 4) + 500, target],
    ])
    t.mock.timers.setTime(at(23, 59, 58))
    await send()
    if (rebuild) proxy = new FetchProxy(state)
    assert.equal((await send()).status, 410)
    assert.equal(times.length, 3)
  })
}

test('HTTP 错误页正文中断也走普通重试', async t => {
  const f = await fixture(
    t,
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('stream closed'))
          },
        }),
        { status: 403 },
      ),
  )
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.deliveries[0].delaySeconds, 60)
  assert.equal(f.run().sequence, 1)
})

test('省略闭合标签时仍能提取排名、元数据和带实体的属性', () => {
  const source = html(0, 'day', n => ({ omit: n !== 1, title: 'A &amp; B' }))
    .replaceAll('</p>', '')
    .replaceAll('</td>', '')
    .replace('Author', '张<span>三</span><!-- 忽略 -->')
  const { toplistItems, galleries } = parseToplistHtml(source, 'day', date)
  assert.equal(toplistItems[0].rank, 1)
  assert.equal(toplistItems[0].points, 999)
  assert.equal(galleries[0].gallery_name, 'A & B')
  assert.equal(galleries[0].uploader, '张三')
  assert.equal(galleries[0].published_time, '2026-06-01')
  assert.equal(galleries[0].gallery_length, 38)
  assert.equal(galleries[0].torrents_url, 'https://e-hentai.org/gallerytorrents.php?gid=1&t=abcd')
})

test('预览单元格按嵌套关系定位元数据，取首张图和首个包含 gid 的弹窗', () => {
  const source = `<table><tr>
    <td><p>#1</p><p>99</p></td><td></td>
    <td>
      <div onclick="other()"></div><img alt="Title 1"><img alt="Extra">
      <div><div></div></div>
      <div><section><div><div></div><div></div><div>2026-06-01</div><div>38 pages</div></div></section></div>
      <span onclick="popup('gid=1&amp;t=abcd')"></span><div onclick="popup('gid=2')"></div>
    </td>
    <td><a href="https://e-hentai.org/g/1/abcd/"></a></td>
  </tr></table>`
  const { galleries, idConflicts } = parseToplistHtml(source, 'day', date)
  assert.deepEqual(idConflicts, [])
  assert.equal(galleries[0].gallery_name, 'Title 1')
  assert.equal(galleries[0].published_time, '2026-06-01')
  assert.equal(galleries[0].gallery_length, 38)
  assert.equal(galleries[0].torrents_url, 'https://e-hentai.org/gallerytorrents.php?gid=1&t=abcd')
})

test('标签按文档顺序提取，缺少 title 时合并子节点文本', () => {
  const source = html(0, 'day', n => ({ omit: n !== 1 })).replace(
    '>Test</div>',
    '>Test</div><div>Other <span>&amp; more</span></div>',
  )
  const { galleries } = parseToplistHtml(source, 'day', date)
  assert.equal(galleries[0].tags, 'a:test, Other & more')
})

test('整页查找保留模板中的行，单元格内跳过模板元素但保留字段文本', () => {
  const row = html(0, 'day', n => ({ omit: n !== 1 }))
    .replace('<img', '<template><img alt="Placeholder"></template><img')
    .replace('Author', 'A<template><span>B</span></template>C')
  const { toplistItems, galleries } = parseToplistHtml(`<template>${row}</template>`, 'day', date)
  assert.equal(toplistItems.length, 1)
  assert.equal(galleries[0].gallery_name, 'Title 1')
  assert.equal(galleries[0].uploader, 'ABC')
})

test('没有显式 body 的纯文本拒绝页仍按拒绝访问重试', async t => {
  const f = await fixture(t, () => new Response('Access denied'))
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.run().failure, 'denied')
  assert.equal(f.count(), 0)
})

test('有效榜单标题和画廊标题里出现拒绝提示时不误判', async t => {
  const f = await fixture(
    t,
    () =>
      new Response(
        '<title>Forbidden</title><h1>Access denied</h1>' + html(0, 'day', () => ({ title: 'Access denied' })),
      ),
  )
  await f.consume()
  assert.equal(f.count(), 50)
  assert.equal(f.run().sequence, 2)
})

test('校验和提交之间出现其他写入，事务不能把冲突页推进为成功', async t => {
  const f = await fixture(t)
  const batch = f.env.DB.batch
  f.env.DB.batch = statements => {
    if (statements[0].sql.includes('insert into "toplist_items_')) {
      f.db.exec("INSERT INTO toplist_items_2026 VALUES(9999,1,'2026-06-15','day',77),(2,2,'2026-06-15','day',99999)")
    }
    return batch(statements)
  }
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.run().sequence, 1)
  assert.equal(f.run().failure, 'rank_conflict')
  assert.equal(f.count(), 2)
  assert.equal(f.db.prepare('SELECT points FROM toplist_items_2026 WHERE rank=2').get().points, 99999)
  assert.deepEqual(f.warnings.mock.calls.at(-1).arguments[1].conflicts, [
    { rank: 1, reason: 'rank_conflict' },
    { rank: 2, reason: 'points_conflict' },
  ])
  f.env.DB.batch = batch
  f.db.exec('DELETE FROM toplist_items_2026 WHERE rank=1')
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.run().failure, 'points_conflict')
  assert.equal(f.db.prepare('SELECT points FROM toplist_items_2026 WHERE rank=2').get().points, 99999)
})

test('残缺或歧义的种子参数不会截断为其他画廊 ID 或 token', () => {
  const source = html(0, 'day', n => ({ omit: n !== 1 }))
  const link = 'https://e-hentai.org/g/1/abcd/'
  const parse = (params, url = '') =>
    parseToplistHtml(source.replace('gid=1&amp;t=abcd', params).replace(link, url), 'day', date)
  for (const invalid of [
    'gid=900-7',
    'othergid=900',
    'gid=9.1',
    'gid=0',
    'gid=9007199254740992',
    'gid=9&amp;gid=1',
    'gid=9&quot;-7',
  ]) {
    assert.equal(parse(invalid).toplistItems.length, 0, invalid)
  }
  const conflict = parse('gid=888', ' ' + link + ' ')
  assert.deepEqual(conflict.idConflicts, [1])
  assert.equal(conflict.toplistItems.length, 0)
  const linked = parse('gid=900-7&amp;t=abcd', ' ' + link + ' ')
  assert.equal(linked.toplistItems[0].gallery_id, 1)
  assert.equal(linked.galleries[0].torrents_url, undefined)
  assert.equal(parse('gid=1&amp;t=ab-9', link).galleries[0].torrents_url, undefined)
  assert.equal(parse('gid=1&amp;t=ab&amp;t=cd', link).galleries[0].torrents_url, undefined)
  const popup = parse('https://e-hentai.org/gallerytorrents.php?gid=1&amp;t=abZ9c', link)
  assert.equal(popup.galleries[0].torrents_url, 'https://e-hentai.org/gallerytorrents.php?gid=1&t=abZ9c')
})

test('坏 ID 和坏积分同时出现时，首轮不写错误归属，重试可补齐名次与分数', async t => {
  const broken = html(0, 'day', n => (n === 2 ? { score: 'bad' } : {}))
    .replace('gid=1&amp;', 'gid=900-7&amp;')
    .replace('https://e-hentai.org/g/1/abcd/', '')
  const f = await fixture(t, (_, i) => (i === 1 ? new Response(broken) : undefined))
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.count(), 49)
  assert.equal(f.db.prepare('SELECT gallery_id FROM toplist_items_2026 WHERE rank=1').get(), undefined)
  await f.consume()
  assert.equal(f.run().sequence, 2)
  assert.equal(f.run().failed_pages, 0)
  assert.equal(f.count(), 50)
  assert.deepEqual(
    f.db
      .prepare('SELECT gallery_id,points FROM toplist_items_2026 WHERE rank<=2 ORDER BY rank')
      .all()
      .map(Object.values),
    [
      [1, 999],
      [2, 998],
    ],
  )
})

test('种子和详情 ID 冲突时不写该行。原标签未变且 KV 故障时保留已有译文', async t => {
  const f = await fixture(t, (_, i) =>
    i === 1 ? new Response(html().replace('gid=1&amp;', 'gid=77777&amp;')) : undefined,
  )
  await f.consume(undefined, undefined, 'retry')
  assert.equal(f.count(), 49)
  assert.equal(f.run().failure, 'id_conflict')
  const warning = f.warnings.mock.calls.at(-1).arguments[1]
  assert.deepEqual(warning, { date, sequence: 1, period: 'day', conflicts: [{ rank: 1, reason: 'id_conflict' }] })
  assert.doesNotMatch(JSON.stringify(warning), /https|77777|abcd|Title/)
  assert.equal(f.db.prepare('SELECT * FROM toplist_items_2026 WHERE rank=1').get(), undefined)
  f.env.KV.get = async () => {
    throw new Error('KV unavailable')
  }
  await f.consume()
  assert.equal(f.count(), 50)
  assert.equal(f.db.prepare('SELECT tags_zh FROM galleries WHERE gallery_id=2').get().tags_zh, 'a:译文')
})

test('部分 KV 键缺失时只沿用同一组标签对应的译文，新标签不沿用', async t => {
  const f = await fixture(
    t,
    ({ period }, i) =>
      new Response(
        html(0, period).replaceAll(
          '>Test</div>',
          `>Test</div><div title="artist:${i === 3 ? 'third' : 'second'}">Extra</div>`,
        ),
      ),
  )
  const tags = () => Object.values(f.db.prepare('SELECT tags,tags_zh FROM galleries WHERE gallery_id=1').get())
  await f.consume()
  assert.deepEqual(tags(), ['a:test, a:second', 'a:译文, a:译文'])
  f.env.KV.get = async () =>
    new Map([
      ['a:test', '新译文'],
      ['a:second', null],
    ])
  await f.consume()
  assert.deepEqual(tags(), ['a:test, a:second', 'a:新译文, a:译文'])
  await f.consume()
  assert.deepEqual(tags(), ['a:test, a:third', 'a:新译文, a:third'])
})

test('前一页请求已间隔五秒，若写库仍赶得上下个时隙就不多推迟一轮', async t => {
  const f = await fixture(t, () => {
    t.mock.timers.tick(8000)
  })
  await f.consume(undefined, at(1, 11, 50))
  assert.equal(f.deliveries[0].time, at(1, 12))
  assert.equal(f.deliveries[0].delaySeconds, 2)
})
