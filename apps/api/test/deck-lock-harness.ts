import { Client } from 'pg'

export type TrackRequest = <T>(request: PromiseLike<T>) => Promise<T>
export type LockWaitDetail = { pid: number; query: string; blockingPids: number[] }
export type StudyLockTable =
  | 'User'
  | 'Deck'
  | 'StudySession'
  | 'Card'
  | 'ReviewState'
  | 'QuizQuestionSnapshot'
  | 'ExamAttempt'
  | 'ExamAnswer'
  | 'ExamMutation'

export interface LockHarnessOptions {
  createClient?: () => Client
  timeoutMs?: number
  now?: () => number
  yieldControl?: () => Promise<void>
}

export async function withDeckBlocker<T>(
  id: string,
  body: (client: Client, blockerPid: number, track: TrackRequest) => Promise<T>,
  options: LockHarnessOptions = {},
): Promise<T> {
  return withRowBlocker('Deck', id, body, options)
}

export async function withRowBlocker<T>(
  table: StudyLockTable,
  id: string,
  body: (client: Client, blockerPid: number, track: TrackRequest) => Promise<T>,
  options: LockHarnessOptions = {},
): Promise<T> {
  if (!studyLockTables.includes(table)) throw new Error(`Unsupported study lock table: ${String(table)}`)
  const client = options.createClient?.() ?? new Client({ connectionString: process.env.TEST_DATABASE_URL })
  const pendingRequests: Promise<unknown>[] = []
  const track: TrackRequest = <R>(request: PromiseLike<R>) => {
    const pending = Promise.resolve(request)
    pendingRequests.push(pending)
    return pending
  }
  let began = false
  let result: T | undefined
  let bodyError: unknown
  try {
    await client.connect()
    await client.query('BEGIN'); began = true
    const blockerPid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid
    await client.query(`SELECT id FROM "${table}" WHERE id = $1 FOR UPDATE`, [id])
    result = await body(client, blockerPid, track)
  } catch (error) {
    bodyError = error
  } finally {
    if (began) {
      try { await client.query('ROLLBACK') } catch {}
    }
    try { await client.end() } catch {}
  }
  const pendingResults = await Promise.allSettled(pendingRequests)
  const deadlock = pendingResults.find((pending) => pending.status === 'rejected' && postgresSqlState(pending.reason) === '40P01')
  if (deadlock?.status === 'rejected') throw new Error('Tracked PostgreSQL request failed with SQLSTATE 40P01', { cause: deadlock.reason })
  if (postgresSqlState(bodyError) === '40P01') throw new Error('PostgreSQL request failed with SQLSTATE 40P01', { cause: bodyError })
  if (bodyError !== undefined) throw bodyError
  return result as T
}

export async function waitForLockWait(
  blockerPid: number,
  minimum = 1,
  options: LockHarnessOptions = {},
): Promise<number[]> {
  return (await waitForLockWaitDetails(blockerPid, minimum, options)).map(({ pid }) => pid)
}

export async function waitForLockWaitDetails(
  blockerPid: number,
  minimum = 1,
  options: LockHarnessOptions = {},
): Promise<LockWaitDetail[]> {
  const observer = options.createClient?.() ?? new Client({ connectionString: process.env.TEST_DATABASE_URL })
  const now = options.now ?? Date.now
  const yieldControl = options.yieldControl ?? (() => new Promise<void>((resolve) => setImmediate(resolve)))
  try {
    await observer.connect()
    const deadline = now() + (options.timeoutMs ?? 5_000)
    while (true) {
      const result = await observer.query<{
        pid: number
        query: string
        blocking_pids: number[]
      }>(
        `WITH RECURSIVE lock_waiters(pid, path, query, blocking_pids) AS (
          SELECT activity.pid, ARRAY[$1::int, activity.pid], activity.query, pg_blocking_pids(activity.pid)
          FROM pg_stat_activity activity
          WHERE activity.wait_event_type = 'Lock'
            AND $1 = ANY(pg_blocking_pids(activity.pid))
            AND activity.query LIKE '%FOR UPDATE%'
            AND (${studyLockQueryPredicates})
          UNION ALL
          SELECT activity.pid, lock_waiters.path || activity.pid, activity.query, pg_blocking_pids(activity.pid)
          FROM pg_stat_activity activity
          JOIN lock_waiters ON lock_waiters.pid = ANY(pg_blocking_pids(activity.pid))
          WHERE activity.wait_event_type = 'Lock'
            AND NOT activity.pid = ANY(lock_waiters.path)
            AND activity.query LIKE '%FOR UPDATE%'
            AND (${studyLockQueryPredicates})
        )
        SELECT DISTINCT ON (pid) pid, query, blocking_pids FROM lock_waiters ORDER BY pid`,
        [blockerPid],
      )
      const waiters = result.rows.map((row) => ({
        pid: row.pid,
        query: row.query,
        blockingPids: row.blocking_pids,
      }))
      if (waiters.length >= minimum) return waiters
      if (now() >= deadline) {
        const activity = await observer.query<{ pid: number; wait_event_type: string | null; wait_event: string | null; blocking_pids: number[] }>(
          'SELECT pid, wait_event_type, wait_event, pg_blocking_pids(pid) AS blocking_pids FROM pg_stat_activity WHERE datname = current_database() ORDER BY pid',
        )
        throw new Error(`Expected ${minimum} API backend lock waiters blocked by ${blockerPid}; observed ${JSON.stringify(activity.rows)}`)
      }
      await yieldControl()
    }
  } finally {
    try { await observer.end() } catch {}
  }
}

export function postgresSqlState(error: unknown): string | undefined {
  const visited = new Set<unknown>()
  let current = error
  while (current && (typeof current === 'object' || typeof current === 'function') && !visited.has(current)) {
    visited.add(current)
    const record = current as { code?: unknown; cause?: unknown }
    if (typeof record.code === 'string' && /^[0-9A-Z]{5}$/.test(record.code)) return record.code
    current = record.cause
  }
  return undefined
}

const studyLockTables: readonly StudyLockTable[] = [
  'User', 'Deck', 'StudySession', 'Card', 'ReviewState', 'QuizQuestionSnapshot',
  'ExamAttempt', 'ExamAnswer', 'ExamMutation',
]
const studyLockQueryPredicates = studyLockTables
  .map((table) => `activity.query LIKE '%"${table}"%'`)
  .join(' OR ')
