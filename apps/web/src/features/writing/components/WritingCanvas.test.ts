import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  WritingDataUnavailable,
  WritingOperationCancelled,
  type WriterAdapterCallbacks,
  type WritingQuizResult,
} from '../writer.adapter'
import WritingCanvas from './WritingCanvas.vue'

const writing = vi.hoisted(() => {
  const adapter = {
    load: vi.fn(),
    startQuiz: vi.fn(),
    cancelActiveStroke: vi.fn(),
    restartQuiz: vi.fn(),
    animate: vi.fn(),
    showHint: vi.fn(),
    updateDimensions: vi.fn(),
    dispose: vi.fn(),
  }

  const callbacks: WriterAdapterCallbacks[] = []
  return {
    adapter,
    callbacks,
    createWriterAdapter: vi.fn((_target: HTMLElement, suppliedCallbacks: WriterAdapterCallbacks) => {
      callbacks.push(suppliedCallbacks)
      return adapter
    }),
  }
})

vi.mock('../writer.adapter', async (importOriginal) => ({
  ...await importOriginal<typeof import('../writer.adapter')>(),
  createWriterAdapter: writing.createWriterAdapter,
}))

const character = '\u4F60'
const otherCharacter = '\u597D'
const completeResult: WritingQuizResult = {
  character,
  strokeCount: 2,
  mistakes: 1,
  hints: 1,
  completed: true,
}
let resizeCallback!: ResizeObserverCallback
const observe = vi.fn()
const disconnect = vi.fn()

function pending<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

