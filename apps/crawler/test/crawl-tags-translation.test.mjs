import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Cloudflare } from 'cloudflare'

import worker from './worker-fixture.mjs'

const now = Date.UTC(2026, 5, 15, 13, 0, 0, 750)
const tagDb = { data: [{ namespace: 'artist', data: { one: { name: '一' } } }] }

function message(body, attempts = 1) {
  const actions = []
  return {
    id: body,
    body,
    attempts,
    timestamp: new Date(0),
    actions,
    ack: () => actions.push('ack'),
    retry: options => actions.push(['retry', options]),
  }
}

// 从真实队列入口投递。下载、KV 绑定和 SDK 写入分别模拟，确保不会访问生产资源。
function setup(t, respond = () => Response.json(tagDb)) {
  t.mock.timers.enable({ apis: ['Date'], now })
  t.mock.method(console, 'log', () => undefined)
  const info = t.mock.method(console, 'info', () => undefined)
  const warn = t.mock.method(console, 'warn', () => undefined)
  const errors = t.mock.method(console, 'error', () => undefined)
  const download = t.mock.method(globalThis, 'fetch', respond)
  const read = t.mock.fn(async () => new Map())
  const accessKV = t.mock.fn(() => ({ get: read }))
  const write = t.mock.method(Cloudflare.KV.Namespaces.prototype, 'bulkUpdate', async () => undefined)
  const env = {
    get KV() {
      return accessKV()
    },
    CLOUDFLARE_API_TOKEN: 'test',
    CLOUDFLARE_ACCOUNT_ID: 'account',
    KV_NAMESPACE_ID: 'namespace',
    QUEUE: { send: t.mock.fn() },
  }

  async function deliver(attempts = 1) {
    const task = message('crawl-tags-translation', attempts)
    // 同批的过期详情任务仍须正常确认，不需要实际访问 D1。
    const next = message('update-gallery')
    const before = download.mock.callCount()
    await worker.queue({ queue: 'ehentai-toplist-archive', messages: [task, next] }, env)
    assert.deepEqual(next.actions, ['ack'])
    assert.equal(env.QUEUE.send.mock.callCount(), 0)
    assert.equal(download.mock.callCount(), before + 1)
    return task.actions
  }

  return { deliver, download, read, write, accessKV, errors, info, warn }
}

test('匿名获取最新附件，排除 rows 和冲突键，按缩写和原命名空间仅写入变化的译文', async t => {
  const f = setup(t, () =>
    Response.json({
      data: [
        { namespace: 'rows', data: { skip: { name: '忽略' } } },
        { namespace: 'artist', data: { one: { name: '一' }, conflict: { name: '甲' } } },
        { namespace: 'a', data: { conflict: { name: '乙' } } },
        { namespace: 'custom', data: { two: { name: '二' } } },
      ],
    }),
  )
  f.read.mock.mockImplementation(async () => new Map([['a:one', '一']]))
  assert.deepEqual(await f.deliver(), ['ack'])
  const [url, init] = f.download.mock.calls[0].arguments
  assert.equal(url, 'https://github.com/EhTagTranslation/Database/releases/latest/download/db.text.json')
  const request = new Request(url, init)
  assert.equal(request.redirect, 'follow')
  assert.equal(request.headers.has('Authorization'), false)
  assert.equal(request.headers.has('Cookie'), false)
  assert.deepEqual(
    f.read.mock.calls.map(c => c.arguments),
    [[['a:one', 'custom:two'], 'text']],
  )
  assert.deepEqual(
    f.write.mock.calls.map(c => c.arguments),
    [['namespace', { account_id: 'account', body: [{ key: 'custom:two', value: '二' }] }]],
  )
  assert.equal(f.errors.mock.callCount(), 0)
})

test('全部译文未变时不写入 KV', async t => {
  const f = setup(t)
  f.read.mock.mockImplementation(async () => new Map([['a:one', '一']]))
  assert.deepEqual(await f.deliver(), ['ack'])
  assert.equal(f.read.mock.callCount(), 1)
  assert.equal(f.write.mock.callCount(), 0)
  assert.equal(f.errors.mock.callCount(), 0)
})

test('无长度头的翻译库达到告警线后继续读取，只告警一次，末尾跨数据块的中文仍可写入', async t => {
  const payload = Buffer.from(JSON.stringify(tagDb))
  const split = payload.indexOf('一') + 1
  const padding = 6 * 1024 * 1024
  const f = setup(
    t,
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(Buffer.alloc(padding, 32))
            controller.enqueue(payload.subarray(0, split))
            controller.enqueue(payload.subarray(split))
            controller.close()
          },
        }),
      ),
  )
  assert.deepEqual(await f.deliver(), ['ack'])
  assert.equal(f.warn.mock.callCount(), 1)
  assert.deepEqual(f.warn.mock.calls[0].arguments[0], {
    message: 'crawler.download.large',
    resource: 'translation',
    status: 200,
    bytesRead: padding,
    warningBytes: padding,
  })
  assert.deepEqual(f.info.mock.calls[0].arguments[0], {
    message: 'crawler.download',
    resource: 'translation',
    status: 200,
    bytesRead: padding + payload.length,
    elapsedMs: 0,
    records: 1,
  })
  assert.deepEqual(f.write.mock.calls[0].arguments[1].body, [{ key: 'a:one', value: '一' }])
})

