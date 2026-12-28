import { createDbClient, galleriesTable } from '@ehentai-toplist-archive/db'
import { sql } from 'drizzle-orm'

import type { FetchProxy } from './index'

export const FETCH_PROXY_URL = 'https://internal/fetch-proxy'
export const TRACE_URL = 'https://cloudflare.com/cdn-cgi/trace'

export const NAMESPACE_ABBREVIATIONS: Record<string, string> = {
  artist: 'a',
  character: 'c',
  cosplayer: 'cos',
  female: 'f',
  group: 'g',
  language: 'l',
  location: 'loc',
  male: 'm',
  mixed: 'x',
  other: 'o',
  parody: 'p',
  reclass: 'r',
  // temp 不在 e-hentai 官方标签分类中
  temp: 't',
}

export function getDbClient(env: Env): ReturnType<typeof createDbClient> {
  // Cloudflare Workers 的 env 对象是绑定到特定请求上下文的。
  // 虽然 Worker 实例可能会在多个请求之间复用，但 env 对象（及其包含的 DB 绑定）不能跨请求使用。
  // 如果将使用旧 env 创建的 client 缓存在全局变量中，当 Worker 复用于处理新请求时，
  // 尝试使用旧 client 执行 I/O 操作会触发 "Cannot perform I/O on behalf of a different request" 错误。
  // 因此，必须每次都使用当前请求传入的 env 创建新的 client 实例。
  return createDbClient(env)
}

// 两个抓取任务可能先后更新同一画廊。缺值时跳过该字段，只有日期时保留同一天已知的时分。
export function publishedTimeForUpdate(value: string | null) {
  if (!value) return undefined
  if (value.includes(' ')) return value

  return sql`CASE WHEN ${galleriesTable.published_time} LIKE ${`${value} %`}
    THEN ${galleriesTable.published_time} ELSE ${value} END`
}

export function getFetchStub(env: Env) {
  // 同理，Durable Object Stub 也绑定了创建它的请求上下文。
  // 必须在当前请求的上下文中获取 Stub，而不能复用之前请求创建的 Stub。
  const id = env.FETCH_DO.idFromName('fetch-proxy')
  // cf 按 Worker 名称绑定时只生成通用命名空间，RPC 签名取自实际导出的类。
  return env.FETCH_DO.get(id, { locationHint: 'apac' }) as DurableObjectStub<FetchProxy>
}

export function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// 详情和预览图只在原任务所在小时的前 25 分钟启动新工作，跨小时的旧消息不能重新获得时间。
export function galleryBatchDeadline(timestamp: number) {
  const hour = new Date(timestamp)
  return hour.setUTCMinutes(25, 0, 0)
}

// 451 响应不会附带详细错误信息，这里通过 Cloudflare trace 接口补充请求上下文，便于定位封锁来源。
export async function logCloudflareExecutionInfo(env: Env, response: Response): Promise<Record<string, string> | null> {
  // 只需要地区来判定是否停止，避免将请求地址、响应正文和 trace 中的 IP 写入日志。
  let traceInfo: Record<string, string> | null = null
  try {
    const traceResponse = await cfFetch(env, TRACE_URL, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(30000),
    })
    if (traceResponse.ok) {
      const loc = (await traceResponse.text()).match(/^loc=([A-Z]{2})$/im)?.[1]
      if (loc) traceInfo = { loc }
    }
  } catch {
    console.warn('Cloudflare trace unavailable.')
  }
  console.warn('Access denied.', { status: response.status, loc: traceInfo?.loc })
  return traceInfo
}

// 使用 Durable Object 代理发起外部请求，强制从 APAC 机房出站，减少 451 触发概率。
export async function cfFetch(env: Env, url: string, init?: RequestInit, listDate?: string): Promise<Response> {
  const stub = getFetchStub(env)
  const proxyUrl = new URL(FETCH_PROXY_URL)
  proxyUrl.searchParams.set('to', url)
  // 归档日期只在代理内部使用，不加入原站请求。
  if (listDate) proxyUrl.searchParams.set('date', listDate)
  return stub.fetch(proxyUrl.href, init)
}

// 构建 e-hentai.org 请求所需的 cookie 字符串
export function buildEhentaiCookie(env: Env, additionalCookies?: string): string {
  const cookies: string[] = []

  if (env.IPB_MEMBER_ID) {
    cookies.push(`ipb_member_id=${env.IPB_MEMBER_ID}`)
  }
  if (env.STAR) {
    cookies.push(`star=${env.STAR}`)
  }
  if (additionalCookies) {
    cookies.push(additionalCookies)
  }

  return cookies.join('; ')
}

// 访问 e-hentai.org 的封装函数，自动带上认证 cookie
export async function ehentaiFetch(env: Env, url: string, listDate: string, init?: RequestInit): Promise<Response> {
  const cookie = buildEhentaiCookie(env, 'nw=1')
  const headers = new Headers(init?.headers)
  headers.set('Cookie', cookie)

  return cfFetch(
    env,
    url,
    {
      ...init,
      headers,
    },
    listDate,
  )
}

// D1 操作重试包装器，处理网络连接丢失和超时错误
export async function retryD1Operation<T>(
  fn: () => Promise<T>,
  options: { maxRetries?: number; initialDelayMs?: number; maxDelayMs?: number } = {},
): Promise<T> {
  const { maxRetries = 2, initialDelayMs = 100, maxDelayMs = 1000 } = options

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn()
    } catch (error) {
      if (attempt === maxRetries) throw error

      // Drizzle 可能把 D1 的具体错误保存在 cause 中。
      const isRetryable =
        error instanceof Error
        && [error, error.cause].some(
          reason =>
            reason instanceof Error
            && (reason.message.includes('Network connection lost') || reason.message.includes('exceeded timeout')),
        )

      if (!isRetryable) throw error

      const delayMs = Math.min(initialDelayMs * 2 ** attempt, maxDelayMs)
      console.warn(`D1 operation failed (attempt ${attempt + 1}), retrying in ${delayMs}ms...`)
      await delay(delayMs)
    }
  }
  throw new Error('Unreachable')
}
