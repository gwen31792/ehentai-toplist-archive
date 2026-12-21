import { int, sqliteTable, text } from 'drizzle-orm/sqlite-core'

// 每个 UTC 归档日一行。sequence 指向尚未完成的任务，页码和周期由冻结的四榜深度推导。
export const toplistCrawlRunsTable = sqliteTable('toplist_crawl_runs', {
  list_date: text().primaryKey().notNull(),
  plan_id: text().notNull(),
  sequence: int().notNull().default(1),
  not_before: int().notNull(),
  status: text({ enum: ['pending', 'queued', 'fetching', 'retry', 'complete', 'incomplete', 'stopped'] })
    .notNull()
    .default('pending'),
  dispatch_id: text(),
  // 同一消息重投沿用 dispatch_id，每次认领另取随机标识，避免误认前一次的回执。
  claim_id: text(),
  failed_pages: int().notNull().default(0),
  failure: text(),
})
