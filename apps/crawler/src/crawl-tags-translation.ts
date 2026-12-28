import { Cloudflare } from 'cloudflare'
import { z } from 'zod'

import { type DownloadStats, observeDownload } from './download-stats'
import { tagDbSchema } from './schemas'
import { NAMESPACE_ABBREVIATIONS } from './utils'

export const CRAWL_TAGS_TRANSLATION_MESSAGE = 'crawl-tags-translation'

const TAG_DB_URL = 'https://github.com/EhTagTranslation/Database/releases/latest/download/db.text.json'
const RETRY_DELAY_SECONDS = 5 * 60
const MAX_QUEUE_DELAY_SECONDS = 24 * 60 * 60

// 只有下载阶段的临时故障可以重投。KV 同步报错时可能已经写入了部分批次。
export class RetryableTagDownloadError extends Error {
  constructor(
    message: string,
    readonly delaySeconds = RETRY_DELAY_SECONDS,
  ) {
    super(message)
  }
}

function retryAfterSeconds(header: string): number {
  if (/^\d+$/.test(header)) return Number(header)

  // 限定 HTTP 日期格式，避免把负数解析为年份。两种旧格式中，asctime 没写时区也按 UTC 处理。
  const asctime = /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}$/.test(header)
  const rfc850 = /^[A-Z][a-z]+day, \d\d-[A-Z][a-z]{2}-\d\d \d\d:\d\d:\d\d GMT$/.test(header)
  const date = new Date(asctime ? `${header} GMT` : header)
  if (!Number.isFinite(date.getTime()) || (!asctime && !rfc850 && date.toUTCString() !== header)) return 0
  return Math.ceil((date.getTime() - Date.now()) / 1000)
}

function downloadHttpError(response: Response): Error {
  const { status } = response
  const message = `Failed to download db.text.json: HTTP ${status}`
  if (status !== 429 && (status < 500 || status >= 600)) return new Error(message)

  const requested = retryAfterSeconds(response.headers.get('Retry-After')?.trim() ?? '')
  // 不能把上游要求的等待时间截短到队列上限。
  if (requested > MAX_QUEUE_DELAY_SECONDS) {
    return new Error(`${message}. Retry-After (${requested}s) exceeds queue delay limit.`)
  }
  return new RetryableTagDownloadError(message, Math.max(RETRY_DELAY_SECONDS, requested))
}

export async function handleTagsTranslationCrawling(env: Env): Promise<void> {
  const keyValuePairs = await fetchTagsTranslationDb()
  await saveToCloudflareKV(env, keyValuePairs)
}

export function fetchTagsTranslationDb(): Promise<Array<{ key: string; value: string }>> {
  return observeDownload('translation', downloadTranslations, pairs => pairs.length)
}

