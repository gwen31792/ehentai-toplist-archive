import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

// 在实际查询执行前记录同一 SQL 和参数的查询计划，避免手写简化 SQL 掩盖额外的排序。
export function setupToplistDb(t, date = '2026-12-27') {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(date + 'T12:00:00Z') })
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(schema)
  const plans = []
  const context = Symbol.for('__cloudflare-context__')
  const previous = globalThis[context]
  globalThis[context] = {
    env: {
      DB: {
        prepare(sql) {
          return {
            bind: (...params) => ({
              raw: () => {
                plans.push(
                  db
                    .prepare('EXPLAIN QUERY PLAN ' + sql)
                    .all(...params)
                    .map(r => r.detail),
                )
                return db
                  .prepare(sql)
                  .all(...params)
                  .map(Object.values)
              },
            }),
          }
        },
      },
    },
  }
  t.after(() => {
    if (previous === undefined) delete globalThis[context]
    else globalThis[context] = previous
  })
  return { db, plans }
}

export const schema = `CREATE TABLE toplist_items_2026(gallery_id INTEGER, rank INTEGER, list_date TEXT, period_type TEXT, points INTEGER,
    PRIMARY KEY(gallery_id,rank,list_date,period_type));
    CREATE INDEX list_date_idx_2026 ON toplist_items_2026(list_date);
    CREATE TABLE galleries (gallery_id INTEGER PRIMARY KEY, gallery_name TEXT, gallery_type TEXT, tags TEXT, tags_zh TEXT,
      published_time TEXT, uploader TEXT, gallery_length INTEGER, rating REAL,
      torrents_url TEXT, preview_url TEXT, gallery_url TEXT, updated_at TEXT);
    ${readFileSync(new URL('../../../packages/db/sql/create-gallery-preview-assets-table.sql', import.meta.url), 'utf8')}`

// 与扩展文档、OpenAPI 示例和本地 OpenNext 验收共用同一张缺号榜单。
export const exampleBoard = `
  INSERT INTO toplist_items_2026 VALUES
    (115,35,'2026-12-24','day',NULL), (103,23,'2026-12-24','day',NULL),
    (108,28,'2026-12-24','day',7), (101,21,'2026-12-24','day',0);
  INSERT INTO galleries(gallery_id,gallery_name,gallery_type,tags,tags_zh,gallery_url) VALUES
    (101,'Example A','Manga','l:chinese, p:wake up girls','l:中文, p:Wake Up, Girls!','https://e-hentai.org/g/101/abcd/'),
    (103,'Example B','Doujinshi','l:japanese, p:wake up girls','l:日语, p:Wake Up, Girls!','https://e-hentai.org/g/103/bb/'),
    (108,'Example C','Manga','l:chinese','l:中文','https://e-hentai.org/g/108/cc/');
  UPDATE galleries SET published_time='2026-12-20 08:57', uploader='ExampleUploader', gallery_length=42, rating=4.51,
    torrents_url='https://e-hentai.org/gallerytorrents.php?gid=101&t=abcd', preview_url='https://ehgt.org/example.webp'
    WHERE gallery_id=101;
  INSERT INTO gallery_preview_assets(gallery_id,source_url,width,height,updated_at)
    VALUES(101,'https://ehgt.org/example.webp',250,340,'2026-12-24');
`
