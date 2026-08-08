import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import ExamTimer, { type ExamTimeSample } from './ExamTimer.vue'

const base = Date.parse('2026-08-07T00:00:00.000Z')
const stressRuns = Array.from({ length: 10 }, (_value, index) => index)

function sample(overrides: Partial<ExamTimeSample> = {}): ExamTimeSample {
  return {
    generation: 'user-a:attempt-a:1',
    sequence: 1,
    requestStartedAt: base,
    responseReceivedAt: base + 200,
    serverNow: new Date(base + 1_100).toISOString(),
    ...overrides,
  }
}

function expires(milliseconds: number): string {
  return new Date(base + milliseconds).toISOString()
}

describe('ExamTimer', () => {
  const wrappers: VueWrapper[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(base + 200)
  })

  afterEach(() => {
    for (const wrapper of wrappers) wrapper.unmount()
    wrappers.length = 0
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function render(props: {
    expiresAt: string
    sample: ExamTimeSample
    tickMs?: number
    onLock?: () => void
    onExpired?: () => void
  }): VueWrapper {
    const wrapper = mount(ExamTimer, { props: { tickMs: 100, ...props } })
    wrappers.push(wrapper)
    return wrapper
  }

  it('estimates offset from the request midpoint and exposes an absolute countdown', () => {
    const wrapper = render({ expiresAt: expires(6_200), sample: sample() })

    expect(wrapper.get('time').attributes('datetime')).toBe('PT5S')
    expect(wrapper.text()).toBe('00:05')
  })

  it('accepts only monotonically newer samples for the current generation', async () => {
    const wrapper = render({ expiresAt: expires(6_200), sample: sample({ sequence: 2 }) })
    expect(wrapper.text()).toBe('00:05')

    await wrapper.setProps({ sample: sample({ sequence: 1, serverNow: new Date(base + 5_100).toISOString() }) })
    expect(wrapper.text()).toBe('00:05')
    await wrapper.setProps({ sample: sample({ sequence: 3, serverNow: new Date(base + 2_100).toISOString() }) })
    expect(wrapper.text()).toBe('00:04')
  })

  it('recomputes from absolute time on interval, visibilitychange, and pageshow', async () => {
    const wrapper = render({ expiresAt: expires(6_200), sample: sample() })
    vi.setSystemTime(base + 3_700)
    document.dispatchEvent(new Event('visibilitychange'))
    await nextTick()
    expect(wrapper.text()).toBe('00:02')

    vi.setSystemTime(base + 4_700)
    window.dispatchEvent(new PageTransitionEvent('pageshow'))
    await nextTick()
    expect(wrapper.text()).toBe('00:01')

    vi.setSystemTime(base + 5_100)
    await vi.advanceTimersByTimeAsync(100)
    expect(wrapper.text()).toBe('00:00')
  })

  it.each(stressRuns)('locks before one expiry signal despite repeated lifecycle events (run %i)', async () => {
    const order: string[] = []
    const wrapper = render({
      expiresAt: expires(1_300),
      sample: sample(),
      onLock: () => order.push('lock'),
      onExpired: () => order.push('expired'),
    })

    await vi.advanceTimersByTimeAsync(100)
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new PageTransitionEvent('pageshow'))
    await vi.advanceTimersByTimeAsync(500)

    expect(wrapper.text()).toBe('00:00')
    expect(order).toEqual(['lock', 'expired'])
  })

  it('resets sequence and one-shot expiry only when generation changes', async () => {
    const expired = vi.fn()
    const wrapper = render({ expiresAt: expires(1_300), sample: sample(), onExpired: expired })
    await vi.advanceTimersByTimeAsync(100)
    expect(expired).toHaveBeenCalledTimes(1)

    vi.setSystemTime(base + 200)
    await wrapper.setProps({
      expiresAt: expires(2_300),
      sample: sample({ generation: 'user-a:attempt-b:2', sequence: 1 }),
    })
    await vi.advanceTimersByTimeAsync(1_100)
    expect(expired).toHaveBeenCalledTimes(2)
  })

  it('does not reset one-shot expiry for an invalid sample from another generation', async () => {
    const expired = vi.fn()
    const wrapper = render({ expiresAt: expires(1_300), sample: sample(), onExpired: expired })
    await vi.advanceTimersByTimeAsync(100)
    expect(expired).toHaveBeenCalledTimes(1)

    await wrapper.setProps({
      sample: sample({ generation: 'user-a:attempt-b:2', sequence: 1, serverNow: 'invalid' }),
    })
    await vi.advanceTimersByTimeAsync(100)

    expect(expired).toHaveBeenCalledTimes(1)
  })

  it('cleans the interval and both lifecycle listeners on unmount', async () => {
    const expired = vi.fn()
    const removeDocument = vi.spyOn(document, 'removeEventListener')
    const removeWindow = vi.spyOn(window, 'removeEventListener')
    const wrapper = render({ expiresAt: expires(2_000), sample: sample(), onExpired: expired })

    wrapper.unmount()
    vi.setSystemTime(base + 5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new PageTransitionEvent('pageshow'))

    expect(expired).not.toHaveBeenCalled()
    expect(removeDocument).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(removeWindow).toHaveBeenCalledWith('pageshow', expect.any(Function))
  })
})
