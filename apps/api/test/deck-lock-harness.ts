import { Client } from 'pg'

export type TrackRequest = <T>(request: PromiseLike<T>) => Promise<T>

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
  const client = options.createClient?.() ?? new Client({ connectionString: process.env.TEST_DATABASE_URL })
  const pendingRequests: Promise<unknown>[] = []
  const track: TrackRequest = <R>(request: PromiseLike<R>) => {
    const pending = Promise.resolve(request)
    pendingRequests.push(pending)
    return pending
  }
  let began = false
  try {
    await client.connect()
    await client.query('BEGIN'); began = true
    const blockerPid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid
    await client.query('SELECT id FROM "Deck" WHERE id = $1 FOR UPDATE', [id])
    return await body(client, blockerPid, track)
  } finally {
    if (began) {
      try { await client.query('ROLLBACK') } catch {}
    }
    try { await client.end() } catch {}
    await Promise.allSettled(pendingRequests)
  }
}

export async function waitForLockWait(
  blockerPid: number,
  minimum = 1,
  options: LockHarnessOptions = {},
): Promise<number[]> {
  const observer = options.createClient?.() ?? new Client({ connectionString: process.env.TEST_DATABASE_URL })
  const now = options.now ?? Date.now
  const yieldControl = options.yieldControl ?? (() => new Promise<void>((resolve) => setImmediate(resolve)))
  try {
    await observer.connect()
    const deadline = now() + (options.timeoutMs ?? 5_000)
    while (true) {
      const result = await observer.query<{ pid: number }>(
        `WITH RECURSIVE lock_waiters(pid, path) AS (
          SELECT activity.pid, ARRAY[$1::int, activity.pid]
          FROM pg_stat_activity activity
          WHERE activity.wait_event_type = 'Lock'
            AND $1 = ANY(pg_blocking_pids(activity.pid))
            AND activity.query LIKE '%FROM "Deck"%FOR UPDATE%'
          UNION ALL
          SELECT activity.pid, lock_waiters.path || activity.pid
          FROM pg_stat_activity activity
          JOIN lock_waiters ON lock_waiters.pid = ANY(pg_blocking_pids(activity.pid))
          WHERE activity.wait_event_type = 'Lock'
            AND NOT activity.pid = ANY(lock_waiters.path)
            AND activity.query LIKE '%FROM "Deck"%FOR UPDATE%'
        )
        SELECT DISTINCT pid FROM lock_waiters ORDER BY pid`,
        [blockerPid],
      )
      const waiterPids = [...new Set(result.rows.map((row) => row.pid))]
      if (waiterPids.length >= minimum) return waiterPids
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
