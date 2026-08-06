export type SupportedSignal = 'SIGINT' | 'SIGTERM'

export type LifecycleChild = {
  kill: (signal: NodeJS.Signals) => boolean
  once: (
    event: 'exit' | 'error',
    listener: ((code: number | null) => void) | ((cause: Error) => void),
  ) => unknown
}

export type SignalRegistrar = (signal: SupportedSignal, handler: () => void) => void

export function signalExitCode(signal: SupportedSignal): 130 | 143 {
  return signal === 'SIGINT' ? 130 : 143
}

export async function runManagedStack(options: {
  child: LifecycleChild
  cleanup: () => void
  registerSignal: SignalRegistrar
}): Promise<number> {
  let forwardedSignal: SupportedSignal | undefined
  let cleaned = false
  let shutdownError: unknown
  const cleanupOnce = (): void => {
    if (cleaned) return
    cleaned = true
    options.cleanup()
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    options.registerSignal(signal, () => {
      if (forwardedSignal) return
      forwardedSignal = signal
      options.child.kill(signal)
      try { cleanupOnce() } catch (cause) { shutdownError = cause }
    })
  }

  let exitCode: number | null
  try {
    exitCode = await new Promise<number | null>((resolve, reject) => {
      options.child.once('error', reject)
      options.child.once('exit', resolve)
    })
  } catch (cause) {
    cleanupOnce()
    throw cause
  }

  if (shutdownError) throw shutdownError
  if (forwardedSignal) return signalExitCode(forwardedSignal)
  if (exitCode !== 0) cleanupOnce()
  return exitCode ?? 1
}
