import {
  isCjkIdeograph,
  validateHanziCharacterData,
  type HanziCharacterData,
} from '@hanzi/shared'
import HanziWriter, {
  type HanziWriterOptions,
  type QuizOptions,
  type StrokeData,
} from 'hanzi-writer'

export type WritingCharacterMetadata = {
  character: string
  strokeCount: number
}

export type WritingQuizResult = WritingCharacterMetadata & {
  mistakes: number
  hints: number
  completed: true
}

export type WriterAdapterCallbacks = {
  onMistake?: (mistakes: number) => void
  onStrokeAccepted?: (acceptedStrokeCount: number) => void
}

export type WriterDimensions = {
  width: number
  height: number
}

export type WriterAdapter = {
  load(character: string): Promise<WritingCharacterMetadata>
  startQuiz(): Promise<WritingQuizResult>
  cancelActiveStroke(): Promise<WritingQuizResult>
  restartQuiz(): Promise<WritingQuizResult>
  animate(): Promise<void>
  showHint(): Promise<void>
  updateDimensions(dimensions: WriterDimensions): void
  dispose(): Promise<void>
}

export class WritingDataUnavailable extends Error {
  readonly code = 'WRITING_DATA_UNAVAILABLE' as const

  constructor(readonly character: string, cause?: unknown) {
    super(`Writing data is unavailable for ${character}`, cause === undefined ? undefined : { cause })
    this.name = 'WritingDataUnavailable'
  }
}

export class WritingOperationCancelled extends Error {
  readonly code = 'WRITING_OPERATION_CANCELLED' as const

  constructor(readonly operation: string) {
    super(`Writing operation was cancelled: ${operation}`)
    this.name = 'WritingOperationCancelled'
  }
}

type Deferred<T> = {
  promise: Promise<T>
  resolve(value: T): void
  reject(reason: unknown): void
}

type ActiveQuiz = Deferred<WritingQuizResult> & {
  generation: number
  token: number
}

type ActiveOperation = Deferred<void> & {
  generation: number
}

type ActiveLoad = Deferred<never> & {
  completion: Promise<void>
  generation: number
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  void promise.catch(() => undefined)
  return { promise, resolve, reject }
}

function rejected<T>(reason: unknown): Promise<T> {
  const operation = deferred<T>()
  operation.reject(reason)
  return operation.promise
}

