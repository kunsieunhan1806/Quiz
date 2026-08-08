import type { HanziWriterOptions, QuizOptions, StrokeData } from 'hanzi-writer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  WritingDataUnavailable,
  WritingOperationCancelled,
  createWriterAdapter,
  type WriterAdapter,
} from './writer.adapter'

const hanzi = vi.hoisted(() => {
  const writer = {
    setCharacter: vi.fn(),
    quiz: vi.fn(),
    cancelQuiz: vi.fn(),
    animateCharacter: vi.fn(),
    highlightStroke: vi.fn(),
    updateDimensions: vi.fn(),
  }

  return {
    create: vi.fn((_target: HTMLElement, requestedCharacter: string, _options?: Partial<HanziWriterOptions>) => {
      void writer.setCharacter(requestedCharacter)
      return writer
    }),
    writer,
  }
})

vi.mock('hanzi-writer', () => ({
  default: { create: hanzi.create },
}))

const character = '\u4F60'
const otherCharacter = '\u597D'
const thirdCharacter = '\u4E2D'
const validData = {
  strokes: ['M 0 0 L 10 10', 'M10,10 L20,20'],
  medians: [
    [[0, 0], [10, 10]],
    [[10, 10], [20, 20]],
  ],
  radStrokes: [0],
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function strokeData(overrides: Partial<StrokeData> = {}): StrokeData {
  return {
    character,
    strokeNum: 0,
    mistakesOnStroke: 0,
    totalMistakes: 0,
    strokesRemaining: 1,
    drawnPath: { pathString: 'M 0 0 L 10 10', points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] },
    isBackwards: false,
    ...overrides,
  }
}

function lastQuizOptions(): Partial<QuizOptions> {
  const call = hanzi.writer.quiz.mock.calls.at(-1)
  if (!call) throw new Error('Expected quiz to be called')
  return call[0] as Partial<QuizOptions>
}

function pending<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, reject, resolve }
}

function invokeReadyOperations(adapter: WriterAdapter): Promise<unknown>[] {
  return [
    adapter.startQuiz(),
    adapter.cancelActiveStroke(),
    adapter.restartQuiz(),
    adapter.animate(),
    adapter.showHint(),
  ]
}

