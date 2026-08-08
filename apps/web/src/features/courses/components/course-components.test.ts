import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, nextTick, ref } from 'vue'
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
  constructor(readonly url: string) { super(); FakeAudio.instances.push(this) }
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
    await wrapper.get('button').trigger('click')
    await wrapper.get('select').setValue(0.75)
    await wrapper.get('button').trigger('click')
    expect(first.playbackRate).toBe(0.75)
    first.currentTime = 1
    first.dispatchEvent(new Event('timeupdate'))
    expect(first.pause).toHaveBeenCalled()
    expect(first.currentTime).toBe(0)
    expect(wrapper.emitted('control')).toContainEqual(['reset'])
    first.dispatchEvent(new Event('error'))
    expect(wrapper.emitted('error')).toEqual([['Không thể tải âm thanh.']])
    await wrapper.setProps({ audio: [{ id: 'b', url: '/course-media/b.mp3' }] })
    expect(first.removed).toBe(3)
    wrapper.unmount()
  })

  it('renders and independently controls every public audio track without duplicate native objects', async () => {
    vi.stubGlobal('Audio', FakeAudio)
    const wrapper = mount(CourseAudioPlayer, { props: { audio: [
      { id: 'a', url: '/course-media/a.mp3' },
      { id: 'b', url: '/course-media/b.mp3' },
      { id: 'c', url: '/course-media/c.mp3' },
    ] } })

    expect(wrapper.findAll('[data-testid="audio-track"]')).toHaveLength(3)
    expect(wrapper.get('[aria-label="Phát bản ghi âm 2"]')).toBeTruthy()
    await wrapper.get('[aria-label="Phát bản ghi âm 2"]').trigger('click')
    expect(FakeAudio.instances.map(({ url }) => url)).toEqual(['/course-media/b.mp3'])
    await wrapper.get('[aria-label="Tạm dừng bản ghi âm 2"]').trigger('click')
    await wrapper.get('[aria-label="Phát bản ghi âm 2"]').trigger('click')
    expect(FakeAudio.instances).toHaveLength(1)
    await wrapper.get('[aria-label="Phát bản ghi âm 3"]').trigger('click')
    expect(FakeAudio.instances.map(({ url }) => url)).toEqual(['/course-media/b.mp3', '/course-media/c.mp3'])

    wrapper.unmount()
    expect(FakeAudio.instances.every(({ pause, removed }) => pause.mock.calls.length > 0 && removed === 3)).toBe(true)
  })

  it('renders playable audio supplied with a listening assessment question', async () => {
    vi.stubGlobal('Audio', FakeAudio)
    const wrapper = mount(LessonAssessmentStep, { props: {
      loading: false,
      error: null,
      result: null,
      attempt: {
        attemptId: '10000000-0000-4000-8000-000000000001', courseId: 'hsk1', courseVersion: 1,
        lessonId: 'hsk1-lesson-01', checkpointId: null, kind: 'LESSON', status: 'IN_PROGRESS', revision: 0,
        startedAt: '2026-08-08T00:00:00.000Z', submittedAt: null, serverNow: '2026-08-08T00:00:00.000Z',
        questions: [{
          id: '10000000-0000-4000-8000-000000000002', index: 0, kind: 'LISTENING', prompt: 'Nghe rồi chọn.',
          audio: [{ id: 'workbook-04', url: '/course-media/hsk1/workbook/01-04.mp3' }],
          options: [
            { id: '10000000-0000-4000-8000-000000000003', text: 'A' },
            { id: '10000000-0000-4000-8000-000000000004', text: 'B' },
          ],
          selectedOptionId: null, revision: 0,
        }],
      } as never,
    } })

    await wrapper.get('[aria-label="Phát âm thanh"]').trigger('click')
    expect(FakeAudio.instances.map(({ url }) => url)).toEqual(['/course-media/hsk1/workbook/01-04.mp3'])
  })

  it('keeps a rapid assessment choice unchecked until canonical success and disables every mutation control while pending', async () => {
    const attempt = {
      attemptId: '10000000-0000-4000-8000-000000000001', courseId: 'hsk1', courseVersion: 1,
      lessonId: 'hsk1-lesson-01', checkpointId: null, kind: 'LESSON', status: 'IN_PROGRESS', revision: 0,
      startedAt: '2026-08-08T00:00:00.000Z', submittedAt: null, serverNow: '2026-08-08T00:00:00.000Z',
      questions: [{
        id: '10000000-0000-4000-8000-000000000002', index: 0, kind: 'READING', prompt: 'Chọn.', audio: [],
        options: [
          { id: '10000000-0000-4000-8000-000000000003', text: 'A' },
          { id: '10000000-0000-4000-8000-000000000004', text: 'B' },
        ],
        selectedOptionId: null, revision: 0,
      }],
    } as never
    const wrapper = mount(LessonAssessmentStep, { props: { attempt, loading: false, error: null, result: null } })
    const choices = wrapper.findAll('input[type="radio"]')

    await choices[0]!.trigger('click')

    expect((choices[0]!.element as HTMLInputElement).checked).toBe(false)
    expect(wrapper.emitted('answer')).toEqual([[0, '10000000-0000-4000-8000-000000000003']])
    await wrapper.setProps({ loading: true })
    expect(wrapper.findAll('input[type="radio"]').every((choice) => choice.attributes('disabled') !== undefined)).toBe(true)
    expect(wrapper.get('button[type="button"]:last-of-type').attributes('disabled')).not.toBeUndefined()
  })

  it('ignores a deferred play resolution after disposal', async () => {
    let resolve!: () => void
    vi.stubGlobal('Audio', FakeAudio)
    FakeAudio.playImpl = () => new Promise<void>((done) => { resolve = done })
    const wrapper = mount(CourseAudioPlayer, { props: { audio: [{ id: 'a', url: '/course-media/a.mp3' }] } })
    await wrapper.get('button').trigger('click')
    await wrapper.setProps({ audio: [{ id: 'b', url: '/course-media/b.mp3' }] })
    resolve(); await Promise.resolve()
    expect((wrapper.emitted('control') ?? []).filter(([state]) => state === 'play')).toHaveLength(0)
  })

  it('reports a rejected native play without publishing play state', async () => {
    vi.stubGlobal('Audio', FakeAudio)
    FakeAudio.playImpl = () => Promise.reject(new Error('blocked'))
    const wrapper = mount(CourseAudioPlayer, { props: { audio: [{ id: 'a', url: '/course-media/a.mp3' }] } })

    await wrapper.get('button').trigger('click')
    await Promise.resolve()

    expect(wrapper.emitted('error')).toEqual([['Không thể phát âm thanh.']])
    expect((wrapper.emitted('control') ?? []).filter(([state]) => state === 'play')).toHaveLength(0)
  })

  it('disposes native audio when a parent route key remounts the same URL', async () => {
    vi.stubGlobal('Audio', FakeAudio)
    const Host = defineComponent({
      components: { CourseAudioPlayer },
      setup() { const routeKey = ref('route-a'); return { routeKey } },
      template: '<CourseAudioPlayer :key="routeKey" :audio="[{ id: \'same\', url: \'/course-media/same.mp3\' }]" />',
    })
    const wrapper = mount(Host)
    await wrapper.get('button').trigger('click')
    const routeAAudio = FakeAudio.instances[0]!

    ;(wrapper.vm as unknown as { routeKey: string }).routeKey = 'route-b'
    await nextTick()

    expect(routeAAudio.pause).toHaveBeenCalled()
    expect(routeAAudio.removed).toBe(3)
    expect(FakeAudio.instances).toHaveLength(1)
    await wrapper.get('button').trigger('click')
    expect(FakeAudio.instances).toHaveLength(2)
  })
})