export function createWriterAdapter(
  target: HTMLElement,
  callbacks: WriterAdapterCallbacks,
): WriterAdapter {
  let writer: HanziWriter | null = null
  let current: WritingCharacterMetadata | null = null
  let generation = 0
  let quizToken = 0
  let disposed = false
  let acceptedStrokeCount = 0
  let mistakes = 0
  let hints = 0
  let dimensions: WriterDimensions = { width: 280, height: 280 }
  let activeQuiz: ActiveQuiz | null = null
  let activeLoad: ActiveLoad | null = null
  let animationFlight: ActiveOperation | null = null
  let hintFlight: ActiveOperation | null = null
  const dataCache = new Map<string, HanziCharacterData>()

  function cancellation(operation: string): WritingOperationCancelled {
    return new WritingOperationCancelled(operation)
  }

  function requireReady(operation: string): { writer: HanziWriter; metadata: WritingCharacterMetadata } {
    if (disposed) throw cancellation(operation)
    if (!writer || !current) throw new Error('Load a character before starting a writing operation')
    return { writer, metadata: current }
  }

  async function fetchLocalData(character: string): Promise<HanziCharacterData> {
    if (disposed) throw cancellation('load')
    const cached = dataCache.get(character)
    if (cached) return cached

    try {
      if (!isCjkIdeograph(character)) throw new Error('Expected one assigned CJK ideograph')
      const url = `/hanzi-data/${encodeURIComponent(character)}.json`
      const response = await fetch(url)
      if (response.status !== 200) throw new Error(`Unexpected HTTP status ${response.status}`)
      const data = validateHanziCharacterData(await response.json(), url)
      if (!disposed) dataCache.set(character, data)
      return data
    } catch (cause) {
      if (cause instanceof WritingOperationCancelled) throw cause
      if (cause instanceof WritingDataUnavailable) throw cause
      throw new WritingDataUnavailable(character, cause)
    }
  }

  async function loadWriterData(character: string): Promise<HanziCharacterData> {
    const requestGeneration = generation
    const data = await fetchLocalData(character)
    if (disposed || requestGeneration !== generation) throw cancellation('load')
    return data
  }

  function cancelQuizPromise(operation: string): void {
    const pending = activeQuiz
    activeQuiz = null
    pending?.reject(cancellation(operation))
  }

  function cancelLoadPromise(operation: string): void {
    const pending = activeLoad
    activeLoad = null
    pending?.reject(cancellation(operation))
  }

  function cancelOperation(operation: ActiveOperation | null, name: string): void {
    operation?.reject(cancellation(name))
  }

  function cancelLocalOperations(operation: string): void {
    cancelQuizPromise(operation)
    cancelOperation(animationFlight, operation)
    cancelOperation(hintFlight, operation)
    animationFlight = null
    hintFlight = null
  }

  function load(character: string): Promise<WritingCharacterMetadata> {
    if (disposed) return rejected(cancellation('load'))
    const loadGeneration = ++generation
    cancelLoadPromise('character replaced')
    cancelLocalOperations('character replaced')
    writer?.cancelQuiz()
    const operation = deferred<never>() as ActiveLoad
    operation.generation = loadGeneration
    operation.completion = Promise.resolve()
    activeLoad = operation

    const loading = (async (): Promise<WritingCharacterMetadata> => {
      try {
        const data = await Promise.race([
          fetchLocalData(character),
          operation.promise,
        ])
        if (disposed || loadGeneration !== generation) throw cancellation('load')

        if (!writer) {
          const options: Partial<HanziWriterOptions> = {
            ...dimensions,
            padding: 14,
            strokeColor: '#8c491a',
            radicalColor: '#7a8a5e',
            outlineColor: 'rgba(140,73,26,.16)',
            acceptBackwardsStrokes: false,
            showHintAfterMisses: false,
            charDataLoader: (requestedCharacter) => loadWriterData(requestedCharacter),
          }
          writer = HanziWriter.create(target, character, options)
        }
        await Promise.race([
          writer.setCharacter(character),
          operation.promise,
        ])

        if (disposed || loadGeneration !== generation) throw cancellation('load')
        current = { character, strokeCount: data.strokes.length }
        acceptedStrokeCount = 0
        mistakes = 0
        hints = 0
        return current
      } finally {
        if (activeLoad === operation) activeLoad = null
      }
    })()

    operation.completion = loading.then(
      () => undefined,
      () => undefined,
    )
    return loading
  }

  function beginQuiz(quizStartStrokeNum: number): Promise<WritingQuizResult> {
    const ready = requireReady('quiz')
    const operation = deferred<WritingQuizResult>() as ActiveQuiz
    operation.generation = generation
    operation.token = ++quizToken
    activeQuiz = operation
    const mistakeOffset = mistakes

    const isCurrent = (): boolean => (
      !disposed
      && activeQuiz === operation
      && operation.generation === generation
      && operation.token === quizToken
    )

    const options: Partial<QuizOptions> = {
      acceptBackwardsStrokes: false,
      showHintAfterMisses: false,
      quizStartStrokeNum,
      onMistake(stroke: StrokeData) {
        if (!isCurrent()) return
        mistakes = Math.max(mistakes, mistakeOffset + stroke.totalMistakes)
        callbacks.onMistake?.(mistakes)
      },
      onCorrectStroke(stroke: StrokeData) {
        if (!isCurrent()) return
        acceptedStrokeCount = Math.max(acceptedStrokeCount, stroke.strokeNum + 1)
        callbacks.onStrokeAccepted?.(acceptedStrokeCount)
      },
      onComplete(summary) {
        if (!isCurrent()) return
        mistakes = Math.max(mistakes, mistakeOffset + summary.totalMistakes)
        activeQuiz = null
        operation.resolve({
          ...ready.metadata,
          mistakes,
          hints,
          completed: true,
        })
      },
    }

    try {
      void Promise.resolve(ready.writer.quiz(options)).catch((cause: unknown) => {
        if (!isCurrent()) return
        activeQuiz = null
        operation.reject(cause)
      })
    } catch (cause) {
      activeQuiz = null
      operation.reject(cause)
    }

    return operation.promise
  }

  function startQuiz(): Promise<WritingQuizResult> {
    try {
      const ready = requireReady('quiz')
      ready.writer.cancelQuiz()
      cancelQuizPromise('quiz replaced')
      acceptedStrokeCount = 0
      mistakes = 0
      hints = 0
      return beginQuiz(0)
    } catch (cause) {
      return rejected(cause)
    }
  }

  function cancelActiveStroke(): Promise<WritingQuizResult> {
    try {
      const ready = requireReady('active stroke')
      ready.writer.cancelQuiz()
      cancelQuizPromise('active stroke')
      return beginQuiz(acceptedStrokeCount)
    } catch (cause) {
      return rejected(cause)
    }
  }

  function restartQuiz(): Promise<WritingQuizResult> {
    try {
      const ready = requireReady('quiz restart')
      ready.writer.cancelQuiz()
      cancelQuizPromise('quiz restart')
      cancelOperation(hintFlight, 'quiz restart')
      hintFlight = null
      acceptedStrokeCount = 0
      return beginQuiz(0)
    } catch (cause) {
      return rejected(cause)
    }
  }

  function animate(): Promise<void> {
    if (animationFlight) return animationFlight.promise
    let ready: { writer: HanziWriter; metadata: WritingCharacterMetadata }
    try {
      ready = requireReady('animation')
    } catch (cause) {
      return rejected(cause)
    }
    ready.writer.cancelQuiz()
    cancelQuizPromise('animation')
    const operation = deferred<void>() as ActiveOperation
    operation.generation = generation
    animationFlight = operation

    const settle = (canceled = false): void => {
      if (animationFlight !== operation) return
      animationFlight = null
      if (disposed || operation.generation !== generation || canceled) {
        operation.reject(cancellation('animation'))
      } else {
        operation.resolve()
      }
    }

    try {
      void Promise.resolve(ready.writer.animateCharacter({
        onComplete: ({ canceled }) => settle(canceled),
      })).then(() => settle()).catch((cause: unknown) => {
        if (animationFlight !== operation) return
        animationFlight = null
        operation.reject(cause)
      })
    } catch (cause) {
      animationFlight = null
      operation.reject(cause)
    }

    return operation.promise
  }

  function showHint(): Promise<void> {
    if (hintFlight) return hintFlight.promise
    let ready: { writer: HanziWriter; metadata: WritingCharacterMetadata }
    try {
      ready = requireReady('hint')
    } catch (cause) {
      return rejected(cause)
    }
    const operation = deferred<void>() as ActiveOperation
    operation.generation = generation
    hintFlight = operation
    hints += 1

    const settle = (canceled = false): void => {
      if (hintFlight !== operation) return
      hintFlight = null
      if (disposed || operation.generation !== generation || canceled) {
        operation.reject(cancellation('hint'))
      } else {
        operation.resolve()
      }
    }

    try {
      void Promise.resolve(ready.writer.highlightStroke(acceptedStrokeCount, {
        onComplete: ({ canceled }) => settle(canceled),
      })).then(() => settle()).catch((cause: unknown) => {
        if (hintFlight !== operation) return
        hintFlight = null
        operation.reject(cause)
      })
    } catch (cause) {
      hintFlight = null
      operation.reject(cause)
    }

    return operation.promise
  }

  function updateDimensions(nextDimensions: WriterDimensions): void {
    if (disposed) return
    dimensions = nextDimensions
    writer?.updateDimensions(nextDimensions)
  }

  async function dispose(): Promise<void> {
    if (disposed) return
    disposed = true
    generation += 1
    const loadCompletion = activeLoad?.completion
    cancelLoadPromise('dispose')
    writer?.cancelQuiz()
    cancelLocalOperations('dispose')
    dataCache.clear()
    current = null
    writer = null
    target.replaceChildren()
    await loadCompletion
  }

  return {
    load,
    startQuiz,
    cancelActiveStroke,
    restartQuiz,
    animate,
    showHint,
    updateDimensions,
    dispose,
  }
}
