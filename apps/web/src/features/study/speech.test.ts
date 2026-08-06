import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleStudyShortcut } from './shortcuts'
import { createSpeechAdapter } from './speech'

type FakeVoice = Pick<SpeechSynthesisVoice, 'lang' | 'name'>

class FakeUtterance {
  text: string
  lang = ''
  rate = 1
  voice: SpeechSynthesisVoice | null = null
  constructor(text: string) { this.text = text }
}

function speechWindow(voices: FakeVoice[]) {
  const listeners = new Set<EventListener>()
  const synthesis = {
    cancel: vi.fn(),
    speak: vi.fn(),
    getVoices: vi.fn(() => voices as SpeechSynthesisVoice[]),
    addEventListener: vi.fn((type: string, listener: EventListener) => {
      if (type === 'voiceschanged') listeners.add(listener)
    }),
    removeEventListener: vi.fn((type: string, listener: EventListener) => {
      if (type === 'voiceschanged') listeners.delete(listener)
    }),
    dispatchVoicesChanged: () => listeners.forEach((listener) => listener(new Event('voiceschanged'))),
  }
  return {
    value: {
      speechSynthesis: synthesis,
      SpeechSynthesisUtterance: FakeUtterance,
    },
    synthesis,
    listenerCount: () => listeners.size,
  }
}

afterEach(() => vi.restoreAllMocks())

