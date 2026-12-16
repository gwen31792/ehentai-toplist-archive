import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fetchTagsTranslationDb, handleTagsTranslationCrawling } from '../src/crawl-tags-translation.ts'

const releaseBase = 'https://github.com/EhTagTranslation/Database/releases/download/v7.30650.1'
const release = {
  assets: [
    { name: 'db.full.json', browser_download_url: `${releaseBase}/db.full.json` },
    { name: 'db.text.json', browser_download_url: `${releaseBase}/db.text.json` },
  ],
}

// 从任务入口检查抛给队列的异常，校验失败后不应再下载文件或进入 KV 同步。
async function assertValidationError(t, responses, expected) {
  t.mock.method(console, 'log', () => undefined)
  t.mock.method(console, 'error', () => undefined)
  let requests = 0
  t.mock.method(globalThis, 'fetch', async () => Response.json(responses[requests++]))
  const accessKV = t.mock.fn()
  const env = {
    GITHUB_PAT: 'test',
    get KV() {
      return accessKV()
    },
  }

  await assert.rejects(handleTagsTranslationCrawling(env), error => {
    for (const part of expected) assert.ok(error.message.includes(part), error.message)
    return true
  })
  assert.equal(requests, responses.length)
  assert.equal(accessKV.mock.callCount(), 0, '校验失败后不应访问 KV')
}

test('GitHub Release 下载链接无效时，异常包含资源下标、字段名和原因', async t => {
  const invalidRelease = { assets: [{ name: 'db.text.json', browser_download_url: 'invalid' }] }
  await assertValidationError(
    t,
    [invalidRelease],
    ['Invalid GitHub release response:', 'assets[0].browser_download_url', 'Invalid URL'],
  )
})

test('Release 中的外站链接不能触发第二次请求', async t => {
  const invalidRelease = {
    assets: [{ name: 'db.text.json', browser_download_url: 'https://example.org/db.text.json' }],
  }
  await assertValidationError(
    t,
    [invalidRelease],
    ['Invalid GitHub release response:', 'assets[0].browser_download_url'],
  )
})

test('翻译项名称类型错误时，异常包含完整的嵌套路径和原因', async t => {
  const tagDb = { data: [{ namespace: 'artist', data: { one: { name: 1 } } }] }
  await assertValidationError(
    t,
    [release, tagDb],
    ['Invalid tag database response:', 'data[0].data.one.name', 'expected string', 'received number'],
  )
})

test('从指定仓库下载翻译文件，仅查询 Release API 时发送认证信息', async t => {
  t.mock.method(console, 'log', () => undefined)
  const tagDb = { data: [{ namespace: 'artist', data: { one: { name: '一' } } }] }
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push([url, new Headers(init.headers).has('Authorization')])
    return Response.json(requests.length === 1 ? release : tagDb)
  })
  const pairs = await fetchTagsTranslationDb({ GITHUB_PAT: 'test' })
  assert.deepEqual(requests, [
    ['https://api.github.com/repos/EhTagTranslation/Database/releases/latest', true],
    [`${releaseBase}/db.text.json`, false],
  ])
  assert.deepEqual(pairs, [{ key: 'a:one', value: '一' }])
})
