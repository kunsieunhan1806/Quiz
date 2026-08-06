export type ShutdownSignal = 'SIGINT' | 'SIGTERM'

type ShutdownDependencies = {
  close(): Promise<unknown>
  disconnect(): Promise<unknown>
  setExitCode(code: number): void
  onError?(error: unknown, signal: ShutdownSignal): void
}

export function createShutdownHandler(dependencies: ShutdownDependencies) {
  let shutdownPromise: Promise<void> | undefined

  return (signal: ShutdownSignal): Promise<void> => {
    shutdownPromise ??= (async () => {
      let failure: unknown

      try {
        await dependencies.close()
      } catch (error) {
        failure = error
      }

      try {
        await dependencies.disconnect()
      } catch (error) {
        failure ??= error
      }

      dependencies.setExitCode(failure === undefined ? 0 : 1)
      if (failure !== undefined) {
        dependencies.onError?.(failure, signal)
      }
    })()

    return shutdownPromise
  }
}
