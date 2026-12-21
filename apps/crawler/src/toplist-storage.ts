import { getToplistItemsTableByYear, toplistCrawlRunsTable as runs } from '@ehentai-toplist-archive/db'
import { and, between, eq, inArray, isNull, or, sql } from 'drizzle-orm'

import { type FetchResult, storeToplistGalleries } from './crawl-toplist'
import { PAGE_SIZE, type Page, type Run, utcDate } from './toplist-plan'
import { getDbClient, retryD1Operation } from './utils'

import type { ToplistItem } from './types'

export function loadRun(env: Env, date: string) {
  const db = getDbClient(env)
  return retryD1Operation(() => db.select().from(runs).where(eq(runs.list_date, date)).get())
}

// 只允许当前投递改变当前序号。旧消息、并发启动和迟到的恢复都不能覆盖新状态。
function current(run: Run, nextStatus?: Run['status']) {
  // 零延迟投递可能先被读到，随后发送方才记为 queued。只有认领同一投递时允许这一步记账穿插。
  const status =
    nextStatus === 'fetching' && run.status === 'pending'
      ? inArray(runs.status, ['pending', 'queued'])
      : eq(runs.status, run.status)
  return and(
    eq(runs.list_date, run.list_date),
    eq(runs.plan_id, run.plan_id),
    eq(runs.sequence, run.sequence),
    status,
    eq(runs.not_before, run.not_before),
    run.dispatch_id === null ? isNull(runs.dispatch_id) : eq(runs.dispatch_id, run.dispatch_id),
    run.claim_id === null ? isNull(runs.claim_id) : eq(runs.claim_id, run.claim_id),
  )
}

export async function updateRun(env: Env, run: Run, change: Partial<Run>) {
  const db = getDbClient(env)
  let replay = false
  return retryD1Operation(async () => {
    // D1 可能已经更新成功，只是响应超时。先确认这一次变更，避免重复认领或误判成中断。
    if (replay) {
      const saved = await loadRun(env, run.list_date)
      const expected = { ...run, ...change }
      if (saved && Object.keys(expected).every(key => saved[key as keyof Run] === expected[key as keyof Run]))
        return saved
    }
    replay = true
    return db.update(runs).set(change).where(current(run, change.status)).returning().get()
  })
}

// 同一页内重复的 ID 和名次都无法判定归属，冲突双方均不写。错页不能污染相邻页。
export async function validateRows(env: Env, page: Page, items: ToplistItem[], idConflicts: number[] = []) {
  const start = page.page * PAGE_SIZE + 1
  const end = start + PAGE_SIZE - 1
  if (items.length > PAGE_SIZE || items.some(item => item.rank < start || item.rank > end)) {
    return { rows: [], failure: 'wrong_page' }
  }
  const table = getToplistItemsTableByYear(page.list_date)
  const db = getDbClient(env)
  // 原复合主键无法拦截同一名次不同 ID，或同一 ID 在其他页再次出现。
  const existing = !items.length
    ? []
    : await retryD1Operation(() =>
        db
          .select({ rank: table.rank, gallery_id: table.gallery_id, points: table.points })
          .from(table)
          .where(
            and(
              eq(table.list_date, page.list_date),
              eq(table.period_type, page.period_type),
              or(
                between(table.rank, start, end),
                inArray(
                  table.gallery_id,
                  items.map(i => i.gallery_id),
                ),
              ),
            ),
          ),
      )
  const conflicts = idConflicts.map(rank => ({ rank, reason: 'id_conflict' }))
  const reject = (rank: number, reason: string) => {
    conflicts.push({ rank, reason })
    return false
  }
  const rows = items.filter(item => {
    const matches = (other: Pick<ToplistItem, 'rank' | 'gallery_id'>) =>
      other.rank === item.rank || other.gallery_id === item.gallery_id
    if (items.some(other => other !== item && matches(other))) return reject(item.rank, 'duplicate')
    for (const other of existing) {
      if (!matches(other)) continue
      if (other.rank !== item.rank || other.gallery_id !== item.gallery_id) {
        return reject(item.rank, 'rank_conflict')
      }
      if (other.points !== null && item.points !== null && other.points !== item.points) {
        return reject(item.rank, 'points_conflict')
      }
    }
    return true
  })
  if (conflicts.length) {
    console.warn('Toplist conflicts.', {
      date: page.list_date,
      sequence: page.sequence,
      period: page.period_type,
      conflicts,
    })
    return { rows, failure: conflicts[0].reason }
  }
  if (rows.length !== PAGE_SIZE) return { rows, failure: 'missing_rows' }
  return { rows, failure: rows.some(row => row.points === null) ? 'missing_points' : null }
}

