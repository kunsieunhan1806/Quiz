import type { Client } from 'pg'
import { describe, expect, it, vi } from 'vitest'
import {
  postgresSqlState,
  waitForLockWait,
  waitForLockWaitDetails,
  withDeckBlocker,
  withRowBlocker,
} from './deck-lock-harness.js'

function fakeClient(query: (sql: string) => Promise<{ rows: unknown[] }> = async () => ({ rows: [] })) {
  return {
    connect: vi.fn(async () => {}),
    query: vi.fn(query),
    end: vi.fn(async () => {}),
  }
}

describe('deck lock harness cleanup', () => {
  it.each([
    'User', 'Deck', 'StudySession', 'Card', 'ReviewState', 'QuizQuestionSnapshot',
    'ExamAttempt', 'ExamAnswer', 'ExamMutation',
  ] as const)(
    'can hold a deterministic %s row blocker using only an allowlisted identifier',
    async (table) => {
      const client = fakeClient(async (sql) => sql === 'SELECT pg_backend_pid() AS pid'
        ? { rows: [{ pid: 41 }] }
        : { rows: [] })

      await withRowBlocker(table, 'row-id', async (_client, blockerPid) => {
        expect(blockerPid).toBe(41)
      }, { createClient: () => client as unknown as Client })

      expect(client.query.mock.calls.map(([sql]) => sql)).toContain(`SELECT id FROM "${table}" WHERE id = $1 FOR UPDATE`)
    },
  )

  it('extracts PostgreSQL SQLSTATE through wrapped driver errors', () => {
    expect(postgresSqlState({ cause: { code: '40P01' } })).toBe('40P01')
    expect(postgresSqlState({ code: '23503' })).toBe('23503')
    expect(postgresSqlState(new Error('no state'))).toBeUndefined()
  })

  it('attempts blocker end when connect rejects without attempting rollback', async () => {
    const client = fakeClient()
    client.connect.mockRejectedValueOnce(new Error('blocker connect failed'))

    await expect(withDeckBlocker('deck-id', async () => undefined, { createClient: () => client as unknown as Client })).rejects.toThrow('blocker connect failed')
    expect(client.query).not.toHaveBeenCalled()
    expect(client.end).toHaveBeenCalledOnce()
  })

  it('attempts blocker end but not rollback when BEGIN rejects', async () => {
    const client = fakeClient(async (sql) => {
      if (sql === 'BEGIN') throw new Error('begin failed')
      return { rows: [] }
    })

    await expect(withDeckBlocker('deck-id', async () => undefined, { createClient: () => client as unknown as Client })).rejects.toThrow('begin failed')
    expect(client.query.mock.calls.map(([sql]) => sql)).toEqual(['BEGIN'])
    expect(client.end).toHaveBeenCalledOnce()
  })

  it('attempts observer end when connect rejects', async () => {
    const observer = fakeClient()
    observer.connect.mockRejectedValueOnce(new Error('observer connect failed'))

    await expect(waitForLockWait(41, 1, { createClient: () => observer as unknown as Client, timeoutMs: 0 })).rejects.toThrow('observer connect failed')
    expect(observer.query).not.toHaveBeenCalled()
    expect(observer.end).toHaveBeenCalledOnce()
  })

  it('rolls back before awaiting tracked requests after an observer timeout', async () => {
    let settleRequest = () => {}
    const requestSettled = vi.fn()
    const request = new Promise<void>((resolve) => {
      settleRequest = () => { requestSettled(); resolve() }
    })
    const blocker = fakeClient(async (sql) => {
      if (sql === 'SELECT pg_backend_pid() AS pid') return { rows: [{ pid: 41 }] }
      if (sql === 'ROLLBACK') settleRequest()
      return { rows: [] }
    })
    const observer = fakeClient(async (sql) => sql.includes('WITH RECURSIVE')
      ? { rows: [] }
      : { rows: [{ pid: 99, wait_event_type: null, wait_event: null, blocking_pids: [] }] })

    await expect(withDeckBlocker('deck-id', async (_client, blockerPid, track) => {
      track(request)
      await waitForLockWait(blockerPid, 1, { createClient: () => observer as unknown as Client, timeoutMs: 0 })
    }, { createClient: () => blocker as unknown as Client })).rejects.toThrow(/Expected 1 API backend lock waiters blocked by 41/)

    expect(blocker.query.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK')
    expect(observer.end).toHaveBeenCalledOnce()
    expect(requestSettled).toHaveBeenCalledOnce()
    expect(requestSettled.mock.invocationCallOrder[0]).toBeLessThan(blocker.end.mock.invocationCallOrder[0])
    expect(blocker.end).toHaveBeenCalledOnce()
  })

  it('observes the complete global study lock chain', async () => {
    const observer = fakeClient(async (sql) => {
      expect(sql).toContain('"User"')
      expect(sql).toContain('"Deck"')
      expect(sql).toContain('"StudySession"')
      expect(sql).toContain('"Card"')
      expect(sql).toContain('"ReviewState"')
      expect(sql).toContain('"QuizQuestionSnapshot"')
      expect(sql).toContain('"ExamAttempt"')
      expect(sql).toContain('"ExamAnswer"')
      expect(sql).toContain('"ExamMutation"')
      return { rows: [{ pid: 91 }, { pid: 92 }] }
    })

    await expect(waitForLockWait(41, 2, {
      createClient: () => observer as unknown as Client,
    })).resolves.toEqual([91, 92])
  })

  it('exposes each waiter query and direct blocking relationship for exact lock-order assertions', async () => {
    const observer = fakeClient(async () => ({
      rows: [{ pid: 91, query: 'SELECT id FROM "ExamAttempt" FOR UPDATE', blocking_pids: [41] }],
    }))

    await expect(waitForLockWaitDetails(41, 1, {
      createClient: () => observer as unknown as Client,
    })).resolves.toEqual([{
      pid: 91,
      query: 'SELECT id FROM "ExamAttempt" FOR UPDATE',
      blockingPids: [41],
    }])
  })

  it('surfaces a tracked deadlock SQLSTATE after safely releasing the blocker', async () => {
    const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' })
    const blocker = fakeClient(async (sql) => sql === 'SELECT pg_backend_pid() AS pid'
      ? { rows: [{ pid: 41 }] }
      : { rows: [] })

    await expect(withDeckBlocker('deck-id', async (_client, _pid, track) => {
      track(Promise.reject(deadlock))
    }, { createClient: () => blocker as unknown as Client })).rejects.toThrow(/40P01/)
    expect(blocker.query.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK')
    expect(blocker.end).toHaveBeenCalledOnce()
  })
})
