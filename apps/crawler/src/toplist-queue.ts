import { getToplistItemsTableByYear, toplistCrawlRunsTable as runs } from '@ehentai-toplist-archive/db'
import { and, desc, inArray, lt } from 'drizzle-orm'

import { crawlToplistPage } from './crawl-toplist'
import {
  BACKOFF_SECONDS,
  createPlan,
  nextSlot,
  type Page,
  pageMessageSchema,
  REQUEST_GAP_MS,
  RETRY_PROOF_URL,
  retryProofSchema,
  type Run,
  SLOT_MS,
  utcDate,
} from './toplist-plan'
import { commitPage, loadRun, preparePage, updateRun, validateRows } from './toplist-storage'
import { getDbClient, getFetchStub, retryD1Operation } from './utils'

const activeStates = ['pending', 'queued', 'fetching', 'retry'] as const

function frozenPlan(run: Run) {
  const plan = createPlan(run.list_date, run.plan_id.split(',').map(Number))
  if (run.plan_id !== plan[0].plan_id || !plan[run.sequence - 1]) throw new Error('Invalid toplist cursor')
  return plan
}

function delaySeconds(at: number) {
  return Math.max(1, Math.ceil((at - Date.now()) / 1000))
}

function nextMidnight(date: string) {
  return Date.parse(date + 'T00:00:00Z') + 86400000
}

// 冷却可以持续多个归档日。首条消息投递和消费时都检查，避免错过午夜后才返回的限流响应。
async function firstAllowedSlot(env: Env, page: Page) {
  const db = getDbClient(env)
  const previous = await retryD1Operation(() =>
    db
      .select()
      .from(runs)
      .where(lt(runs.list_date, page.list_date))
      .orderBy(desc(runs.not_before), desc(runs.list_date))
      .limit(1)
      .get(),
  )
  // 旧请求可能在 D1 写入中断后才被封存。只接受与该次认领匹配的回执。
  const backup = previous?.failure === 'expired' ? await confirmedRetry(env, previous) : undefined
  return nextSlot(page.scheduled_at, Math.max(previous?.not_before ?? 0, backup ?? 0))
}

async function stop(env: Env, run: Run, failure: string, not_before = run.not_before) {
  const stopped = await updateRun(env, run, { status: 'stopped', failure, not_before })
  // 午夜启动可能已经封存这次认领。仍按原序号和认领标识补记冷却，不重启旧榜。
  if (!stopped && not_before > run.not_before) await updateRun(env, { ...run, status: 'stopped' }, { not_before })
  if (stopped) console.warn('Toplist stopped.', { date: run.list_date, sequence: run.sequence, failure })
}

// 只在首次启动、切换到新页或补投时 send。每次补投更换标识，旧副本不能启动第二条链。
async function dispatch(env: Env, run: Run, page: Page) {
  const earliest = run.sequence === 1 ? await firstAllowedSlot(env, page) : page.scheduled_at
  const due = nextSlot(earliest, Math.max(Date.now(), run.not_before))
  if (run.list_date !== utcDate() || due >= nextMidnight(run.list_date))
    return stop(env, run, 'no_slot', Math.max(earliest, run.not_before))
  const dispatch_id = crypto.randomUUID()
  const sending = await updateRun(env, run, { status: 'pending', dispatch_id, not_before: due })
  if (!sending) return
  const { list_date, period_type, plan_id } = page
  let sent = false
  try {
    await env.TOPLIST_QUEUE.send(
      { version: 2, list_date, period_type, page: page.page, plan_id, dispatch_id },
      { delaySeconds: Math.max(0, Math.ceil((due - Date.now()) / 1000)) },
    )
    sent = true
    await updateRun(env, sending, { status: 'queued' })
  } catch {
    console.error('Toplist dispatch unconfirmed.', { date: run.list_date, sequence: run.sequence, sent })
    if (!sent) await updateRun(env, sending, { dispatch_id: null })
    throw new Error('Toplist dispatch failed')
  }
}

// Cron 和旧队列只负责启动或恢复投递。它们不能代替消费者提交页面、跳过冷却或改变序号。
export async function startToplistPlan(env: Env, time: number) {
  const date = utcDate(time)
  if (date !== utcDate()) {
    console.warn('Ignoring expired toplist start.', { date })
    return
  }
  getToplistItemsTableByYear(date)
  const db = getDbClient(env)
  const first = createPlan(date)[0]
  await retryD1Operation(() =>
    db.batch([
      db
        .update(runs)
        .set({ status: 'stopped', failure: 'expired' })
        .where(and(lt(runs.list_date, date), inArray(runs.status, activeStates))),
      db
        .insert(runs)
        .values({ list_date: date, plan_id: first.plan_id, not_before: first.scheduled_at })
        .onConflictDoNothing(),
    ]),
  )
  const run = await loadRun(env, date)
  if (!run) throw new Error('Toplist run missing')
  if (run.status === 'fetching' || run.status === 'complete' || run.status === 'incomplete' || run.status === 'stopped')
    return
  if (run.dispatch_id && Date.now() < run.not_before + SLOT_MS) return
  await dispatch(env, run, frozenPlan(run)[run.sequence - 1])
}

