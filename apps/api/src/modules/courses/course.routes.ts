import {
  ContentId,
  CourseCatalogResponse,
  CourseDetailResponse,
  CourseLessonResponse,
  CourseProgressResponse,
  EnrollCourseInput,
  IdempotencyHeaders,
  SaveLessonStepInput,
} from '@hanzi/shared'
import { Type } from '@sinclair/typebox'
import type { FastifyInstance } from 'fastify'
import type { Clock } from '../study/clock.js'
import { CourseRepository } from './course.repository.js'
import { CourseService, type CourseContentProvider } from './course.service.js'

const courseParams = Type.Object({ courseId: ContentId }, { additionalProperties: false })
const lessonParams = Type.Object({ courseId: ContentId, lessonId: ContentId }, { additionalProperties: false })
const progressParams = Type.Object({ courseId: ContentId, lessonId: ContentId, stepId: ContentId }, { additionalProperties: false })

export async function registerCourseRoutes(
  app: FastifyInstance,
  options: { content: CourseContentProvider; repository: CourseRepository; clock: Clock },
): Promise<void> {
  const service = new CourseService(options.content, options.repository, options.clock)

  app.get('/api/v1/courses', {
    onRequest: [app.authenticate],
    schema: { response: { 200: CourseCatalogResponse } },
  }, async (request) => service.listCourses(request.user.id))

  app.get('/api/v1/courses/:courseId', {
    onRequest: [app.authenticate],
    schema: { params: courseParams, response: { 200: CourseDetailResponse } },
  }, async (request) => service.getCourse(request.user.id, (request.params as typeof courseParams.static).courseId))

  app.get('/api/v1/courses/:courseId/lessons/:lessonId', {
    onRequest: [app.authenticate],
    schema: { params: lessonParams, response: { 200: CourseLessonResponse } },
  }, async (request) => {
    const params = request.params as typeof lessonParams.static
    return service.getLesson(request.user.id, params.courseId, params.lessonId)
  })

  app.post('/api/v1/courses/:courseId/enrollment', {
    onRequest: [app.authenticate],
    schema: { params: courseParams, body: EnrollCourseInput, response: { 201: CourseProgressResponse } },
  }, async (request, reply) => reply.code(201).send(
    await service.enroll(request.user.id, (request.params as typeof courseParams.static).courseId),
  ))

  app.get('/api/v1/courses/:courseId/progress', {
    onRequest: [app.authenticate],
    schema: { params: courseParams, response: { 200: CourseProgressResponse } },
  }, async (request) => service.getProgress(
    request.user.id,
    (request.params as typeof courseParams.static).courseId,
  ))

  app.put('/api/v1/courses/:courseId/lessons/:lessonId/steps/:stepId/progress', {
    onRequest: [app.authenticate],
    schema: {
      params: progressParams,
      headers: IdempotencyHeaders,
      body: SaveLessonStepInput,
      response: { 200: CourseProgressResponse },
    },
  }, async (request) => {
    const params = request.params as typeof progressParams.static
    return service.saveStep(
      request.user.id,
      params.courseId,
      params.lessonId,
      params.stepId,
      (request.headers as typeof IdempotencyHeaders.static)['idempotency-key'],
      request.body as typeof SaveLessonStepInput.static,
    )
  })
}
