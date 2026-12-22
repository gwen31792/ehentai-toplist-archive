import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

test('DB 主入口不加载 Zod，校验入口复用同一份榜单周期', async t => {
  // 先观察主入口的实际依赖，防止普通模块间接引入校验代码。
  const validationImports = new Set()
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (/^(?:zod|drizzle-zod)(?:\/|$)/.test(specifier)) validationImports.add(specifier)
      return nextResolve(specifier, context)
    },
  })
  t.after(() => hooks.deregister())

  const db = await import('@ehentai-toplist-archive/db')
  assert.deepEqual([...validationImports], [])

  const validation = await import('@ehentai-toplist-archive/db/zod')
  assert.ok(validationImports.has('zod'))
  assert.ok(validationImports.has('drizzle-zod'))
  assert.deepEqual(validation.periodTypeSchema.options, db.TOPLIST_PERIOD_TYPES)
  assert.equal(validation.periodTypeSchema.safeParse('week').success, false)
  assert.equal(validation.dateStringSchema.safeParse('2024-02-29').success, true)
  assert.equal(validation.galleryInsertSchema.safeParse({ gallery_id: 1 }).success, true)
})

test('积分只属于榜单，画廊表和派生的插入规则都不包含积分', async () => {
  const { galleriesTable, getToplistItemsTableByYear } = await import('@ehentai-toplist-archive/db')
  const { galleryInsertSchema } = await import('@ehentai-toplist-archive/db/zod')
  assert.equal(Object.hasOwn(galleriesTable, 'points'), false)
  assert.deepEqual(galleryInsertSchema.parse({ gallery_id: 1, points: 123 }), { gallery_id: 1 })
  assert.equal(getToplistItemsTableByYear(2026).points.name, 'points')
})