type Outcome = Awaited<ReturnType<typeof preparePage>>

// Queue 的投递次数从 1 开始。退避只用于原消息，重试不推进序号，也不 send 新消息。
function nextRun(run: Run, plan: Page[], outcome: Outcome, attempts: number, started: number): Run {
  const { failure, cooldownUntil } = outcome
  // 停止、跳页和末页完成都会结束当前投递，仍需让后续归档日看到最后一次限流。
  const not_before = cooldownUntil ?? run.not_before
  const wait = BACKOFF_SECONDS.at(attempts - 1)
  const midnight = nextMidnight(run.list_date)
  if (failure && wait !== undefined) {
    const due = cooldownUntil ?? Date.now() + wait * 1000
    if (!Number.isSafeInteger(due) || due >= midnight) {
      return { ...run, status: 'stopped', failure, not_before }
    }
    return { ...run, status: 'retry', not_before: due, failure }
  }
  const next = plan[run.sequence]
  const failed_pages = run.failed_pages + Number(!!failure)
  const advanced = { ...run, sequence: run.sequence + 1, failed_pages, dispatch_id: null, failure: null, not_before }
  if (!next) return { ...advanced, status: failed_pages ? 'incomplete' : 'complete' }
  // 重试耗尽只跳过本页。下一页仍须等最后一次限流解除，再取首个可用时隙。
  const earliest = Math.max(Date.now(), started + REQUEST_GAP_MS, cooldownUntil ?? 0)
  const due = nextSlot(next.scheduled_at, earliest)
  if (!Number.isSafeInteger(due) || due >= midnight) return { ...advanced, status: 'stopped', failure: 'no_slot' }
  return { ...advanced, status: 'pending', not_before: due }
}

// 只有确定未发请求或已知允许重试时才留回执。代理故障也不能缩短原消息的冷却时间。
async function rememberRetry(env: Env, claim_id: string, not_before: number) {
  try {
    const response = await getFetchStub(env).fetch(RETRY_PROOF_URL, {
      method: 'PUT',
      body: JSON.stringify({ claim_id, not_before }),
    })
    if (response.ok) return
  } catch {
    // 缺少回执时由重投分支保守停抓。
  }
  console.error('Toplist retry proof unavailable.')
}

async function confirmedRetry(env: Env, run: Run) {
  if (!run.claim_id) return
  try {
    const response = await getFetchStub(env).fetch(RETRY_PROOF_URL)
    if (!response.ok) return
    const proof = retryProofSchema.safeParse(await response.json())
    if (proof.success && proof.data.claim_id === run.claim_id) return proof.data.not_before
  } catch {
    console.error('Toplist retry proof read failed.')
  }
  return undefined
}

// 先回读排除已提交。排名写入失败不能推进，明确的停止或冷却决定仍可单独落库。
async function afterWriteError(env: Env, run: Run, page: Page, planned: Run, outcome?: Outcome): Promise<Run | number> {
  // 尚未完成校验或推进序号所需的排名未写入，只能重试本页。无排名待写时可单独记账。
  const needsRows = planned.sequence !== run.sequence && outcome?.rows.length
  const fallback: Run =
    planned.status === 'fetching' || needsRows
      ? { ...run, status: 'retry', not_before: Date.now() + 60_000, failure: 'storage' }
      : planned
  const due = fallback.status === 'stopped' ? nextMidnight(run.list_date) : fallback.not_before
  console.error('Toplist commit unconfirmed.', {
    date: run.list_date,
    sequence: run.sequence,
    failure: outcome?.failure ?? 'storage',
    due,
  })
  try {
    const saved = await loadRun(env, run.list_date)
    if (saved && (saved.status !== 'fetching' || saved.sequence !== run.sequence || saved.claim_id !== run.claim_id))
      return saved
    // 批写回滚后只重查本次尝试提交的行。能复核的冲突才归为数据错误，读失败仍按存储故障处理。
    if (outcome?.rows.length) {
      const check = await validateRows(env, page, outcome.rows).catch(() => undefined)
      if (check?.failure === 'rank_conflict' || check?.failure === 'points_conflict') fallback.failure = check.failure
    }
    return (await updateRun(env, run, fallback)) ?? delaySeconds(due)
  } catch {
    const knownResponse = outcome?.failure !== 'network' && outcome?.failure !== 'timeout'
    if (knownResponse && fallback.status === 'retry' && run.claim_id) await rememberRetry(env, run.claim_id, due)
    return delaySeconds(due)
  }
}

