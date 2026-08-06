import { describe, expect, it, vi } from 'vitest'
import { createShutdownHandler } from '../src/shutdown.js'

describe('createShutdownHandler', () => {
  it('closes the app and disconnects the database exactly once across repeated signals', async () => {
    const calls: string[] = []
    const close = vi.fn(async () => {
      calls.push('app.close')
    })
    const disconnect = vi.fn(async () => {
      calls.push('prisma.disconnect')
    })
    const setExitCode = vi.fn()
    const shutdown = createShutdownHandler({ close, disconnect, setExitCode })

    await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')])

    expect(calls).toEqual(['app.close', 'prisma.disconnect'])
    expect(close).toHaveBeenCalledOnce()
    expect(disconnect).toHaveBeenCalledOnce()
    expect(setExitCode).toHaveBeenCalledExactlyOnceWith(0)
  })

  it('still disconnects and marks failure when closing the app fails', async () => {
    const error = new Error('close failed')
    const disconnect = vi.fn(async () => undefined)
    const setExitCode = vi.fn()
    const onError = vi.fn()
    const shutdown = createShutdownHandler({
      close: vi.fn(async () => {
        throw error
      }),
      disconnect,
      setExitCode,
      onError,
    })

    await shutdown('SIGTERM')

    expect(disconnect).toHaveBeenCalledOnce()
    expect(setExitCode).toHaveBeenCalledExactlyOnceWith(1)
    expect(onError).toHaveBeenCalledExactlyOnceWith(error, 'SIGTERM')
  })
})
