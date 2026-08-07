import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import DialogueStep from './DialogueStep.vue'
import LessonAssessmentStep from './LessonAssessmentStep.vue'
import CourseAudioPlayer from './CourseAudioPlayer.vue'
import { afterEach, vi } from 'vitest'

class FakeAudio extends EventTarget {
  static instances: FakeAudio[] = []
  static playImpl: () => Promise<void> = () => Promise.resolve()
  currentTime = 0
  playbackRate = 1
  pause = vi.fn()
  play = vi.fn<() => Promise<void>>(() => FakeAudio.playImpl())
  removed = 0
  constructor(_url: string) { super(); FakeAudio.instances.push(this) }
  override removeEventListener(...args: Parameters<EventTarget['removeEventListener']>): void { this.removed += 1; super.removeEventListener(...args) }
}

const dialogue = {
  id: 'hsk1-lesson-01-step-dialogue',
  type: 'DIALOGUE' as const,
  title: 'Hội thoại',
  audio: [],
  lines: [{ speaker: 'A', hanzi: '你好！', pinyin: 'nǐ hǎo!', vietnamese: 'Xin chào!' }],
}

describe('lesson workspace components', () => {
  afterEach(() => { vi.unstubAllGlobals(); FakeAudio.instances = []; FakeAudio.playImpl = () => Promise.resolve() })
  it('toggles Hanzi, pinyin, and Vietnamese independently', async () => {
    const wrapper = mount(DialogueStep, { props: { step: dialogue } })

    await wrapper.get('[data-testid="toggle-pinyin"]').trigger('click')

    expect(wrapper.find('[lang="zh-Latn-pinyin"]').exists()).toBe(false)
    expect(wrapper.get('[lang="zh-Hans"]').isVisible()).toBe(true)
    expect(wrapper.get('[lang="vi"]').isVisible()).toBe(true)
    await wrapper.get('[data-testid="toggle-hanzi"]').trigger('click')
    await wrapper.get('[data-testid="toggle-vietnamese"]').trigger('click')
    expect(wrapper.find('[lang="zh-Hans"]').exists()).toBe(false)
    expect(wrapper.find('[lang="vi"]').exists()).toBe(false)
  })

  it.each([
    [69, 'NEEDS_REVIEW', 'Cần ôn lại'],
    [70, 'COMPLETED', 'Đã hoàn thành'],
    [79, 'COMPLETED', 'Đã hoàn thành'],
    [80, 'MASTERED', 'Đã nắm vững'],
  ] as const)('renders the server lesson status for score %i', (score, lessonStatus, copy) => {
    const wrapper = mount(LessonAssessmentStep, { props: { attempt: null, loading: false, error: null, result: { attemptId: '10000000-0000-4000-8000-000000000001', status: 'SUBMITTED', submittedAt: '2026-08-08T00:00:00.000Z', questions: [], serverNow: '2026-08-08T00:00:00.000Z', score, lessonStatus } } })
    expect(wrapper.get('[data-testid="assessment-result"]').text()).toContain(copy)
  })

  it('uses native audio without autoplay and disposes it on source changes', async () => {
    vi.stubGlobal('Audio', FakeAudio)
    const wrapper = mount(CourseAudioPlayer, { props: { audio: [{ id: 'a', url: '/course-media/a.mp3' }], transcript: '你好', segmentEnd: 1 } })
    expect(FakeAudio.instances).toHaveLength(0)
    expect(wrapper.findAll('select option').map((option) => option.text())).toEqual(['0.75×', '1×'])
    expect(wrapper.get('.transcript').isVisible()).toBe(true)
    await wrapper.get('button').trigger('click')
    const first = FakeAudio.instances[0]!
    expect(first.playbackRate).toBe(1)
    first.currentTime = 1
    first.dispatchEvent(new Event('timeupdate'))
    expect(first.pause).toHaveBeenCalled()
    await wrapper.setProps({ audio: [{ id: 'b', url: '/course-media/b.mp3' }] })
    expect(first.removed).toBe(3)
    wrapper.unmount()
  })

  it('ignores a deferred play resolution after disposal', async () => {
    let resolve!: () => void
    vi.stubGlobal('Audio', FakeAudio)
    FakeAudio.playImpl = () => new Promise<void>((done) => { resolve = done })
    const wrapper = mount(CourseAudioPlayer, { props: { audio: [{ id: 'a', url: '/course-media/a.mp3' }] } })
    await wrapper.get('button').trigger('click')
    await wrapper.setProps({ audio: [{ id: 'b', url: '/course-media/b.mp3' }] })
    resolve(); await Promise.resolve()
    expect(wrapper.emitted('control')?.filter(([state]) => state === 'play')).toHaveLength(0)
  })
})