// 仅返回原消息的重试延迟。确认和 retry 统一由 queue() 执行一次。
export async function consumeToplistPage(env: Env, body: unknown, attempts: number): Promise<number | void> {
  const parsed = pageMessageSchema.safeParse(body)
  if (!parsed.success) {
    console.warn('Invalid toplist page message.')
    return
  }
  const msg = parsed.data
  let run
  try {
    run = await loadRun(env, msg.list_date)
  } catch {
    console.error('Toplist run read failed before request.', {
      date: msg.list_date,
      period: msg.period_type,
      page: msg.page,
    })
    return 60
  }
  if (!run || run.plan_id !== msg.plan_id) {
    console.warn('Unknown toplist plan.', { date: msg.list_date })
    return
  }
  if (run.status === 'stopped' || run.status === 'complete' || run.status === 'incomplete') return
  if (run.list_date !== utcDate()) {
    if (run.list_date < utcDate()) await stop(env, run, 'expired')
    return
  }
  const plan = frozenPlan(run)
  const page = plan[run.sequence - 1]
  const incoming = plan.find(p => p.period_type === msg.period_type && p.page === msg.page)
  if (!incoming) {
    console.warn('Message outside frozen toplist plan.', { date: run.list_date })
    return
  }
  if (incoming.sequence !== run.sequence) {
    // 排名已随序号提交，但下一条尚未成功发送或记账。重投只补发，不重新访问原站。
    if (incoming.sequence === run.sequence - 1 && run.status === 'pending') await dispatch(env, run, page)
    return
  }
  if (run.dispatch_id !== msg.dispatch_id) return
  if (run.status === 'fetching') {
    if (attempts === 1) return
    const due = await confirmedRetry(env, run)
    if (!due) return stop(env, run, 'unconfirmed_response')
    if (due >= nextMidnight(run.list_date)) return stop(env, run, 'no_slot', due)
    if (Date.now() < due) return delaySeconds(due)
  }
  // 已经安排原消息重试，首次投递的重复副本不能再生成一次重试。
  if (run.status === 'retry' && attempts === 1) return
  if (Date.now() < run.not_before) return delaySeconds(run.not_before)
  if (run.sequence === 1) {
    const due = await firstAllowedSlot(env, page)
    if (due >= nextMidnight(run.list_date)) return stop(env, run, 'no_slot', due)
    if (Date.now() < due) {
      await updateRun(env, run, { not_before: due })
      return delaySeconds(due)
    }
  }
  // 重投沿用 dispatch_id。每次认领都换 claim_id，使过期回执和并发认领不能授权本次请求。
  const claim_id = crypto.randomUUID()
  let fetching
  try {
    fetching = await updateRun(env, run, { status: 'fetching', claim_id })
  } catch {
    console.error('Toplist claim unconfirmed before request.', { date: run.list_date, sequence: run.sequence })
    await rememberRetry(env, claim_id, Date.now() + 60_000)
    return 60
  }
  if (!fetching) return
  if (utcDate() !== run.list_date) return stop(env, fetching, 'expired')
  const started = Date.now()
  const fetched = await crawlToplistPage(env, page)
  // 跨日限流没有同日重试来恢复丢失的写入。先备份截止时间，响应跨日也只丢弃榜单内容。
  const cooldownUntil = 'failure' in fetched ? fetched.cooldownUntil : undefined
  if (cooldownUntil && cooldownUntil >= nextMidnight(run.list_date)) await rememberRetry(env, claim_id, cooldownUntil)
  if (utcDate() !== run.list_date) return stop(env, fetching, 'expired', cooldownUntil)
  let planned = fetching
  let outcome: Outcome | undefined
  let result: Run | number | undefined
  try {
    outcome = await preparePage(env, page, fetched)
    planned = nextRun(fetching, plan, outcome, attempts, started)
    result = await commitPage(env, fetching, outcome.rows, planned)
    console.info('Toplist page processed.', {
      requestedAt: started,
      fetchedAt: 'data' in fetched ? fetched.fetchedAt : undefined,
      date: page.list_date,
      sequence: page.sequence,
      period: page.period_type,
      page: page.page,
      delivery: attempts,
      failure: outcome.failure,
      ranks: outcome.rows.length,
      points: outcome.rows.filter(row => row.points !== null).length,
      elapsedMs: Date.now() - started,
      delayMs: started - page.scheduled_at,
    })
  } catch {
    result = await afterWriteError(env, fetching, page, planned, outcome)
  }
  if (typeof result === 'number') return result
  if (!result) return stop(env, fetching, 'expired', cooldownUntil)
  if (result.status === 'retry') return delaySeconds(result.not_before)
  if (result.status === 'pending') {
    if (result.sequence === run.sequence + 1 && !result.dispatch_id)
      await dispatch(env, result, plan[result.sequence - 1])
    return
  }
  if (result.status === 'queued' || result.status === 'fetching') return
  console.info('Toplist plan finished.', {
    date: run.list_date,
    status: result.status,
    planned: plan.length,
    failed: result.failed_pages,
    remaining: plan.length - result.sequence + 1,
    failure: result.failure,
  })
}
