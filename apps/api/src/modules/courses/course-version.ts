import type { PrivateCourse } from '@hanzi/course-content'
import { AppError } from '../../errors.js'
import type { Prisma } from '../../generated/prisma/client.js'
import type { CourseRepository } from './course.repository.js'

export async function bindCourseEnrollment(
  repository: CourseRepository,
  transaction: Prisma.TransactionClient,
  userId: string,
  course: PrivateCourse,
) {
  const lock = await repository.lockEnrollment(transaction, userId, course.id)
  if (!lock) return null
  const enrollment = await repository.findEnrollment(transaction, lock.id)
  if (!enrollment) return null
  if (enrollment.courseVersion > course.version) courseVersionUnavailable()

  const progress = await repository.lockCourseLessonProgress(transaction, userId, course.id)
  for (const lessonProgress of progress) {
    if (lessonProgress.courseVersion !== enrollment.courseVersion) courseContentVersionConflict()
    const lesson = course.lessons.find((item) => item.id === lessonProgress.lessonId)
    if (!lesson) courseContentVersionConflict()
    if (lessonProgress.lessonVersion !== lesson.version) courseLessonVersionConflict()
    const stepIds = new Set(lesson.steps.map((step) => step.id))
    if (!stepIds.has(lessonProgress.currentStepId)) courseContentVersionConflict()
    if (lessonProgress.steps.some((step) => !stepIds.has(step.stepId))) courseContentVersionConflict()
  }

  if (enrollment.currentLessonId !== null) {
    const currentLesson = course.lessons.find((lesson) => lesson.id === enrollment.currentLessonId)
    if (!currentLesson) courseContentVersionConflict()
    if (enrollment.currentStepId !== null && !currentLesson.steps.some((step) => step.id === enrollment.currentStepId)) {
      courseContentVersionConflict()
    }
  }

  if (enrollment.courseVersion === course.version) return enrollment
  await repository.updateLessonProgressVersions(transaction, progress.map(({ id }) => id), course.version)
  return repository.updateEnrollmentVersion(transaction, enrollment.id, course.version)
}

function courseVersionUnavailable(): never {
  throw new AppError(409, 'COURSE_VERSION_UNAVAILABLE', 'The enrolled course version is newer than the available content')
}

function courseLessonVersionConflict(): never {
  throw new AppError(409, 'COURSE_LESSON_VERSION_CONFLICT', 'A progressed lesson has changed content version')
}

function courseContentVersionConflict(): never {
  throw new AppError(409, 'COURSE_CONTENT_VERSION_CONFLICT', 'Course progress cannot be rebound to the available content')
}