// 缺行或坏分仍保留本次可信的排名。每页核对结果写日志，历史覆盖范围直接查年度表。
export async function preparePage(env: Env, page: Page, result: FetchResult) {
  if ('failure' in result) return { rows: [] as ToplistItem[], ...result }
  const checked = await validateRows(env, page, result.data.toplistItems, result.data.idConflicts)
  const allowed = new Set(checked.rows.map(item => item.gallery_id))
  await storeToplistGalleries(
    env,
    result.data.galleries.filter(g => allowed.has(g.gallery_id)),
    page.list_date,
  )
  return { ...checked, cooldownUntil: undefined }
}

// 单个 D1 batch 内先写至多五组排名，再推进当日序号。任何一组失败都不会推进。
export async function commitPage(env: Env, run: Run, rows: ToplistItem[], next: Run) {
  const db = getDbClient(env)
  const table = getToplistItemsTableByYear(run.list_date)
  const inserts = []
  for (let i = 0; i < rows.length; i += 10) {
    inserts.push(
      db
        .insert(table)
        .values(rows.slice(i, i + 10))
        .onConflictDoUpdate({
          target: [table.gallery_id, table.rank, table.list_date, table.period_type],
          set: { points: sql`excluded.points` },
          setWhere: isNull(table.points),
        }),
    )
  }

  // 校验与提交之间若有其他写入方，不能把冲突当成已完成。每条有效输入至少已有一行，
  // 因而相关行数多于输入即存在重复名次或 ID。已知分数还须与输入一致。
  const expected = JSON.stringify(rows.map(r => [r.rank, r.gallery_id, r.points]))
  const consistent =
    rows.length === 0
      ? sql`1`
      : sql`(
    WITH expected AS (SELECT json_extract(value,'$[0]') AS rank, json_extract(value,'$[1]') AS gid,
      json_extract(value,'$[2]') AS points FROM json_each(${expected}))
    SELECT count(*) = ${rows.length} AND count(e.gid) = ${rows.length}
    FROM ${table} t LEFT JOIN expected e ON t.rank=e.rank AND t.gallery_id=e.gid
      AND (e.points IS NULL OR e.points=t.points)
    WHERE t.list_date=${run.list_date} AND t.period_type=${rows[0].period_type}
      AND (t.rank IN (SELECT rank FROM expected) OR t.gallery_id IN (SELECT gid FROM expected))
  )`
  // WHERE 未命中不会令 batch 回滚。用 status 的非空约束让陈旧或冲突的整批写入失败。
  const mark = db
    .update(runs)
    .set({
      sequence: next.sequence,
      failed_pages: next.failed_pages,
      dispatch_id: next.dispatch_id,
      not_before: next.not_before,
      failure: next.failure,
      status: sql`CASE WHEN ${current(run)} AND ${consistent} THEN ${next.status} END`,
    })
    .where(eq(runs.list_date, run.list_date))
  const [first, ...rest] = [...inserts, mark]
  let replay = false
  return retryD1Operation(async () => {
    if (replay) {
      const saved = await loadRun(env, run.list_date)
      if (saved && (saved.sequence !== run.sequence || saved.status !== run.status || saved.claim_id !== run.claim_id))
        return saved
    }
    if (utcDate() !== run.list_date) return undefined
    replay = true
    await db.batch([first, ...rest])
    return next
  })
}
