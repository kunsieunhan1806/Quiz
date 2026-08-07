import type {
  CourseCatalogResponse,
  CourseDetailResponse,
  CourseLessonResponse,
  CourseLessonStep,
} from '@hanzi/shared'
import type { PrivateCourse, PrivateLesson, PrivateStep } from '@hanzi/course-content'
import type { CourseCatalogItem } from './course.service.js'

export function presentCourseCatalog(courses: readonly CourseCatalogItem[]): CourseCatalogResponse {
  return { courses: courses.map(({ id, version, title, lessonCount }) => ({ id, version, title, lessonCount })) }
}

export function presentCourseDetail(course: PrivateCourse): CourseDetailResponse {
  return {
    courseId: course.id,
    version: course.version,
    title: course.title,
    lessons: course.lessons.map(({ id, order, titleZh, titleVi, description }) => ({ id, order, titleZh, titleVi, description })),
    stages: course.stages.map((stage) => ({
      id: stage.id,
      order: stage.order,
      titleVi: stage.titleVi,
      lessons: stage.lessons.map((lesson) => ({
        ...lesson,
        available: course.lessons.some((available) => available.id === lesson.id),
      })),
    })),
    checkpoints: course.checkpoints.map(({ id, order }) => ({ id, order })),
  }
}

export function presentCourseLesson(course: PrivateCourse, lesson: PrivateLesson): CourseLessonResponse {
  return {
    courseId: course.id,
    courseVersion: course.version,
    lesson: {
      id: lesson.id,
      order: lesson.order,
      titleZh: lesson.titleZh,
      titleVi: lesson.titleVi,
      description: lesson.description,
      deck: {
        id: lesson.deck.id,
        title: lesson.deck.title,
        description: lesson.deck.description,
        cards: lesson.deck.cards.map((card) => ({ ...card })),
      },
      steps: lesson.steps.map(presentStep),
      assessment: {
        questionCount: lesson.assessment.questions.length,
        kinds: [...new Set(lesson.assessment.questions.map((question) => question.kind))],
      },
    },
  }
}

function presentStep(step: PrivateStep): CourseLessonStep {
  const audioAssetIds = step.audioAssetIds ?? []
  switch (step.type) {
    case 'OVERVIEW': return { id: step.id, type: step.type, title: step.title, body: step.body, audioAssetIds }
    case 'VOCABULARY': return { id: step.id, type: step.type, title: step.title, cardIds: [...step.cardIds], audioAssetIds }
    case 'DIALOGUE': return { id: step.id, type: step.type, title: step.title, lines: step.lines.map((line) => ({ ...line })), audioAssetIds }
    case 'GRAMMAR': return { id: step.id, type: step.type, title: step.title, explanation: step.explanation, audioAssetIds }
    case 'PRONUNCIATION_WRITING': return { id: step.id, type: step.type, title: step.title, prompts: [...step.prompts], audioAssetIds }
    case 'ASSESSMENT': return { id: step.id, type: step.type, title: step.title, audioAssetIds }
  }
}
