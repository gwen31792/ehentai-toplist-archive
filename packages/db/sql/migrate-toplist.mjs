import assert from 'node:assert/strict'
import { readFileSync, realpathSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const sql = name => readFileSync(new URL(name, import.meta.url), 'utf8')
const key = ['gallery_id', 'rank', 'list_date', 'period_type']
const columns = ['list_date', 'period_type', 'rank']

// 只接受本地 SQLite。逐个发现真实分区，不依赖某一年度的线上清单。
export function migrateToplist(db, dropLegacy = false) {
  const partitions = db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'toplist_items_[0-9][0-9][0-9][0-9]' ORDER BY name",
    )
    .all()
  assert.ok(partitions.length, 'No toplist partitions found')
  const report = []
  db.exec('BEGIN')
  try {
    const galleryColumns = db.prepare('PRAGMA table_info(galleries)').all()
    if (galleryColumns.length && !galleryColumns.some(c => c.name === 'created_at')) {
      db.exec(sql('add-gallery-created-at.sql'))
    }
    db.exec(sql('create-toplist-crawl-runs.sql'))
    if (
      !db
        .prepare('PRAGMA table_info(toplist_crawl_runs)')
        .all()
        .some(c => c.name === 'claim_id')
    ) {
      db.exec('ALTER TABLE toplist_crawl_runs ADD COLUMN claim_id TEXT')
    }
    for (const { name } of partitions) {
      const year = name.slice(-4)
      const index = 'list_date_period_rank_idx_' + year
      const info = db.prepare(`PRAGMA table_info(${name})`).all()
      assert.deepEqual(
        info
          .filter(c => c.pk)
          .sort((a, b) => a.pk - b.pk)
          .map(c => c.name),
        key,
        name,
      )
      const points = info.find(c => c.name === 'points')
      if (points) {
        assert.ok(points.type.toUpperCase() === 'INTEGER' && !points.notnull && points.dflt_value === null, name)
      } else {
        db.exec(`ALTER TABLE ${name} ADD COLUMN points INTEGER`)
      }

      db.exec(`CREATE INDEX IF NOT EXISTS ${index} ON ${name} (list_date, period_type, rank)`)
      assert.ok(
        db
          .prepare(`PRAGMA index_list(${name})`)
          .all()
          .some(i => i.name === index && !i.unique && !i.partial),
      )
      assert.deepEqual(
        db
          .prepare(`PRAGMA index_info(${index})`)
          .all()
          .map(c => c.name),
        columns,
      )
      const plan = () => {
        const result = db
          .prepare(`EXPLAIN QUERY PLAN SELECT gallery_id, rank, points FROM ${name}
          WHERE list_date=? AND period_type=? ORDER BY rank`)
          .all(year + '-12-01', 'day')
        assert.ok(
          result.some(r => r.detail.includes(index)) && result.every(r => !r.detail.includes('TEMP B-TREE')),
          name,
        )
      }
      plan()
      // 默认保留旧索引，供操作者先比较 Web 的真实联表查询和结果。
      if (dropLegacy) {
        db.exec(`DROP INDEX IF EXISTS list_date_idx_${year}`)
        plan()
      }
      report.push({ year, addedPoints: !points, index })
    }
    db.exec('COMMIT')
    return report
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

if (import.meta.main) {
  const [, , path, option] = process.argv
  assert.ok(path && (!option || option === '--drop-legacy'), 'node migrate-toplist.mjs <local.sqlite> [--drop-legacy]')
  const db = new DatabaseSync(realpathSync(path))
  try {
    console.table(migrateToplist(db, option === '--drop-legacy'))
  } finally {
    db.close()
  }
}