describe('WritingCanvas', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    writing.callbacks.length = 0
    writing.adapter.load.mockImplementation(async (requestedCharacter: string) => ({
      character: requestedCharacter,
      strokeCount: 2,
    }))
    writing.adapter.animate.mockResolvedValue(undefined)
    writing.adapter.startQuiz.mockImplementation(() => new Promise(() => {}))
    writing.adapter.cancelActiveStroke.mockImplementation(() => new Promise(() => {}))
    writing.adapter.restartQuiz.mockImplementation(() => new Promise(() => {}))
    writing.adapter.showHint.mockResolvedValue(undefined)
    writing.adapter.dispose.mockResolvedValue(undefined)

    vi.stubGlobal('ResizeObserver', class {
      observe = observe
      disconnect = disconnect
      constructor(callback: ResizeObserverCallback) {
        resizeCallback = callback
      }
    })
  })

  it('labels a responsive Tianzige, uses one adapter, and starts guided practice after animation', async () => {
    const wrapper = mount(WritingCanvas, { props: { character } })
    await flushPromises()

    const target = wrapper.get('[data-testid="writing-canvas"]')
    expect(target.attributes('aria-label')).toBe(`\u00D4 \u0111i\u1EC1n t\u1EF1 luy\u1EC7n vi\u1EBFt ch\u1EEF ${character}`)
    expect(target.find('[aria-hidden="true"]').exists()).toBe(true)
    expect(writing.createWriterAdapter).toHaveBeenCalledTimes(1)
    expect(writing.createWriterAdapter.mock.calls[0]?.[0]).toBe(target.element)
    expect(writing.adapter.updateDimensions).toHaveBeenCalledWith({ width: 280, height: 280 })
    expect(writing.adapter.load).toHaveBeenCalledWith(character)
    expect(writing.adapter.animate).toHaveBeenCalledTimes(1)
    expect(writing.adapter.startQuiz).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })

  it('starts without whole-character animation when reduced motion is requested', async () => {
    const wrapper = mount(WritingCanvas, { props: { character, reducedMotion: true } })
    await flushPromises()

    expect(writing.adapter.animate).not.toHaveBeenCalled()
    expect(writing.adapter.startQuiz).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('keeps one adapter while loading each changed character', async () => {
    const wrapper = mount(WritingCanvas, { props: { character, reducedMotion: true } })
    await flushPromises()
    await wrapper.setProps({ character: otherCharacter })
    await flushPromises()

    expect(writing.createWriterAdapter).toHaveBeenCalledTimes(1)
    expect(writing.adapter.load.mock.calls.map(([requested]) => requested)).toEqual([
      character,
      otherCharacter,
    ])
    wrapper.unmount()
  })

  it('updates a square from ResizeObserver width and tears the observer down', async () => {
    const wrapper = mount(WritingCanvas, { props: { character, reducedMotion: true } })
    await flushPromises()
    const target = wrapper.get('[data-testid="writing-canvas"]').element
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({
      width: 364,
      height: 180,
      x: 0,
      y: 0,
      top: 0,
      right: 364,
      bottom: 180,
      left: 0,
      toJSON: () => ({}),
    })

    resizeCallback([], {} as ResizeObserver)
    expect(writing.adapter.updateDimensions).toHaveBeenLastCalledWith({ width: 364, height: 364 })
    expect(observe).toHaveBeenCalledWith(target)
    const updatesBeforeUnmount = writing.adapter.updateDimensions.mock.calls.length

    wrapper.unmount()
    expect(disconnect).toHaveBeenCalledTimes(1)
    expect(writing.adapter.dispose).toHaveBeenCalledTimes(1)
    resizeCallback([], {} as ResizeObserver)
    expect(writing.adapter.updateDimensions).toHaveBeenCalledTimes(updatesBeforeUnmount)
  })

  it('emits gesture-active changes for the real mouse start and document end events', async () => {
    const wrapper = mount(WritingCanvas, { props: { character, reducedMotion: true } })
    await flushPromises()

    await wrapper.get('[data-testid="writing-canvas"]').trigger('mousedown')
    document.dispatchEvent(new MouseEvent('mouseup'))
    document.dispatchEvent(new MouseEvent('mouseup'))

    expect(wrapper.emitted('gesture-state')).toEqual([[true], [false]])
    wrapper.unmount()
  })

  it('announces each accepted stroke from the real adapter callback', async () => {
    const wrapper = mount(WritingCanvas, { props: { character, reducedMotion: true } })
    await flushPromises()

    writing.callbacks[0]?.onStrokeAccepted?.(1)
    await flushPromises()

    expect(wrapper.get('[role="status"]').text()).toBe('Đã viết đúng nét 1.')
    wrapper.unmount()
  })

  it('emits only the latest character completion when an old quiz resolves late', async () => {
    const oldQuiz = pending<WritingQuizResult>()
    const latestQuiz = pending<WritingQuizResult>()
    writing.adapter.startQuiz
      .mockImplementationOnce(() => oldQuiz.promise)
      .mockImplementationOnce(() => latestQuiz.promise)
    const wrapper = mount(WritingCanvas, { props: { character, reducedMotion: true } })
    await flushPromises()
    await wrapper.setProps({ character: otherCharacter })
    await flushPromises()

    oldQuiz.resolve(completeResult)
    await flushPromises()
    expect(wrapper.emitted('complete')).toBeUndefined()

    const latestResult = { ...completeResult, character: otherCharacter }
    latestQuiz.resolve(latestResult)
    await flushPromises()
    expect(wrapper.emitted('complete')).toEqual([[latestResult]])
    wrapper.unmount()
  })

  it('announces and emits a typed current-character data failure', async () => {
    const unavailable = new WritingDataUnavailable(character)
    writing.adapter.load.mockRejectedValueOnce(unavailable)
    const wrapper = mount(WritingCanvas, { props: { character, reducedMotion: true } })
    await flushPromises()

    const status = wrapper.get('[role="status"]')
    expect(status.attributes('aria-live')).toBe('polite')
    expect(status.text()).toContain(character)
    expect(wrapper.emitted('unavailable')).toEqual([[unavailable]])
    expect(wrapper.emitted('complete')).toBeUndefined()
    wrapper.unmount()
  })

  it('ignores cancellation errors without announcing unavailable data', async () => {
    writing.adapter.load.mockRejectedValueOnce(new WritingOperationCancelled('load'))
    const wrapper = mount(WritingCanvas, { props: { character, reducedMotion: true } })
    await flushPromises()

    expect(wrapper.get('[role="status"]').text()).toBe('')
    expect(wrapper.emitted('unavailable')).toBeUndefined()
    expect(wrapper.emitted('complete')).toBeUndefined()
    wrapper.unmount()
  })

  it.each([
    ['setCharacter', () => writing.adapter.load.mockRejectedValueOnce(new Error('writer load exploded'))],
    ['animation', () => writing.adapter.animate.mockRejectedValueOnce(new Error('animation exploded'))],
    ['quiz', () => writing.adapter.startQuiz.mockRejectedValueOnce(new Error('quiz exploded'))],
  ])('announces a safe current-character message and handles a generic %s failure', async (_stage, arrangeFailure) => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    arrangeFailure()

    const wrapper = mount(WritingCanvas, { props: { character } })
    try {
      await flushPromises()
      await new Promise((resolve) => setTimeout(resolve, 0))

      const status = wrapper.get('[role="status"]')
      expect(status.attributes('aria-live')).toBe('polite')
      expect(status.text()).toBe(`Không thể tiếp tục luyện viết chữ ${character}. Vui lòng thử lại.`)
      expect(status.text()).not.toContain('dữ liệu nét')
      expect(wrapper.emitted('unavailable')).toBeUndefined()
      expect(wrapper.emitted('complete')).toBeUndefined()
      expect(unhandled).toEqual([])
    } finally {
      wrapper.unmount()
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('suppresses an old-character load completion that arrives after replacement', async () => {
    const oldLoad = pending<{ character: string; strokeCount: number }>()
    writing.adapter.load
      .mockImplementationOnce(() => oldLoad.promise)
      .mockResolvedValueOnce({ character: otherCharacter, strokeCount: 1 })
    const wrapper = mount(WritingCanvas, { props: { character, reducedMotion: true } })
    await flushPromises()
    await wrapper.setProps({ character: otherCharacter })
    await flushPromises()

    oldLoad.resolve({ character, strokeCount: 2 })
    await flushPromises()
    expect(writing.adapter.animate).not.toHaveBeenCalled()
    expect(wrapper.emitted('unavailable')).toBeUndefined()
    expect(writing.adapter.startQuiz).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})
