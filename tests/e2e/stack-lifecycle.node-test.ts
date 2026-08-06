import assert from 'node:assert/strict'
import test from 'node:test'
import { runManagedStack, signalExitCode, type LifecycleChild, type SignalRegistrar } from './stack-lifecycle.js'

class FakeChild implements LifecycleChild {
  killedWith: NodeJS.Signals[] = []
  private exitListener: ((code: number | null) => void) | undefined
  private errorListener: ((cause: Error) => void) | undefined

  kill(signal: NodeJS.Signals): boolean {
    this.killedWith.push(signal)
    return true
  }

  once(event: 'exit' | 'error', listener: ((code: number | null) => void) | ((cause: Error) => void)): this {
    if (event === 'exit') this.exitListener = listener as (code: number | null) => void
    else this.errorListener = listener as (cause: Error) => void
    return this
  }

  exit(code: number | null): void { this.exitListener?.(code) }
  fail(cause: Error): void { this.errorListener?.(cause) }
}

test('maps supported shutdown signals to conventional nonzero exit codes', () => {
  assert.equal(signalExitCode('SIGINT'), 130)
  assert.equal(signalExitCode('SIGTERM'), 143)
})

for (const [signal, expectedExit] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
  test(`cleans once, forwards ${signal}, and returns ${expectedExit} after the child exits`, async () => {
    const child = new FakeChild()
    const handlers = new Map<NodeJS.Signals, () => void>()
    const registerSignal: SignalRegistrar = (registeredSignal, handler) => { handlers.set(registeredSignal, handler) }
    let cleanups = 0
    const result = runManagedStack({ child, cleanup: () => { cleanups += 1 }, registerSignal })

    handlers.get(signal)?.()
    handlers.get(signal)?.()
    assert.equal(cleanups, 1)
    assert.deepEqual(child.killedWith, [signal])
    child.exit(null)

    assert.equal(await result, expectedExit)
    assert.equal(cleanups, 1)
  })
}

for (const [childExit, expectedCleanups] of [[0, 0], [7, 1]] as const) {
  test(`preserves child exit ${childExit} and performs ${expectedCleanups} fallback cleanups`, async () => {
    const child = new FakeChild()
    let cleanups = 0
    const result = runManagedStack({ child, cleanup: () => { cleanups += 1 }, registerSignal: () => undefined })

    child.exit(childExit)

    assert.equal(await result, childExit)
    assert.equal(cleanups, expectedCleanups)
  })
}