describe('speech adapter', () => {
  it('cancels prior speech and chooses an exact zh-CN voice before any other Chinese voice', () => {
    const zh = { lang: 'zh-TW', name: 'Taiwan' }
    const exact = { lang: 'zh-CN', name: 'Mainland' }
    const { value, synthesis } = speechWindow([{ lang: 'en-US', name: 'English' }, zh, exact])
    const adapter = createSpeechAdapter(value)

    expect(adapter.supported).toBe(true)
    expect(adapter.speak('你好')).toBe(true)

    expect(synthesis.cancel).toHaveBeenCalledBefore(synthesis.speak)
    const utterance = synthesis.speak.mock.calls[0]?.[0] as unknown as FakeUtterance
    expect(utterance).toMatchObject({ text: '你好', lang: 'zh-CN', rate: 0.85, voice: exact })
  })

  it('falls back to the first zh voice in browser order', () => {
    const firstZh = { lang: 'zh-HK', name: 'Hong Kong' }
    const { value, synthesis } = speechWindow([{ lang: 'en-US', name: 'English' }, firstZh, { lang: 'zh-TW', name: 'Taiwan' }])

    createSpeechAdapter(value).speak('学习')

    expect(synthesis.speak.mock.calls[0]?.[0]).toMatchObject({ voice: firstZh, lang: 'zh-CN', rate: 0.85 })
  })

  it('updates its voice selection safely after voiceschanged without replacing browser handlers', () => {
    const voices: FakeVoice[] = []
    const exact = { lang: 'zh-CN', name: 'Loaded later' }
    const { value, synthesis } = speechWindow(voices)
    const adapter = createSpeechAdapter(value)
    adapter.speak('先')
    voices.push(exact)

    synthesis.dispatchVoicesChanged()
    adapter.speak('后')

    expect(synthesis.addEventListener).toHaveBeenCalledWith('voiceschanged', expect.any(Function))
    expect(synthesis.speak.mock.calls[1]?.[0]).toMatchObject({ voice: exact })
  })

  it('is non-throwing when unsupported or when browser speech methods throw', () => {
    const unsupported = createSpeechAdapter({})
    expect(unsupported.supported).toBe(false)
    expect(() => unsupported.speak('文本')).not.toThrow()
    expect(unsupported.speak('文本')).toBe(false)
    expect(() => unsupported.cancel()).not.toThrow()

    const { value, synthesis } = speechWindow([])
    synthesis.getVoices.mockImplementation(() => { throw new Error('voice engine unavailable') })
    synthesis.cancel.mockImplementation(() => { throw new Error('cancel failed') })
    synthesis.speak.mockImplementation(() => { throw new Error('speak failed') })
    const flaky = createSpeechAdapter(value)
    expect(() => flaky.speak('文本')).not.toThrow()
    expect(flaky.speak('文本')).toBe(false)
    expect(() => flaky.cancel()).not.toThrow()
  })

  it('cancels current speech on explicit teardown without any external TTS request', () => {
    const { value, synthesis } = speechWindow([])
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const adapter = createSpeechAdapter(value)

    adapter.cancel()

    expect(synthesis.cancel).toHaveBeenCalledTimes(1)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('releases only its own voiceschanged listener on cancel and reattaches once when reused', () => {
    const voices: FakeVoice[] = []
    const exact = { lang: 'zh-CN', name: 'Loaded after reuse' }
    const { value, synthesis, listenerCount } = speechWindow(voices)
    const first = createSpeechAdapter(value)
    const second = createSpeechAdapter(value)
    expect(listenerCount()).toBe(2)

    first.cancel()
    first.cancel()
    expect(listenerCount()).toBe(1)

    first.speak('重新开始')
    expect(listenerCount()).toBe(2)
    first.speak('继续')
    expect(listenerCount()).toBe(2)

    voices.push(exact)
    synthesis.dispatchVoicesChanged()
    first.speak('后来')
    expect(synthesis.speak.mock.calls.at(-1)?.[0]).toMatchObject({ voice: exact })

    second.cancel()
    expect(listenerCount()).toBe(1)
    first.cancel()
    expect(listenerCount()).toBe(0)
  })

  it('does not detach voiceschanged while internally cancelling prior speech for speak', () => {
    const { value, listenerCount } = speechWindow([])
    const adapter = createSpeechAdapter(value)

    adapter.speak('一')
    adapter.speak('二')

    expect(listenerCount()).toBe(1)
  })
})

describe('safe study shortcuts', () => {
  function keyboard(key: string, target: Element = document.body, overrides: Partial<KeyboardEventInit> = {}) {
    const event = new KeyboardEvent('keydown', { key, cancelable: true, ...overrides })
    Object.defineProperty(event, 'target', { configurable: true, value: target })
    return event
  }

  it.each([
    [' ', { revealed: false, pending: false }, 'flip'],
    ['r', { revealed: false, pending: false }, 'speak'],
    ['R', { revealed: true, pending: false }, 'speak'],
    ['1', { revealed: true, pending: false }, 'rate-again'],
    ['2', { revealed: true, pending: false }, 'rate-hard'],
    ['3', { revealed: true, pending: false }, 'rate-good'],
    ['4', { revealed: true, pending: false }, 'rate-easy'],
  ] as const)('accepts %s as %s and prevents the browser default only after acceptance', (key, state, expected) => {
    const event = keyboard(key)

    expect(handleStudyShortcut(event, state)).toBe(expected)
    expect(event.defaultPrevented).toBe(true)
  })

  it.each([
    ['default prevented', keyboard(' ', document.body), { revealed: false, pending: false }],
    ['repeat', keyboard(' ', document.body, { repeat: true }), { revealed: false, pending: false }],
    ['composing', keyboard(' ', document.body, { isComposing: true }), { revealed: false, pending: false }],
    ['alt', keyboard(' ', document.body, { altKey: true }), { revealed: false, pending: false }],
    ['ctrl', keyboard(' ', document.body, { ctrlKey: true }), { revealed: false, pending: false }],
    ['meta', keyboard(' ', document.body, { metaKey: true }), { revealed: false, pending: false }],
    ['shift space', keyboard(' ', document.body, { shiftKey: true }), { revealed: false, pending: false }],
    ['shift speak', keyboard('R', document.body, { shiftKey: true }), { revealed: true, pending: false }],
    ['shift rating', keyboard('1', document.body, { shiftKey: true }), { revealed: true, pending: false }],
    ['rating before reveal', keyboard('1'), { revealed: false, pending: false }],
    ['rating while pending', keyboard('1'), { revealed: true, pending: true }],
    ['unknown key', keyboard('x'), { revealed: true, pending: false }],
  ] as const)('ignores %s without preventing default', (label, event, state) => {
    if (label === 'default prevented') event.preventDefault()
    expect(handleStudyShortcut(event, state)).toBeNull()
    expect(event.defaultPrevented).toBe(label === 'default prevented')
  })

  it.each(['input', 'textarea', 'select', 'button', 'a'] as const)('ignores events from %s descendants', (tag) => {
    const control = document.createElement(tag)
    const child = document.createElement('span')
    control.append(child)
    document.body.append(control)
    const event = keyboard(' ', child)

    expect(handleStudyShortcut(event, { revealed: true, pending: false })).toBeNull()
    expect(event.defaultPrevented).toBe(false)
    control.remove()
  })

  it('ignores a contenteditable descendant', () => {
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    const child = document.createElement('span')
    editor.append(child)
    document.body.append(editor)
    const event = keyboard('r', child)

    expect(handleStudyShortcut(event, { revealed: true, pending: false })).toBeNull()
    expect(event.defaultPrevented).toBe(false)
    editor.remove()
  })
})
