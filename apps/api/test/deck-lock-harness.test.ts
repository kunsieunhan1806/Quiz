import type { Client } from 'pg'
import { describe, expect, it, vi } from 'vitest'
import { waitForLockWait, withDeckBlocker } from './deck-lock-harness.js'

function fakeClient(query: (sql: string) => Promise<{ rows: unknown[] }> = async () => ({ rows: [] })) {
  return {
    connect: vi.fn(async () => {}),
    query: vi.fn(query),
    end: vi.fn(async () => {}),
  }
}

describe('deck lock harness cleanup', () => {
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
})
