import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

import { crawlToplistPage } from '../src/crawl-toplist.ts'
import { createPlan, utcDate } from '../src/toplist-plan.ts'
import { commitPage, preparePage } from '../src/toplist-storage.ts'

const sql = name => readFileSync(new URL('../../../packages/db/sql/' + name, import.meta.url), 'utf8')

// 用内存 SQLite 执行 Drizzle 生成的 SQL，只模拟抓取任务使用的 D1 和网络接口。
export function setup(t, fetch) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 5, 15) })
  db.exec(`
    CREATE TABLE galleries (
      gallery_id INTEGER PRIMARY KEY, gallery_name TEXT, gallery_type TEXT, tags TEXT, tags_zh TEXT,
      published_time TEXT, uploader TEXT, gallery_length INTEGER, rating REAL,
      torrents_url TEXT, preview_url TEXT, gallery_url TEXT, updated_at TEXT, created_at TEXT
    );
    ${sql('create-gallery-preview-assets-table.sql')}
    ${sql('create-toplist-table.sql').replaceAll('{YEAR}', '2026')}
    ${sql('create-toplist-crawl-runs.sql')}
  `)
  const env = {
    DB: {
      prepare(sql) {
        const statement = db.prepare(sql)
        return {
          bind: (...params) => ({
            sql,
            params,
            raw: () => statement.all(...params).map(Object.values),
            run: () => statement.run(...params),
          }),
        }
      },
      // D1 的同一个 batch 要么全部提交，要么全部回滚。
      batch(statements) {
        db.exec('BEGIN')
        try {
          const results = statements.map(statement => statement.run())
          db.exec('COMMIT')
          return results
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      },
    },
    KV: { get: async () => new Map() },
    FETCH_DO: { idFromName: name => name, get: () => ({ fetch }) },
  }
  return { db, env }
}

// 画廊测试使用精简 HTML，只设置当前任务，不启动整条队列。
export async function ingestSample(db, env, period) {
  const page = createPlan(utcDate()).find(item => item.period_type === period)
  const run = db
    .prepare(
      `INSERT INTO toplist_crawl_runs(list_date,plan_id,sequence,not_before,status) VALUES(?,?,?,?,'fetching')
    ON CONFLICT(list_date) DO UPDATE SET sequence=excluded.sequence, status='fetching' RETURNING *`,
    )
    .get(page.list_date, page.plan_id, page.sequence, page.scheduled_at)
  const result = await crawlToplistPage(env, page)
  if (!result.data) throw new Error(result.failure)
  const { rows } = await preparePage(env, page, result)
  await commitPage(env, run, rows, { ...run, status: 'retry' })
}