for (const [header, delaySeconds] of [
  ['600', 600],
  [new Date(now + 900_000).toUTCString(), 900],
  ['Monday, 15-Jun-26 13:15:00 GMT', 900],
  ['Mon Jun 15 13:15:00 2026', 900],
  [new Date(now - 60_000).toUTCString(), 300],
  ['20', 300],
  ['invalid', 300],
  ['-3600', 300],
  ['86400', 86400],
]) {
  test(`429 的 Retry-After 为 ${header} 时延迟 ${delaySeconds} 秒，第二次失败不再重投`, async t => {
    const f = setup(t, () => new Response(null, { status: 429, headers: { 'Retry-After': header } }))
    assert.deepEqual(await f.deliver(), [['retry', { delaySeconds }]])
    assert.deepEqual(await f.deliver(2), ['ack'])
    assert.equal(f.accessKV.mock.callCount(), 0)
    assert.equal(f.write.mock.callCount(), 0)
    assert.match(String(f.errors.mock.calls.at(-1).arguments), /429/)
  })
}

test('503 后重试成功，只同步一次 KV', async t => {
  const f = setup(t)
  f.download.mock.mockImplementationOnce(() => new Response(null, { status: 503 }))
  assert.deepEqual(await f.deliver(), [['retry', { delaySeconds: 300 }]])
  assert.equal(f.accessKV.mock.callCount(), 0)
  assert.deepEqual(await f.deliver(2), ['ack'])
  assert.equal(f.read.mock.callCount(), 1)
  assert.equal(f.write.mock.callCount(), 1)
})

test('下载连接中断时仅重投一次', async t => {
  const f = setup(t, async () => {
    throw new TypeError('connection lost')
  })
  assert.deepEqual(await f.deliver(), [['retry', { delaySeconds: 300 }]])
  assert.deepEqual(await f.deliver(2), ['ack'])
  assert.equal(f.accessKV.mock.callCount(), 0)
  assert.equal(f.info.mock.callCount(), 2)
  for (const call of f.info.mock.calls) {
    assert.equal(call.arguments[0].status, null)
    assert.equal(call.arguments[0].records, null)
    assert.equal(call.arguments[0].bytesRead, 0)
  }
})

for (const phase of ['请求', '读取正文']) {
  test(`下载超时覆盖${phase}，只重投原消息`, async t => {
    const controller = new AbortController()
    const timeout = t.mock.method(AbortSignal, 'timeout', () => controller.signal)
    const f = setup(t, async (_url, { signal }) => {
      if (phase === '请求') {
        controller.abort()
        throw signal.reason
      }
      return new Response(
        new ReadableStream({
          pull(stream) {
            controller.abort()
            stream.error(signal.reason)
          },
        }),
      )
    })
    assert.deepEqual(await f.deliver(), [['retry', { delaySeconds: 300 }]])
    assert.equal(timeout.mock.calls[0].arguments[0], 30000)
    assert.equal(f.download.mock.calls[0].arguments[1].signal, controller.signal)
    assert.equal(f.accessKV.mock.callCount(), 0)
  })
}

for (const [reason, respond, expected] of [
  ['超出队列延迟上限', () => new Response(null, { status: 429, headers: { 'Retry-After': '86401' } }), /86401/],
  ['文件不存在', () => new Response('Not found', { status: 404, headers: { 'Retry-After': '600' } }), /404/],
  ['JSON 损坏', () => new Response('{"data":'), /JSON/],
  [
    '译文类型错误',
    () => Response.json({ data: [{ namespace: 'artist', data: { one: { name: 1 } } }] }),
    /Invalid tag database response:.*expected string.*received number.*data\[0\]\.data\.one\.name/s,
  ],
]) {
  test(`${reason}时记录原因并确认，不访问 KV`, async t => {
    const f = setup(t, respond)
    assert.deepEqual(await f.deliver(), ['ack'])
    assert.equal(f.accessKV.mock.callCount(), 0)
    assert.equal(f.write.mock.callCount(), 0)
    assert.match(String(f.errors.mock.calls.at(-1).arguments), expected)
  })
}

for (const operation of ['read', 'write']) {
  test(`KV ${operation} 网络错误不触发下载重试`, async t => {
    const f = setup(t)
    f[operation].mock.mockImplementation(async () => {
      throw new TypeError('KV connection lost')
    })
    assert.deepEqual(await f.deliver(), ['ack'])
    assert.equal(f.read.mock.callCount(), 1)
    assert.equal(f.write.mock.callCount(), operation === 'write' ? 1 : 0)
    assert.match(String(f.errors.mock.calls.at(-1).arguments), /KV connection lost/)
  })
}
