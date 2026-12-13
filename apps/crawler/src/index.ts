import { CRAWL_TAGS_TRANSLATION_MESSAGE, handleTagsTranslationCrawling } from './crawl-tags-translation'
import { CRAWL_QUEUE_MESSAGE, handleToplistCrawling } from './crawl-toplist'
import { handleSyncPreviewAssets, SYNC_PREVIEW_ASSETS_MESSAGE } from './preview-assets'
import { UPDATE_GALLERY_MESSAGE, handleUpdateGallery } from './update-gallery'

export default {
  async fetch(): Promise<Response> {
    return new Response('Forbidden', { status: 403 })
  },

  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    switch (controller.cron) {
      case '0 1 * * *':
        // 每天 1 点执行的任务
        await env.QUEUE.send(CRAWL_QUEUE_MESSAGE)
        break
      case '0 13 * * 1':
        // 每周一 13 点执行的任务
        await env.QUEUE.send(CRAWL_TAGS_TRANSLATION_MESSAGE)
        break
      case '15 * * * *':
        // 每小时错开到第 15 分钟执行一次
        await env.QUEUE.send(UPDATE_GALLERY_MESSAGE)
        break
      case '30 */3 * * *':
        // 和详情页更新错开执行，独立补齐预览图尺寸缓存
        await env.QUEUE.send(SYNC_PREVIEW_ASSETS_MESSAGE)
        break
      default:
        // cron 表达式要和 cloudflare.config.ts 的 triggers.scheduled 同步修改，漏改会让对应任务停跑。
        console.warn('Ignoring unexpected cron trigger.', { cron: controller.cron })
        break
    }
  },

  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      const body = message.body

      switch (body) {
        case CRAWL_QUEUE_MESSAGE:
          try {
            await handleToplistCrawling(env)
          }
          catch (error) {
            console.error('Failed to process toplist crawling queue message.', error)
          }
          break

        case CRAWL_TAGS_TRANSLATION_MESSAGE:
          try {
            await handleTagsTranslationCrawling(env)
          }
          catch (error) {
            console.error('Failed to process tags translation crawling queue message.', error)
          }
          break

        case UPDATE_GALLERY_MESSAGE:
          try {
            await handleUpdateGallery(env)
          }
          catch (error) {
            console.error('Failed to process update gallery queue message.', error)
          }
          break

        case SYNC_PREVIEW_ASSETS_MESSAGE:
          try {
            await handleSyncPreviewAssets(env)
          }
          catch (error) {
            console.error('Failed to process preview asset sync queue message.', error)
          }
          break

        default:
          console.warn('Discarding unexpected queue message payload.', { body })
          break
      }

      message.ack()
    }
  },
} satisfies ExportedHandler<Env>

// 用于在指定地区（APAC）代理外部请求的 Durable Object
export class FetchProxy implements DurableObject {
  async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url)
      const to = url.searchParams.get('to')
      if (!to) {
        return Response.json({ error: 'Missing query param "to"' }, { status: 400 })
      }

      // 复用原请求的方法/请求头/请求体，仅替换目标 URL
      const forwardReq = new Request(to, request)
      // 避免抓取过程意外写入缓存
      const resp = await fetch(forwardReq, { cf: { cacheTtl: 0, cacheEverything: false } })
      return new Response(resp.body, {
        status: resp.status,
        statusText: resp.statusText,
        headers: resp.headers,
      })
    }
    catch (err) {
      console.error('FetchProxy error', err)
      return Response.json({ error: 'FetchProxy failed' }, { status: 502 })
    }
  }
}
