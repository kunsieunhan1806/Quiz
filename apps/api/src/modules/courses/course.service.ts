import type { CourseCatalogResponse, CourseDetailResponse, CourseLessonResponse } from '@hanzi/shared'
import type { PrivateCourse, PrivateLesson } from '@hanzi/course-content'
import { AppError } from '../../errors.js'
import type { Clock } from '../study/clock.js'
import { presentCourseCatalog, presentCourseDetail, presentCourseLesson } from './course.presenter.js'
import { CourseRepository } from './course.repository.js'

export type CourseCatalogItem = {
  id: string
  version: number
  title: string
  lessonCount: number
}

export type CourseContentProvider = {
  listCourses(): CourseCatalogItem[]
  getCourse(courseId: string): PrivateCourse | null
  getLesson(courseId: string, lessonId: string): PrivateLesson | null
}

export class InMemoryCourseContentProvider implements CourseContentProvider {
  constructor(private readonly courses: readonly PrivateCourse[]) {}

  listCourses(): CourseCatalogItem[] {
    return this.courses.map((course) => ({
      id: course.id,
      version: course.version,
      title: course.title,
      lessonCount: course.lessons.length,
    }))
  }

  getCourse(courseId: string): PrivateCourse | null {
    return this.courses.find((course) => course.id === courseId) ?? null
  }

  getLesson(courseId: string, lessonId: string): PrivateLesson | null {
    return this.getCourse(courseId)?.lessons.find((lesson) => lesson.id === lessonId) ?? null
  }
}

export class CourseService {
  constructor(
    private readonly content: CourseContentProvider,
    private readonly repository: CourseRepository,
    private readonly clock: Clock,
  ) {}

  async listCourses(userId: string): Promise<CourseCatalogResponse> {
    await this.requireUser(userId)
    return presentCourseCatalog(this.content.listCourses())
  }

  async getCourse(userId: string, courseId: string): Promise<CourseDetailResponse> {
    await this.requireUser(userId)
    const course = this.content.getCourse(courseId)
    if (!course) courseNotFound()
    return presentCourseDetail(course)
  }

  async getLesson(userId: string, courseId: string, lessonId: string): Promise<CourseLessonResponse> {
    await this.requireUser(userId)
    const course = this.content.getCourse(courseId)
    if (!course) courseNotFound()
    const lesson = this.content.getLesson(courseId, lessonId)
    if (!lesson) courseLessonNotFound()
    return presentCourseLesson(course, lesson)
  }

  private async requireUser(userId: string): Promise<void> {
    if (!await this.repository.findUser(userId)) {
      throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required')
    }
  }
}

function courseNotFound(): never {
  throw new AppError(404, 'COURSE_NOT_FOUND', 'Course not found')
}

function courseLessonNotFound(): never {
  throw new AppError(404, 'COURSE_LESSON_NOT_FOUND', 'Course lesson not found')
}
