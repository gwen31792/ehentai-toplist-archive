import { DatabaseSync } from 'node:sqlite'

// 用内存 SQLite 执行 Drizzle 生成的 SQL，只模拟抓取任务使用的 D1 和网络接口。
export function setup(t, fetch) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 5, 15) })
  db.exec(`
    CREATE TABLE galleries (
      gallery_id INTEGER PRIMARY KEY, gallery_name TEXT, gallery_type TEXT, tags TEXT, tags_zh TEXT,
      published_time TEXT, uploader TEXT, gallery_length INTEGER, points INTEGER, rating REAL,
      torrents_url TEXT, preview_url TEXT, gallery_url TEXT, updated_at TEXT
    );
    CREATE TABLE toplist_items_2026 (gallery_id INTEGER, rank INTEGER, list_date TEXT, period_type TEXT);
  `)
  const env = {
    DB: {
      prepare(sql) {
        const statement = db.prepare(sql)
        return {
          bind: (...params) => ({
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
