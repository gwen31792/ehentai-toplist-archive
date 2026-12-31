import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

import { hasRemoteMatch } from 'next/dist/shared/lib/match-remote-pattern.js'

import nextConfig from '../next.config.ts'
import { canRenderPreview, validPreviewUrl, validTorrentsUrl } from '../src/lib/gallery-url.ts'

const cover = 'https://ehgt.org/w/cover.webp'
const rejected = [
  'http://ehgt.org/a',
  'https://ehgt.org:8443/a',
  'https://sub.ehgt.org/a',
  'https://ehgt.org.example/a',
]

test('浏览器缺少 URL.parse 时仍能校验封面和种子链接', t => {
  const original = Object.getOwnPropertyDescriptor(URL, 'parse')
  if (original) {
    delete URL.parse
    t.after(() => Object.defineProperty(URL, 'parse', original))
  }

  const torrents = 'https://e-hentai.org/gallerytorrents.php?gid=101&t=abcd'
  assert.equal(canRenderPreview(cover), true)
  assert.equal(canRenderPreview('https://ehgt.org/cover.svg?v=1'), false)
  assert.equal(validTorrentsUrl(torrents, 101), true)
  assert.equal(validTorrentsUrl(torrents, 102), false)
  for (const value of [null, '', 'not a URL', '//ehgt.org/cover.webp']) {
    assert.equal(canRenderPreview(value), false)
    assert.equal(validTorrentsUrl(value, 101), false)
  }
})

test('Next 图片优化与页面只放行 ehgt.org 的默认 HTTPS 端口，禁用本地 IP 和跳转', () => {
  const images = nextConfig.images
  assert.notEqual(images.dangerouslyAllowLocalIP, true)
  assert.equal(images.maximumRedirects, 0)
  for (const src of [cover, 'https://ehgt.org:443/cover.webp?version=1', ...rejected]) {
    const allowed = !rejected.includes(src)
    assert.equal(hasRemoteMatch(images.domains ?? [], images.remotePatterns, new URL(src)), allowed, src)
    assert.equal(validPreviewUrl(src), allowed, src)
  }
})

test('Worker 在读取旧缓存前校验远程地址，封面仍可缓存，本地图片交给 OpenNext', async t => {
  // 测试不依赖构建产物，只替换 OpenNext 的入口，保留真实的 Worker 路由和缓存逻辑。
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== './.open-next/worker.js') return next(specifier, context)
      return {
        url:
          'data:text/javascript,'
          + encodeURIComponent(`
          export const BucketCachePurge = null, DOQueueHandler = null, DOShardedTagCache = null
          export default { fetch: (request, env) => env.forward(request) }
        `),
        shortCircuit: true,
      }
    },
  })
  t.after(() => hooks.deregister())
  const { default: worker } = await import('../custom-worker.ts')
  const forward = t.mock.fn(() => new Response('cover', { headers: { 'Content-Type': 'image/webp' } }))
  const match = t.mock.fn()
  const put = t.mock.fn()
  const waitUntil = t.mock.fn()
  globalThis.caches = { default: { match, put } }
  t.after(() => delete globalThis.caches)
  const send = (path, method = 'GET') =>
    worker.fetch(new Request('https://example.org' + path, { method }), { forward }, { waitUntil })
  const image = src => '/_next/image?w=640&q=75&url=' + encodeURIComponent(src)

  for (const src of [...rejected, 'https://user@ehgt.org/a', 'blob:https://ehgt.org/a', '//ehgt.org/a']) {
    assert.equal((await send(image(src))).status, 400, src)
  }
  assert.equal((await send(image(cover) + '&url=other')).status, 400)
  assert.equal((await send(image(rejected[1]), 'HEAD')).status, 400)
  assert.equal((await send(image(cover), 'POST')).status, 405)
  assert.equal((await send('/cdn-cgi/image/width=640/https://example.org/a')).status, 404)
  assert.equal(match.mock.callCount(), 0)
  assert.equal(forward.mock.callCount(), 0)

  const response = await send(image(cover))
  assert.equal(response.headers.get('Cache-Control'), 'public, max-age=2592000')
  assert.equal(put.mock.callCount(), 1)
  assert.equal(waitUntil.mock.callCount(), 1)
  match.mock.mockImplementationOnce(() => put.mock.calls[0].arguments[1])
  assert.equal(await (await send(image(cover))).text(), 'cover')
  assert.equal(forward.mock.callCount(), 1)
  assert.equal((await send(image('/_next/static/media/icon.png'))).status, 200)
  assert.equal(forward.mock.callCount(), 2)
})
