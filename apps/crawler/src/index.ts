import {
  CRAWL_TAGS_TRANSLATION_MESSAGE,
  handleTagsTranslationCrawling,
  RetryableTagDownloadError,
} from './crawl-tags-translation'
import { GDATA_URL } from './gallery-api'
import { handleSyncPreviewAssets, SYNC_PREVIEW_ASSETS_MESSAGE } from './preview-assets'
import { previewUrlSchema } from './schemas'
import {
  BACKOFF_SECONDS,
  LEGACY_TOPLIST_MESSAGE,
  REQUEST_GAP_MS,
  RETRY_PROOF_URL,
  retryProofSchema,
  TOPLIST_QUEUE_NAME,
  utcDate,
} from './toplist-plan'
import { consumeToplistPage, startToplistPlan } from './toplist-queue'
import { UPDATE_GALLERY_MESSAGE, handleUpdateGallery } from './update-gallery'
import { delay, FETCH_PROXY_URL, galleryBatchDeadline, TRACE_URL } from './utils'

export default {
  async fetch(): Promise<Response> {
    return new Response('Forbidden', { status: 403 })
  },

  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    switch (controller.cron) {
      case '0 1 * * *':
        await startToplistPlan(env, controller.scheduledTime)
        break
      case '0 13 * * 1':
        // Cloudflare 的星期编号从周日（1）开始，每周日 UTC 13:00 同步。
        await env.QUEUE.send(CRAWL_TAGS_TRANSLATION_MESSAGE)
        break
      case '15 * * * *':
      case '0 */3 * * *':
        // Cron 本身也可能迟到。过期的工作留给下次定时扫描，避免跨小时重复入队。
        if (Date.now() < galleryBatchDeadline(controller.scheduledTime)) {
          await env.QUEUE.send(controller.cron === '15 * * * *' ? UPDATE_GALLERY_MESSAGE : SYNC_PREVIEW_ASSETS_MESSAGE)
        }
        break
      default:
        // cron 表达式要和 cloudflare.config.ts 的 triggers.scheduled 同步修改，漏改会让对应任务停跑。
        console.warn('Ignoring unexpected cron trigger.', { cron: controller.cron })
        break
    }
  },

  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    // 即使消费者配置意外漂移，也不在一次调用中抓多页。
    if (batch.queue === TOPLIST_QUEUE_NAME) {
      const [message, ...extra] = batch.messages
      for (const deferred of extra) deferred.retry()
      if (!message) return
      // 同一页使用原消息的投递次数，不在 D1 预扣重试次数。
      console.info('Toplist delivery.', { id: message.id, delivery: message.attempts })
      let delaySeconds: number | void
      try {
        delaySeconds = await consumeToplistPage(env, message.body, message.attempts)
      } catch {
        console.error('Toplist storage or dispatch failed.', { id: message.id, delivery: message.attempts })
        delaySeconds = 60
      }
      if (delaySeconds === undefined) return message.ack()
      if (message.attempts > BACKOFF_SECONDS.length) {
        console.error('Toplist delivery budget exhausted. Check run and queue.', {
          id: message.id,
          delivery: message.attempts,
        })
      }
      message.retry({ delaySeconds })
      return
    }

    for (const message of batch.messages) {
      const body = message.body

      switch (body) {
        case LEGACY_TOPLIST_MESSAGE:
          try {
            await startToplistPlan(env, message.timestamp.getTime())
          } catch {
            console.error('Toplist start failed.', { id: message.id, delivery: message.attempts })
            message.retry({ delaySeconds: 60 })
            continue
          }
          break

        case CRAWL_TAGS_TRANSLATION_MESSAGE:
          try {
            await handleTagsTranslationCrawling(env)
          } catch (error) {
            // 只重投原消息一次，跳过本次 ack 后继续处理同批任务。
            if (message.attempts === 1 && error instanceof RetryableTagDownloadError) {
              const { delaySeconds } = error
              console.warn('Retrying tags translation download.', {
                id: message.id,
                reason: error.message,
                delaySeconds,
              })
              message.retry({ delaySeconds })
              continue
            }
            console.error('Failed to process tags translation crawling queue message.', error)
          }
          break

        case UPDATE_GALLERY_MESSAGE:
          try {
            await handleUpdateGallery(env, message.timestamp.getTime())
          } catch (error) {
            console.error('Failed to process update gallery queue message.', error)
          }
          break

        case SYNC_PREVIEW_ASSETS_MESSAGE:
          try {
            await handleSyncPreviewAssets(env, message.timestamp.getTime())
          } catch (error) {
            console.error('Failed to process preview asset sync queue message.', error)
          }
          break

        default:
          console.warn('Discarding unexpected queue message.', { id: message.id })
          break
      }

      message.ack()
    }
  },
} satisfies ExportedHandler<Env>

