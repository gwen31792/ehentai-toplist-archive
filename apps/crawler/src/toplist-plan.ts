import { TOPLIST_PERIOD_TYPES, type PeriodType, type toplistCrawlRunsTable } from '@ehentai-toplist-archive/db'
import { dateStringSchema, periodTypeSchema } from '@ehentai-toplist-archive/db/zod'
import { z } from 'zod'

export const TOPLIST_QUEUE_NAME = 'ehentai-toplist-archive-toplist'
export const LEGACY_TOPLIST_MESSAGE = 'crawl-toplists'
export const PAGE_SIZE = 50
export const MAX_PAGES = 20
const schedules = {
  legacy: { firstMinute: 65, intervalMinutes: 15 },
  current: { firstMinute: 67, intervalMinutes: 5 },
}

// 调低单榜深度仅影响下次建计划。已启动的日期始终使用 D1 中冻结的四个页数。
const sources = {
  day: { tl: 15, pages: MAX_PAGES },
  month: { tl: 13, pages: MAX_PAGES },
  year: { tl: 12, pages: MAX_PAGES },
  all: { tl: 11, pages: MAX_PAGES },
} satisfies Record<PeriodType, { tl: number; pages: number }>

export type Run = typeof toplistCrawlRunsTable.$inferSelect
export type Page = ReturnType<typeof createPlan>[number]
export const BACKOFF_SECONDS = [60, 300, 900] as const
export const REQUEST_GAP_MS = 5000
export const RETRY_PROOF_URL = 'https://internal/toplist-retry'
export const retryProofSchema = z.strictObject({ claim_id: z.uuid(), not_before: z.int().positive() })

export const pageMessageSchema = z.strictObject({
  version: z.literal(2),
  list_date: dateStringSchema,
  period_type: periodTypeSchema,
  page: z.int().min(0).lt(MAX_PAGES),
  plan_id: z.string().max(16),
  dispatch_id: z.uuid(),
})

export function toplistUrl({ period_type, page }: Pick<Page, 'period_type' | 'page'>) {
  return `https://e-hentai.org/toplist.php?tl=${sources[period_type].tl}${page ? '&p=' + page : ''}`
}

export function utcDate(time = Date.now()) {
  return new Date(time).toISOString().slice(0, 10)
}

// 新计划在四榜页数后记录 UTC 零点起算的首分钟和间隔，保证中途发布不改变当日排期。
export function createPlan(
  list_date: string,
  depths = TOPLIST_PERIOD_TYPES.map(period => sources[period].pages),
  schedule: keyof typeof schedules = 'current',
) {
  if (
    depths.length !== TOPLIST_PERIOD_TYPES.length
    || depths.some(n => !Number.isInteger(n) || n < 1 || n > MAX_PAGES)
  ) {
    throw new Error('Invalid toplist depths')
  }
  const { firstMinute, intervalMinutes } = schedules[schedule]
  const plan_id = schedule === 'legacy' ? depths.join(',') : [...depths, firstMinute, intervalMinutes].join(',')
  const first = Date.parse(list_date + 'T00:00:00Z') + firstMinute * 60_000
  const slot_ms = intervalMinutes * 60_000
  const pages = []
  for (let page = 0; page < Math.max(...depths); page++) {
    for (const [i, period_type] of TOPLIST_PERIOD_TYPES.entries()) {
      if (page >= depths[i]) continue
      const scheduled_at: number = first + pages.length * slot_ms
      pages.push({
        list_date,
        period_type,
        page,
        plan_id,
        sequence: pages.length + 1,
        scheduled_at,
        slot_ms,
      })
    }
  }
  return pages
}

// 旧记录只有四榜页数。重新生成并比对完整标识，拒绝未支持的排期和无效游标。
export function frozenPlan(run: Run) {
  const fields = run.plan_id.split(',').map(Number)
  const size = TOPLIST_PERIOD_TYPES.length
  const plan = createPlan(run.list_date, fields.slice(0, size), fields.length === size ? 'legacy' : 'current')
  if (run.plan_id !== plan[0].plan_id || !plan[run.sequence - 1]) throw new Error('Invalid toplist cursor')
  return plan
}

// 只在安排新页时向上取到当日计划的下一个时隙。重试沿用本页的退避时间。
export function nextSlot({ scheduled_at, slot_ms }: Page, earliest: number) {
  return scheduled_at + Math.max(0, Math.ceil((earliest - scheduled_at) / slot_ms)) * slot_ms
}
