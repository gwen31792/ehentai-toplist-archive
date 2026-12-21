# 榜单爬虫何时会重复更新 `galleries`

**结论（2026-12-21）**　同一个画廊在首次详情检查前再次上榜，即使榜单带来的资料与库中完全相同，爬虫仍可能对原行执行一次 `UPDATE`。本地已复现。生产发生次数和额外开销尚未量化。本次仅记录问题，未修改写入逻辑。

这次更新不会新增第二条画廊记录，也不会把榜单积分写回 `galleries.points`。同一画廊出现在不同榜单时，各榜的名次和积分都必须分别保存。

## 一个跨榜例子

假设某画廊首次在北京时间 09:20 的月榜出现，09:35 又进入年榜。两次抓到的标题、标签、链接等资料完全相同，只有名次和积分不同。按[现有调度](../apps/crawler/cloudflare.config.ts#L18)，下一轮详情检查要到 10:15 才启动。

| 时刻 | 年度排名表 | `galleries` |
| --- | --- | --- |
| 09:20 月榜 | 保存月榜名次和积分 | 首次插入，`updated_at` 为空 |
| 09:35 年榜 | 保存年榜名次和积分 | 命中同一主键，仍执行更新，更新前后所有字段相同 |
| 10:15 以后，假设详情任务已写入检查日期 | 已有排名不变 | 此后再上榜，榜单摘要不能覆盖已有资料 |

可以省掉的是第二行的画廊资料更新。若第二次带回了之前缺失的有效预览图地址，就应该补写。某页只抓到部分有效排名，重试时再次处理这些画廊，也可能遇到同样的情况。

## 为什么现有条件没拦住

1. [`preparePage`](../apps/crawler/src/toplist-storage.ts#L113) 先校验排名，把通过校验的 ID 对应的画廊资料交给 `storeToplistGalleries`。同一画廊跨榜出现是合法的。
2. [`storeToplistGalleries`](../apps/crawler/src/crawl-toplist.ts#L193) 处理标签翻译，再为每个候选画廊生成一条 UPSERT，每 10 条一批。遇到同一 `gallery_id` 时，[更新条件](../apps/crawler/src/crawl-toplist.ts#L228)只检查 `galleries.updated_at IS NULL`，没有比较执行赋值后各字段是否会变化。
3. [`commitPage`](../apps/crawler/src/toplist-storage.ts#L125) 单独将排名、当期积分和调度进度一起提交。画廊资料没有变化时，这一步仍须正常执行。

`updated_at` 记录的是[详情检查日期](gallery-detail-backfill.md)。整组请求失败时它可能继续为空。整组响应有效但单条详情不可用时，[详情任务](../apps/crawler/src/update-gallery.ts#L43)也可能只写入检查日期。不能通过提前填入该日期来阻止重复更新，否则会改变首查资格。

## 已验证的范围

下表来自真实爬虫写入函数和内存 SQLite。每次只传一个画廊，读取 SQLite 的 `changes()` 并比较整行内容。

| 场景 | `changes()` | 实际效果 |
| --- | ---: | --- |
| 新画廊，标题 A | 1 | 插入一行 |
| 未检查，再次传入标题 A | 1 | **执行了更新，整行内容未变** |
| 未检查，标题 A 改成 B | 1 | 正常补写 |
| 已有检查日期，传入标题 C | 0 | 提交了 UPSERT，条件拦住更新，标题仍为 B |

**不能用跨榜次数推算重复写入次数。** 2026-12-20 首日验收记录中，4,000 条排名涉及 3,635 个不同画廊。相差的 365 条是跨榜多出的排名。仅凭这些记录，无法知道每次写入时该画廊是否已有检查日期、合并后资料是否相同，或是否发生过重试。SQLite 返回 1 也不能直接换算成生产 D1 的物理写入量或费用。

## 如何离线复现

在已安装依赖且完成 `pnpm nx build db` 的仓库根目录执行。使用[现有测试环境](../apps/crawler/test/gallery-fixture.mjs#L11)直接调用写入函数，只提供 ID 和标题，跳过 HTML 解析。测试数据库在内存中，不访问原站或生产 D1。

```sh
(
  cd apps/crawler || exit 1
  node --import tsx --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setup } from './test/gallery-fixture.mjs'
import { storeToplistGalleries } from './src/crawl-toplist.ts'
import { utcDate } from './src/toplist-plan.ts'

test('同一画廊首次详情检查前后的榜单补写', async t => {
  const { db, env } = setup(t, () => assert.fail('不应发起网络请求'))
  const row = () => db.prepare('SELECT * FROM galleries WHERE gallery_id = 1').get()
  async function save(name) {
    await storeToplistGalleries(env, [{ gallery_id: 1, gallery_name: name }], utcDate())
    return db.prepare('SELECT changes() AS n').get().n
  }

  assert.equal(await save('A'), 1)
  const first = row()
  assert.equal(first.updated_at, null)
  assert.equal(first.points, null)

  assert.equal(await save('A'), 1)
  assert.deepEqual(row(), first)

  assert.equal(await save('B'), 1)
  assert.equal(row().gallery_name, 'B')

  db.prepare('UPDATE galleries SET updated_at = ? WHERE gallery_id = 1').run(utcDate())
  const checked = row()
  assert.equal(await save('C'), 0)
  assert.deepEqual(row(), checked)
})
JS
)
```

## 后续若要优化

优先保留现有 `updated_at IS NULL` 保护，在同一条 UPSERT 的更新条件中增加判断，只有至少一个字段的最终值与库中不同才更新。比较时要正确处理 `NULL`、缺省字段和合并规则，尤其是[同日发布时间精度](../apps/crawler/src/utils.ts#L31)、缺图占位值及[标签译文保留](../apps/crawler/src/crawl-toplist.ts#L238)。直接按原始输入比较会把本应保留旧值的情况误判为变化。

验收时，上表第二行的 `changes()` 应从 1 变为 0，其余三行保持不变。另验证未提供的可选字段不覆盖旧值、已知积分和 `created_at` 不变、两个榜单仍分别保存名次和积分。这个改法仍会提交 SQL 并执行冲突检查，不能据此宣称减少了 D1 请求次数。