// 按实际出站地址和方法识别任务，不允许代理转发其他请求。默认 HTTPS 端口解析后为空。
function proxyTask(target: URL, method: string) {
  if (target.protocol !== 'https:' || target.port || target.username || target.password) return null
  if (method === 'POST' && target.href === GDATA_URL) return 'gdata'
  if (method !== 'GET') return null
  if (target.href === TRACE_URL) return 'trace'
  if (target.hostname === 'e-hentai.org' && target.pathname === '/toplist.php') return 'toplist'
  return previewUrlSchema.safeParse(target.href).success ? 'preview' : null
}

// 用于在指定地区（APAC）代理外部请求的 Durable Object
export class FetchProxy implements DurableObject {
  private readonly storage: DurableObjectStorage
  private lastToplistAt?: number

  constructor(state: DurableObjectState) {
    this.storage = state.storage
  }

  async fetch(request: Request): Promise<Response> {
    let toplist = false
    try {
      // 仅内部绑定可达。发生 D1 故障时覆盖同一个键，不保存页面、凭据或历史进度。
      if (request.url === RETRY_PROOF_URL) {
        if (request.method === 'PUT') {
          await this.storage.put('toplistRetry', retryProofSchema.parse(await request.json()))
          return new Response(null, { status: 204 })
        }
        if (request.method === 'GET') return Response.json((await this.storage.get('toplistRetry')) ?? null)
        return new Response(null, { status: 405 })
      }
      const url = new URL(request.url)
      if (url.origin + url.pathname !== FETCH_PROXY_URL) return new Response(null, { status: 403 })
      const destinations = url.searchParams.getAll('to')
      const target = destinations.length === 1 ? URL.parse(destinations[0]) : null
      if (!target) return Response.json({ error: 'Invalid query param "to"' }, { status: 400 })
      const task = proxyTask(target, request.method)
      if (!task) return new Response(null, { status: 403 })

      // 消息抵达代理时可能已经跨日或距离上一页不足 5 秒，在真正出站前再核对一次。
      toplist = task === 'toplist'
      if (task !== 'trace') {
        if (this.lastToplistAt === undefined) {
          const last = await this.storage.get<number>('lastToplistAt')
          this.lastToplistAt ??= last ?? 0
        }
        // 等待期间可能有其他请求先出站，唤醒后需重新核对。
        while (this.lastToplistAt + REQUEST_GAP_MS > Date.now()) {
          await delay(this.lastToplistAt + REQUEST_GAP_MS - Date.now())
        }
      }
      let recorded: Promise<void> | undefined
      if (toplist) {
        if (url.searchParams.get('date') !== utcDate()) return new Response(null, { status: 410 })
        // 写入与 fetch 在同一轮发起，避免把一次异步写入的耗时算进间隔。
        this.lastToplistAt = Date.now()
        recorded = this.storage.put('lastToplistAt', this.lastToplistAt)
      }
      // 不透传内部请求头。仅榜单需要登录 Cookie，详情只保留 JSON 请求体和类型。
      const headers = new Headers()
      const cookie = request.headers.get('Cookie')
      if (toplist && cookie) headers.set('Cookie', cookie)
      if (task === 'gdata') headers.set('Content-Type', 'application/json')
      const forwardReq = new Request(target.href, request)
      // 显式传递取消信号，代理也独立限制榜单请求和响应流的生命周期。
      const signal = toplist ? AbortSignal.any([request.signal, AbortSignal.timeout(30000)]) : request.signal
      const outgoing = fetch(forwardReq, {
        headers,
        signal,
        redirect: 'manual',
        cf: { cacheTtl: 0, cacheEverything: false },
      })
      const [resp] = await Promise.all([outgoing, recorded])
      return new Response(resp.body, {
        status: resp.status,
        statusText: resp.statusText,
        headers: resp.headers,
      })
    } catch {
      // 代理异常时不知道原站的响应，不能把它当作可签发重试回执的 HTTP 502。
      if (toplist) throw new Error('Toplist proxy request failed')
      console.error('FetchProxy error')
      return Response.json({ error: 'FetchProxy failed' }, { status: 502 })
    }
  }
}
