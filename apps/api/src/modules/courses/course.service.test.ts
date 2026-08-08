import { describe, expect, it } from 'vitest'
import { CourseService, type CourseContentProvider } from './course.service.js'

const privateCourse = {
  id: 'hsk1',
  version: 1,
  title: 'HSK 1',
  completionLessonId: 'hsk1-lesson-01',
  audio: [
    { id: 'audio-1', runtimePath: 'course-media/hsk1/intro.mp3' },
    { id: 'audio-2', runtimePath: 'course-media/hsk1/dialogue-2.mp3' },
    { id: 'audio-3', runtimePath: 'course-media/hsk1/dialogue-3.mp3' },
  ],
  stages: [{ id: 'foundation', order: 1, titleVi: 'Nền tảng', lessons: [{ id: 'hsk1-lesson-01', order: 1, titleZh: '你好', titleVi: 'Xin chào' }, { id: 'hsk1-lesson-02', order: 2, titleZh: '谢谢', titleVi: 'Cảm ơn' }] }],
  lessons: [{
    id: 'hsk1-lesson-01', version: 1, order: 1, titleZh: '你好', titleVi: 'Xin chào', description: 'Greeting basics',
    deck: {
      id: '10000000-0000-4000-8101-000000000001', title: 'Lesson 1', description: 'Vocabulary',
      cards: [{
        id: '10000000-0000-4000-8201-000000000001', hanzi: '你', pinyin: 'nǐ', meaningVi: 'bạn',
        exampleZh: '你好', examplePinyin: 'nǐ hǎo', exampleVi: 'Xin chào',
      }],
    },
    steps: [{ id: 'intro', type: 'GRAMMAR', title: 'Pinyin', explanation: 'A private teaching explanation', audioAssetIds: ['audio-1', 'audio-2', 'audio-3'] }],
    assessment: {
      questions: [{
        id: 'question-1', kind: 'GRAMMAR', prompt: 'Question', options: [{ id: 'option-1', text: 'Answer' }, { id: 'option-2', text: 'Wrong' }],
        correctOptionId: 'option-1', explanation: 'Private feedback', sourceCardId: '10000000-0000-4000-8201-000000000001',
      }],
    },
  }],
  checkpoints: [],
}

function service() {
  const content: CourseContentProvider = {
    listCourses: () => [{ id: 'hsk1', version: 1, title: 'HSK 1', lessonCount: 1 }],
    getCourse: (courseId) => courseId === 'hsk1' ? privateCourse : null,
    getLesson: (courseId, lessonId) => courseId === 'hsk1' && lessonId === 'hsk1-lesson-01' ? privateCourse.lessons[0] : null,
  } as CourseContentProvider
  return new CourseService(content, { findUser: async () => ({ id: 'learner-id' }) } as never, {
    now: () => new Date('2026-08-08T00:00:00.000Z'),
  })
}

describe('CourseService', () => {
  it('projects versioned stage slots and derives availability from loaded lessons', async () => {
    const detail = await service().getCourse('learner-id', 'hsk1')

    expect(detail.stages).toEqual([{ id: 'foundation', order: 1, titleVi: 'Nền tảng', lessons: [
      { id: 'hsk1-lesson-01', order: 1, titleZh: '你好', titleVi: 'Xin chào', available: true },
      { id: 'hsk1-lesson-02', order: 2, titleZh: '谢谢', titleVi: 'Cảm ơn', available: false },
    ] }])
  })

  it('projects a private lesson without answer or source keys', async () => {
    const lesson = await service().getLesson('learner-id', 'hsk1', 'hsk1-lesson-01')

    expect(lesson).toMatchObject({
      courseId: 'hsk1', courseVersion: 1,
      lesson: {
        id: 'hsk1-lesson-01',
        assessment: { questionCount: 1, kinds: ['GRAMMAR'] },
        steps: [{ id: 'intro', type: 'GRAMMAR', explanation: 'A private teaching explanation', audio: [
          { id: 'audio-1', url: '/course-media/hsk1/intro.mp3' },
          { id: 'audio-2', url: '/course-media/hsk1/dialogue-2.mp3' },
          { id: 'audio-3', url: '/course-media/hsk1/dialogue-3.mp3' },
        ] }],
      },
    })
    expect(JSON.stringify(lesson)).not.toMatch(/correctOptionId|sourceCardId|Private feedback/)
  })

  it('fails instead of silently dropping a referenced step audio mapping', async () => {
    const incompleteCourse = structuredClone(privateCourse)
    incompleteCourse.lessons[0]!.steps[0]!.audioAssetIds.push('missing-audio')
    const content: CourseContentProvider = {
      listCourses: () => [],
      getCourse: () => incompleteCourse,
      getLesson: () => incompleteCourse.lessons[0]!,
    } as CourseContentProvider
    const incomplete = new CourseService(content, { findUser: async () => ({ id: 'learner-id' }) } as never, { now: () => new Date('2026-08-08T00:00:00.000Z') })

    await expect(incomplete.getLesson('learner-id', 'hsk1', 'hsk1-lesson-01')).rejects.toThrow(/step audio mapping missing-audio is not public/i)
  })

  it('uses course-specific safe not-found errors', async () => {
    await expect(service().getCourse('learner-id', 'missing')).rejects.toMatchObject({
      statusCode: 404, code: 'COURSE_NOT_FOUND', message: 'Course not found',
    })
    await expect(service().getLesson('learner-id', 'hsk1', 'missing')).rejects.toMatchObject({
      statusCode: 404, code: 'COURSE_LESSON_NOT_FOUND', message: 'Course lesson not found',
    })
  })
})