describe('writer adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    hanzi.writer.setCharacter.mockReset().mockResolvedValue(undefined)
    hanzi.create.mockReset().mockImplementation((_target, requestedCharacter) => {
      void hanzi.writer.setCharacter(requestedCharacter)
      return hanzi.writer
    })
    hanzi.writer.quiz.mockReset().mockResolvedValue(undefined)
    hanzi.writer.cancelQuiz.mockReset()
    hanzi.writer.animateCharacter.mockReset().mockResolvedValue(undefined)
    hanzi.writer.highlightStroke.mockReset().mockResolvedValue(undefined)
    hanzi.writer.updateDimensions.mockReset()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(validData)))
  })

  it('loads validated local data, creates one configured writer, and reuses it for later characters', async () => {
    const target = document.createElement('div')
    const adapter = createWriterAdapter(target, {})
    adapter.updateDimensions({ width: 312, height: 296 })

    await expect(adapter.load(character)).resolves.toEqual({ character, strokeCount: 2 })
    expect(fetch).toHaveBeenCalledWith('/hanzi-data/%E4%BD%A0.json')
    expect(hanzi.create).toHaveBeenCalledTimes(1)
    expect(hanzi.writer.setCharacter).toHaveBeenCalledTimes(2)
    expect(hanzi.writer.setCharacter).toHaveBeenNthCalledWith(1, character)
    expect(hanzi.writer.setCharacter).toHaveBeenNthCalledWith(2, character)

    const [createdTarget, createdCharacter, options] = hanzi.create.mock.calls[0]!
    if (!options) throw new Error('Expected writer options')
    expect(createdTarget).toBe(target)
    expect(createdCharacter).toBe(character)
    expect(options).toMatchObject({
      width: 312,
      height: 296,
      padding: 14,
      strokeColor: '#8c491a',
      radicalColor: '#7a8a5e',
      outlineColor: 'rgba(140,73,26,.16)',
      acceptBackwardsStrokes: false,
      showHintAfterMisses: false,
    })
    await expect(options.charDataLoader?.(character, vi.fn(), vi.fn())).resolves.toEqual(validData)

    vi.mocked(fetch).mockResolvedValueOnce(response({
      strokes: ['M 1 1 L 2 2'],
      medians: [[[1, 1], [2, 2]]],
    }))
    await expect(adapter.load(otherCharacter)).resolves.toEqual({ character: otherCharacter, strokeCount: 1 })
    expect(fetch).toHaveBeenLastCalledWith('/hanzi-data/%E5%A5%BD.json')
    expect(hanzi.create).toHaveBeenCalledTimes(1)
    expect(hanzi.writer.setCharacter).toHaveBeenCalledTimes(3)
    expect(hanzi.writer.setCharacter).toHaveBeenNthCalledWith(3, otherCharacter)
  })

  it('waits for documented setCharacter readiness on the initially created writer', async () => {
    const createSideEffect = pending<void>()
    const ready = pending<void>()
    hanzi.writer.setCharacter
      .mockImplementationOnce(() => createSideEffect.promise)
      .mockImplementationOnce(() => ready.promise)
    const adapter = createWriterAdapter(document.createElement('div'), {})
    let loadSettled = false
    const loading = adapter.load(character)
    void loading.then(() => { loadSettled = true })

    await vi.waitFor(() => expect(hanzi.create).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(hanzi.writer.setCharacter).toHaveBeenCalledTimes(2))
    expect(hanzi.writer.setCharacter).toHaveBeenNthCalledWith(1, character)
    expect(hanzi.writer.setCharacter).toHaveBeenNthCalledWith(2, character)
    expect(loadSettled).toBe(false)

    createSideEffect.resolve()
    await Promise.resolve()
    expect(loadSettled).toBe(false)

    ready.resolve()
    await expect(loading).resolves.toEqual({ character, strokeCount: 2 })
  })

  it('maps HTTP and landed-schema failures to a typed local-data error', async () => {
    const adapter = createWriterAdapter(document.createElement('div'), {})
    vi.mocked(fetch).mockResolvedValueOnce(response({ message: 'missing' }, 404))

    await expect(adapter.load(character)).rejects.toEqual(expect.objectContaining({
      name: 'WritingDataUnavailable',
      code: 'WRITING_DATA_UNAVAILABLE',
      character,
    }))

    vi.mocked(fetch).mockResolvedValueOnce(response({
      strokes: ['not SVG path data'],
      medians: [[[0, 0], [1, 1]]],
    }))
    const error = await adapter.load(character).catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(WritingDataUnavailable)
    expect(error).toMatchObject({ code: 'WRITING_DATA_UNAVAILABLE', character })
  })

  it.each([
    ['invalid JSON', { status: 200, json: vi.fn().mockRejectedValue(new SyntaxError('bad JSON')) }],
    ['missing strokes', response({ medians: [] })],
    ['stroke and median count mismatch', response({ strokes: ['M 0 0 L 1 1'], medians: [] })],
    ['out-of-box median coordinate', response({ strokes: ['M 0 0 L 1 1'], medians: [[[0, 0], [1025, 1]]] })],
    ['invalid radical index', response({ strokes: ['M 0 0 L 1 1'], medians: [[[0, 0], [1, 1]]], radStrokes: [1] })],
  ])('maps %s through the canonical Task-1 validator', async (_label, unavailableResponse) => {
    vi.mocked(fetch).mockResolvedValueOnce(unavailableResponse as Response)
    const adapter = createWriterAdapter(document.createElement('div'), {})

    await expect(adapter.load(character)).rejects.toMatchObject({
      code: 'WRITING_DATA_UNAVAILABLE',
      character,
    })
  })

  it('keeps a quiz pending until completion and reports library mistake metadata', async () => {
    const adapter = createWriterAdapter(document.createElement('div'), {})
    await adapter.load(character)

    let settled = false
    const result = adapter.startQuiz()
    void result.then(() => { settled = true })
    await Promise.resolve()

    const options = lastQuizOptions()
    expect(options).toMatchObject({
      acceptBackwardsStrokes: false,
      showHintAfterMisses: false,
      quizStartStrokeNum: 0,
    })
    expect(settled).toBe(false)

    options.onMistake?.(strokeData({ totalMistakes: 1, mistakesOnStroke: 1 }))
    options.onCorrectStroke?.(strokeData({ totalMistakes: 1 }))
    options.onComplete?.({ character, totalMistakes: 1 })

    await expect(result).resolves.toEqual({
      character,
      strokeCount: 2,
      mistakes: 1,
      hints: 0,
      completed: true,
    })
  })

  it('cancels and replaces active quizzes while preserving cumulative mistakes and hints', async () => {
    const adapter = createWriterAdapter(document.createElement('div'), {})
    await adapter.load(character)
    const original = adapter.startQuiz()
    const originalOptions = lastQuizOptions()
    originalOptions.onMistake?.(strokeData({ totalMistakes: 1, mistakesOnStroke: 1 }))
    originalOptions.onCorrectStroke?.(strokeData({ strokeNum: 0, totalMistakes: 1 }))

    await adapter.showHint()
    expect(hanzi.writer.highlightStroke).toHaveBeenCalledTimes(1)
    expect(hanzi.writer.highlightStroke).toHaveBeenCalledWith(1, expect.objectContaining({
      onComplete: expect.any(Function),
    }))

    const resumed = adapter.cancelActiveStroke()
    await expect(original).rejects.toBeInstanceOf(WritingOperationCancelled)
    expect(lastQuizOptions().quizStartStrokeNum).toBe(1)
    const cancelOrder = hanzi.writer.cancelQuiz.mock.invocationCallOrder.at(-1)!
    const resumeOrder = hanzi.writer.quiz.mock.invocationCallOrder.at(-1)!
    expect(cancelOrder).toBeLessThan(resumeOrder)

    const resumedOptions = lastQuizOptions()
    resumedOptions.onMistake?.(strokeData({ strokeNum: 1, totalMistakes: 1, mistakesOnStroke: 1 }))
    resumedOptions.onCorrectStroke?.(strokeData({ strokeNum: 1, totalMistakes: 1, strokesRemaining: 0 }))

    const restarted = adapter.restartQuiz()
    await expect(resumed).rejects.toMatchObject({ code: 'WRITING_OPERATION_CANCELLED' })
    expect(lastQuizOptions().quizStartStrokeNum).toBe(0)
    lastQuizOptions().onComplete?.({ character, totalMistakes: 0 })

    await expect(restarted).resolves.toEqual({
      character,
      strokeCount: 2,
      mistakes: 2,
      hints: 1,
      completed: true,
    })
  })

  it('makes animation and current-stroke hints single flight', async () => {
    const adapter = createWriterAdapter(document.createElement('div'), {})
    await adapter.load(character)

    const animation = pending<void>()
    let finishAnimation!: (result: { canceled: boolean }) => void
    hanzi.writer.animateCharacter.mockImplementationOnce((options) => {
      finishAnimation = options?.onComplete as (result: { canceled: boolean }) => void
      return animation.promise
    })
    const firstAnimation = adapter.animate()
    const secondAnimation = adapter.animate()
    expect(secondAnimation).toBe(firstAnimation)
    expect(hanzi.writer.animateCharacter).toHaveBeenCalledTimes(1)
    finishAnimation({ canceled: false })
    animation.resolve()
    await expect(firstAnimation).resolves.toBeUndefined()

    const quiz = adapter.startQuiz()
    lastQuizOptions().onCorrectStroke?.(strokeData({ strokeNum: 0 }))
    const hint = pending<void>()
    let finishHint!: (result: { canceled: boolean }) => void
    hanzi.writer.highlightStroke.mockImplementationOnce((_strokeNumber, options) => {
      finishHint = options?.onComplete as (result: { canceled: boolean }) => void
      return hint.promise
    })
    const firstHint = adapter.showHint()
    const secondHint = adapter.showHint()
    expect(secondHint).toBe(firstHint)
    expect(hanzi.writer.highlightStroke).toHaveBeenCalledTimes(1)
    expect(hanzi.writer.highlightStroke).toHaveBeenCalledWith(1, expect.any(Object))
    finishHint({ canceled: false })
    hint.resolve()
    await expect(firstHint).resolves.toBeUndefined()

    lastQuizOptions().onComplete?.({ character, totalMistakes: 0 })
    await expect(quiz).resolves.toMatchObject({ hints: 1 })
  })

  it('cancels an in-flight hint before restart and suppresses its stale completion callback', async () => {
    const adapter = createWriterAdapter(document.createElement('div'), {})
    await adapter.load(character)
    const quiz = adapter.startQuiz()
    const hint = pending<void>()
    let finishHint!: (result: { canceled: boolean }) => void
    hanzi.writer.highlightStroke.mockImplementationOnce((_strokeNumber, options) => {
      finishHint = options?.onComplete as (result: { canceled: boolean }) => void
      return hint.promise
    })

    let hintOutcome = 'pending'
    const hintPromise = adapter.showHint()
    void hintPromise.then(
      () => { hintOutcome = 'resolved' },
      (error: WritingOperationCancelled) => { hintOutcome = error.code },
    )
    const replacement = adapter.restartQuiz()
    await expect(quiz).rejects.toBeInstanceOf(WritingOperationCancelled)
    await Promise.resolve()
    const outcomeAfterRestart = hintOutcome

    finishHint({ canceled: false })
    hint.resolve()
    await Promise.resolve()
    const outcomeAfterStaleCallback = hintOutcome
    await adapter.dispose()
    await expect(replacement).rejects.toBeInstanceOf(WritingOperationCancelled)

    expect(outcomeAfterRestart).toBe('WRITING_OPERATION_CANCELLED')
    expect(outcomeAfterStaleCallback).toBe('WRITING_OPERATION_CANCELLED')
  })

  it('gates stale loads and animation callbacks when a newer character wins', async () => {
    const firstFetch = pending<Response>()
    vi.mocked(fetch)
      .mockImplementationOnce(() => firstFetch.promise)
      .mockResolvedValueOnce(response({
        strokes: ['M 1 1 L 2 2'],
        medians: [[[1, 1], [2, 2]]],
      }))
    const adapter = createWriterAdapter(document.createElement('div'), {})

    const staleLoad = adapter.load(character)
    const latestLoad = adapter.load(otherCharacter)
    await expect(latestLoad).resolves.toEqual({ character: otherCharacter, strokeCount: 1 })
    firstFetch.resolve(response(validData))
    await expect(staleLoad).rejects.toBeInstanceOf(WritingOperationCancelled)
    expect(hanzi.create).toHaveBeenCalledTimes(1)
    expect(hanzi.create.mock.calls[0]?.[1]).toBe(otherCharacter)

    const animation = pending<void>()
    let finishAnimation!: (result: { canceled: boolean }) => void
    hanzi.writer.animateCharacter.mockImplementationOnce((options) => {
      finishAnimation = options?.onComplete as (result: { canceled: boolean }) => void
      return animation.promise
    })
    const staleAnimation = adapter.animate()
    vi.mocked(fetch).mockResolvedValueOnce(response(validData))
    await adapter.load(character)
    await expect(staleAnimation).rejects.toBeInstanceOf(WritingOperationCancelled)
    finishAnimation({ canceled: false })
    animation.resolve()

    const latestQuiz = adapter.startQuiz()
    lastQuizOptions().onComplete?.({ character, totalMistakes: 0 })
    await expect(latestQuiz).resolves.toMatchObject({ character })
  })

  it('settles a stale setCharacter load even when Hanzi Writer leaves its superseded promise pending', async () => {
    const adapter = createWriterAdapter(document.createElement('div'), {})
    await adapter.load(character)
    const supersededSetCharacter = pending<void>()
    hanzi.writer.setCharacter
      .mockImplementationOnce(() => supersededSetCharacter.promise)
      .mockResolvedValueOnce(undefined)
    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ strokes: ['M 1 1 L 2 2'], medians: [[[1, 1], [2, 2]]] }))
      .mockResolvedValueOnce(response({ strokes: ['M 2 2 L 3 3'], medians: [[[2, 2], [3, 3]]] }))

    let staleOutcome: unknown = 'pending'
    const staleLoad = adapter.load(otherCharacter)
    void staleLoad.then(
      () => { staleOutcome = 'resolved' },
      (cause: unknown) => { staleOutcome = cause },
    )
    await vi.waitFor(() => expect(hanzi.writer.setCharacter).toHaveBeenCalledWith(otherCharacter))

    await expect(adapter.load(thirdCharacter)).resolves.toEqual({
      character: thirdCharacter,
      strokeCount: 1,
    })
    await Promise.resolve()
    const outcomeBeforeLibrarySettlement = staleOutcome

    supersededSetCharacter.resolve()
    await expect(staleLoad).rejects.toBeInstanceOf(WritingOperationCancelled)
    expect(outcomeBeforeLibrarySettlement).toBeInstanceOf(WritingOperationCancelled)
  })

  it('stays explicitly not ready throughout a pending and failed replacement load', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const adapter = createWriterAdapter(document.createElement('div'), {})
      await adapter.load(character)
      const originalQuiz = adapter.startQuiz()
      const replacementFetch = pending<Response>()
      vi.mocked(fetch).mockImplementationOnce(() => replacementFetch.promise)

      const replacement = adapter.load(otherCharacter)
      await expect(originalQuiz).rejects.toBeInstanceOf(WritingOperationCancelled)
      hanzi.writer.setCharacter.mockClear()
      hanzi.writer.quiz.mockClear()
      hanzi.writer.cancelQuiz.mockClear()
      hanzi.writer.animateCharacter.mockClear()
      hanzi.writer.highlightStroke.mockClear()

      const pendingOperations = invokeReadyOperations(adapter)
      for (const operation of pendingOperations) {
        await expect(operation).rejects.toMatchObject({ code: 'WRITING_OPERATION_CANCELLED' })
      }
      expect(hanzi.writer.setCharacter).not.toHaveBeenCalled()
      expect(hanzi.writer.quiz).not.toHaveBeenCalled()
      expect(hanzi.writer.cancelQuiz).not.toHaveBeenCalled()
      expect(hanzi.writer.animateCharacter).not.toHaveBeenCalled()
      expect(hanzi.writer.highlightStroke).not.toHaveBeenCalled()

      replacementFetch.resolve(response({ message: 'missing' }, 404))
      await expect(replacement).rejects.toBeInstanceOf(WritingDataUnavailable)

      const failedOperations = invokeReadyOperations(adapter)
      for (const operation of failedOperations) {
        await expect(operation).rejects.toMatchObject({ code: 'WRITING_OPERATION_CANCELLED' })
      }
      expect(hanzi.writer.setCharacter).not.toHaveBeenCalled()
      expect(hanzi.writer.quiz).not.toHaveBeenCalled()
      expect(hanzi.writer.cancelQuiz).not.toHaveBeenCalled()
      expect(hanzi.writer.animateCharacter).not.toHaveBeenCalled()
      expect(hanzi.writer.highlightStroke).not.toHaveBeenCalled()

      void adapter.startQuiz()
      void adapter.cancelActiveStroke()
      void adapter.restartQuiz()
      void adapter.animate()
      void adapter.showHint()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).toEqual([])
      await adapter.dispose()
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('settles a pending load during dispose and prevents post-dispose fetches', async () => {
    const pendingFetch = pending<Response>()
    vi.mocked(fetch).mockImplementationOnce(() => pendingFetch.promise)
    const adapter = createWriterAdapter(document.createElement('div'), {})
    let loadOutcome: unknown = 'pending'
    const loading = adapter.load(character)
    void loading.then(
      () => { loadOutcome = 'resolved' },
      (cause: unknown) => { loadOutcome = cause },
    )

    await adapter.dispose()
    await Promise.resolve()
    const outcomeAfterDispose = loadOutcome
    pendingFetch.resolve(response(validData))
    await expect(loading).rejects.toBeInstanceOf(WritingOperationCancelled)
    expect(outcomeAfterDispose).toBeInstanceOf(WritingOperationCancelled)

    vi.mocked(fetch).mockClear()
    await expect(adapter.load(otherCharacter)).rejects.toBeInstanceOf(WritingOperationCancelled)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('delegates dimensions and disposes by canceling operations, gating callbacks, and clearing the target', async () => {
    const target = document.createElement('div')
    const adapter = createWriterAdapter(target, {})
    await adapter.load(character)
    adapter.updateDimensions({ width: 440, height: 420 })
    expect(hanzi.writer.updateDimensions).toHaveBeenCalledWith({ width: 440, height: 420 })

    const quiz = adapter.startQuiz()
    const staleOptions = lastQuizOptions()
    target.append(document.createElement('span'))
    await adapter.dispose()
    await expect(quiz).rejects.toMatchObject({ code: 'WRITING_OPERATION_CANCELLED' })
    expect(target.childNodes).toHaveLength(0)
    expect(hanzi.writer.cancelQuiz).toHaveBeenCalled()

    staleOptions.onMistake?.(strokeData({ totalMistakes: 99 }))
    staleOptions.onComplete?.({ character, totalMistakes: 99 })
    await expect(adapter.startQuiz()).rejects.toBeInstanceOf(WritingOperationCancelled)
    expect('destroy' in hanzi.writer).toBe(false)
  })

  it('internally handles ignored quiz and replacement cancellations', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const adapter = createWriterAdapter(document.createElement('div'), {})
      await adapter.load(character)
      void adapter.startQuiz()
      void adapter.cancelActiveStroke()
      void adapter.restartQuiz()
      await adapter.dispose()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
