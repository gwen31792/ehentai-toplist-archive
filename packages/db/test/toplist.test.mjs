import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { getToplistItemsTableByYear, SUPPORTED_TOPLIST_YEARS } from '@ehentai-toplist-archive/db'
import { getTableConfig } from 'drizzle-orm/sqlite-core'

import { migrateToplist } from '../sql/migrate-toplist.mjs'

test('逐年迁移保留旧排名、复合主键与 NULL，重复执行不覆盖 0 分，新年模板与 Drizzle 同步', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const template = readFileSync(new URL('../sql/create-toplist-table.sql', import.meta.url), 'utf8')
  db.exec(readFileSync(new URL('../sql/create-toplist-crawl-runs.sql', import.meta.url), 'utf8'))
  db.exec(`ALTER TABLE toplist_crawl_runs DROP COLUMN claim_id;
    CREATE TABLE galleries (gallery_id INTEGER PRIMARY KEY, updated_at TEXT);
    INSERT INTO galleries VALUES(1,'2025-01-01');
    INSERT INTO toplist_crawl_runs(list_date,plan_id,sequence,not_before) VALUES('2026-06-15','1,1,1,1',3,1)`)
  for (const year of [2023, 2024, 2025, 2026]) {
    db.exec(`CREATE TABLE toplist_items_${year}(gallery_id INTEGER, rank INTEGER, list_date TEXT, period_type TEXT, PRIMARY KEY(gallery_id,rank,list_date,period_type));
    CREATE INDEX list_date_idx_${year} ON toplist_items_${year}(list_date);
    INSERT INTO toplist_items_${year} VALUES (12, 200, '${year}-12-31','day');`)
  }
  assert.equal(migrateToplist(db).filter(r => r.addedPoints).length, 4)
  assert.deepEqual(Object.values(db.prepare('SELECT sequence,claim_id FROM toplist_crawl_runs').get()), [3, null])
  assert.deepEqual(Object.values(db.prepare('SELECT updated_at,created_at FROM galleries').get()), ['2025-01-01', null])
  for (const year of [2023, 2024, 2025, 2026]) {
    assert.deepEqual(db.prepare(`SELECT * FROM toplist_items_${year}`).all().map(Object.values), [
      [12, 200, year + '-12-31', 'day', null],
    ])
    assert.ok(db.prepare(`PRAGMA index_info(list_date_idx_${year})`).get())
  }
  db.exec('UPDATE toplist_items_2026 SET points=0')
  assert.ok(migrateToplist(db, true).every(r => !r.addedPoints))
  assert.equal(db.prepare('SELECT points FROM toplist_items_2026').get().points, 0)
  db.exec(template.replaceAll('{YEAR}', '2027'))
  for (const year of SUPPORTED_TOPLIST_YEARS) {
    const table = getTableConfig(getToplistItemsTableByYear(year + '-01-01'))
    assert.equal(table.name, 'toplist_items_' + year)
    const index = table.indexes[0].config
    assert.equal(index.name, 'list_date_period_rank_idx_' + year)
    assert.deepEqual(
      db
        .prepare(`PRAGMA index_info(${index.name})`)
        .all()
        .map(c => c.name),
      index.columns.map(c => c.name),
    )
    assert.equal(db.prepare(`PRAGMA index_info(list_date_idx_${year})`).get(), undefined)
    assert.deepEqual(
      db
        .prepare(`PRAGMA table_info(${table.name})`)
        .all()
        .filter(c => c.pk)
        .map(c => c.name),
      table.primaryKeys[0].columns.map(c => c.name),
    )
  }
  assert.throws(() => getToplistItemsTableByYear('2028-01-01'), /Unsupported year/)
})

test('实际迁移模板和验收 SQL 能执行，索引列不一致则回滚本地整次迁移', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const sql = name =>
    readFileSync(new URL('../sql/' + name, import.meta.url), 'utf8')
      .replaceAll('{YEAR}', '2026')
      .replaceAll('{DATE}', '2026-06-15')
  db.exec(`CREATE TABLE galleries (gallery_id INTEGER PRIMARY KEY, gallery_name TEXT, preview_url TEXT, gallery_url TEXT, updated_at TEXT);
    CREATE TABLE toplist_items_2026(gallery_id INTEGER, rank INTEGER, list_date TEXT, period_type TEXT, PRIMARY KEY(gallery_id,rank,list_date,period_type));
    CREATE INDEX list_date_period_rank_idx_2026 ON toplist_items_2026(list_date,rank,period_type);
    INSERT INTO toplist_items_2026 VALUES(42,1,'2026-06-15','day')`)
  assert.throws(() => migrateToplist(db, true))
  assert.equal(
    db
      .prepare('PRAGMA table_info(galleries)')
      .all()
      .some(c => c.name === 'created_at'),
    false,
  )
  assert.equal(db.prepare('PRAGMA table_info(toplist_items_2026)').all().length, 4)
  db.exec('DROP INDEX list_date_period_rank_idx_2026')
  db.exec(sql('create-gallery-preview-assets-table.sql'))
  db.exec(sql('create-toplist-crawl-runs.sql'))
  db.exec(sql('add-gallery-created-at.sql'))
  db.exec(sql('migrate-toplist-items.sql'))
  db.exec("INSERT INTO toplist_crawl_runs(list_date,plan_id,not_before) VALUES('2026-06-15','20,2,1,1',1)")
  const checks = sql('check-toplist.sql')
    .split(';')
    .map(text => text.trim())
    .filter(Boolean)
  const [runs, counts, errors, missing, gaps] = checks.map(query => db.prepare(query).all())
  assert.equal(runs.length, 1)
  assert.equal(runs[0].status, 'pending')
  assert.equal(counts.length, 4)
  const day = counts.find(item => item.period_type === 'day')
  assert.equal(day.target, 1000)
  assert.equal(day.rows_found, 1)
  assert.equal(day.points_found, 0)
  assert.equal(day.missing_galleries, 1)
  assert.equal(counts.find(item => item.period_type === 'month').target, 100)
  assert.equal(missing[0].missing, 1)
  assert.deepEqual(errors, [])
  assert.equal(gaps.length, 1200)
  assert.equal(gaps.filter(item => item.period_type === 'day' && item.page === 19).length, 50)
  // 新排期附带的两个分钟数不能被当成第五、第六个榜单。
  db.exec("UPDATE toplist_crawl_runs SET plan_id='20,2,1,1,67,5'")
  assert.deepEqual(db.prepare(checks[1]).all(), counts)
  assert.deepEqual(db.prepare(checks[4]).all(), gaps)
  db.exec('UPDATE toplist_items_2026 SET points=0')
  assert.equal(db.prepare(checks[4]).all().length, 1199)
  assert.throws(
    () => db.exec("INSERT INTO toplist_crawl_runs(list_date,plan_id,not_before) VALUES('2026-06-15','1,1,1,1',1)"),
    /UNIQUE/,
  )
})