async function downloadTranslations(stats: DownloadStats) {
  // GitHub 自动重定向到最新附件。请求和读取正文共用同一个超时，错误响应无需读取正文。
  const signal = AbortSignal.timeout(30_000)
  let response: Response
  let json: unknown
  try {
    response = await fetch(TAG_DB_URL, {
      headers: { 'User-Agent': 'ehentai-toplist-archive-crawler' },
      redirect: 'follow',
      signal,
    })
    stats.status = response.status
    if (response.ok) json = await stats.readJson(response.body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Invalid JSON in db.text.json')
    throw new RetryableTagDownloadError(
      `Failed to download db.text.json: ${signal.aborted ? 'timeout' : 'network error'}`,
    )
  }
  if (!response.ok) {
    // 释放连接供同批后续任务使用。即使取消失败，仍按收到的 HTTP 状态决定是否重试。
    await response.body?.cancel().catch(() => undefined)
    throw downloadHttpError(response)
  }

  const result = tagDbSchema.safeParse(json)
  if (!result.success) throw new Error(`Invalid tag database response: ${z.prettifyError(result.error)}`)

  const pairs = result.data.data
    .filter(item => item.namespace !== 'rows')
    .flatMap(({ namespace, data }) => {
      const prefix = NAMESPACE_ABBREVIATIONS[namespace] ?? namespace
      return Object.entries(data).map(([key, obj]) => ({ key: `${prefix}:${key}`, value: obj.name }))
    })

  // 缩写后同一个键可能对应多种译文，全部跳过以保留 KV 中已有的值。
  const translations = new Map<string, string>()
  const conflicts = new Set<string>()
  for (const { key, value } of pairs) {
    if (translations.has(key) && translations.get(key) !== value) conflicts.add(key)
    translations.set(key, value)
  }
  if (!conflicts.size) return pairs
  console.warn('Skipping conflicting translations.', { count: conflicts.size })
  return pairs.filter(pair => !conflicts.has(pair.key))
}

/**
 * 将 key-value pairs 批量写入 Cloudflare KV
 * 优化策略：先批量读取现有值，对比差异后只写入变更的键值对
 *
 * 使用 KV binding 的批量读取 API：
 * - 每次最多读取 100 个键
 * - 返回 Map<string, string | null>
 *
 * 使用 Cloudflare SDK 的 bulk update 接口写入变更
 */
export async function saveToCloudflareKV(
  env: Env,
  keyValuePairs: Array<{ key: string; value: string }>,
): Promise<void> {
  // 检查环境变量
  if (!env.KV) {
    throw new Error('KV binding is not available in env')
  }

  const apiToken = env.CLOUDFLARE_API_TOKEN
  const accountId = env.CLOUDFLARE_ACCOUNT_ID
  const namespaceId = env.KV_NAMESPACE_ID

  if (!apiToken || !accountId || !namespaceId) {
    const error =
      'Missing required environment variables: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, or KV_NAMESPACE_ID'
    console.error(error)
    throw new Error(error)
  }

  console.log(`Preparing to process ${keyValuePairs.length} key-value pairs...`)

  // 步骤 1: 批量读取现有的 KV 数据
  console.log('Step 1: Reading existing KV values...')
  const existingValues = await batchReadKV(
    env.KV,
    keyValuePairs.map(p => p.key),
  )
  console.log(`Read ${existingValues.size} existing values from KV`)

  // 步骤 2: 对比差异，找出需要写入的键值对
  console.log('Step 2: Comparing differences...')

  // 使用 filter 一次性过滤出需要写入的数据
  const pairsToWrite = keyValuePairs.filter(pair => {
    const existingValue = existingValues.get(pair.key)
    // 如果 KV 中不存在该键，或者值不同，则需要写入
    return existingValue === undefined || existingValue !== pair.value
  })

  const unchangedCount = keyValuePairs.length - pairsToWrite.length
  console.log(`Found ${pairsToWrite.length} pairs to update (${unchangedCount} unchanged)`)

  // 如果没有需要写入的数据，直接返回
  if (pairsToWrite.length === 0) {
    console.log('No changes detected, skipping KV write')
    return
  }

  // 步骤 3: 批量写入变更的数据
  console.log(`Step 3: Writing ${pairsToWrite.length} changed pairs to KV...`)
  await batchWriteKV(apiToken, accountId, namespaceId, pairsToWrite)

  console.log(`Successfully updated ${pairsToWrite.length} key-value pairs in KV`)
}

/**
 * 批量读取 KV 中的值
 * 使用 KV binding 的批量 get API，每次最多读取 100 个键
 *
 * @param kv KV namespace binding
 * @param keys 要读取的键数组
 * @returns Map<key, value>，如果键不存在则不包含在 Map 中
 */
async function batchReadKV(kv: KVNamespace, keys: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>()

  // KV 批量读取每次最多 100 个键
  const BATCH_SIZE = 100
  const totalBatches = Math.ceil(keys.length / BATCH_SIZE)

  console.log(`Reading ${keys.length} keys in ${totalBatches} batches...`)

  for (let i = 0; i < keys.length; i += BATCH_SIZE) {
    const batchIndex = Math.floor(i / BATCH_SIZE) + 1
    const batchKeys = keys.slice(i, i + BATCH_SIZE)

    try {
      // 使用 KV binding 的批量 get 方法
      const batchResult = await kv.get(batchKeys, 'text')

      // 将结果合并到 result Map 中
      for (const [key, value] of batchResult.entries()) {
        if (value !== null) {
          result.set(key, value)
        }
      }

      console.log(`Read batch ${batchIndex}/${totalBatches}: ${batchResult.size} values`)
    } catch (error) {
      console.error(`Error reading batch ${batchIndex}:`, error)
      throw error
    }
  }

  return result
}

/**
 * 批量写入 KV
 * 使用 Cloudflare SDK 的 bulk update 接口
 *
 * @param apiToken Cloudflare API token
 * @param accountId Cloudflare account ID
 * @param namespaceId KV namespace ID
 * @param pairs 要写入的键值对数组
 */
async function batchWriteKV(
  apiToken: string,
  accountId: string,
  namespaceId: string,
  pairs: Array<{ key: string; value: string }>,
): Promise<void> {
  // 创建 Cloudflare 客户端
  const client = new Cloudflare({
    apiToken,
  })

  // Cloudflare KV bulk update API 每次最多支持 10000 个键值对
  const BATCH_SIZE = 10000
  const totalBatches = Math.ceil(pairs.length / BATCH_SIZE)

  console.log(`Writing ${pairs.length} pairs in ${totalBatches} batches...`)

  for (let i = 0; i < pairs.length; i += BATCH_SIZE) {
    const batchIndex = Math.floor(i / BATCH_SIZE) + 1
    const batch = pairs.slice(i, i + BATCH_SIZE)

    try {
      const response = await client.kv.namespaces.bulkUpdate(namespaceId, {
        account_id: accountId,
        body: batch,
      })

      if (response) {
        console.log(`Write batch ${batchIndex}/${totalBatches}: ${response.successful_key_count} keys updated`)
      } else {
        console.log(`Write batch ${batchIndex}/${totalBatches}: completed (no response data)`)
      }
    } catch (error) {
      console.error(`Error writing batch ${batchIndex}:`, error)
      throw error
    }
  }
}
