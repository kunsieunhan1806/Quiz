import {
  ContentId,
  CourseAssessmentAnswerResponse,
  CourseAssessmentAttemptResponse,
  CourseAssessmentResultResponse,
  CourseCatalogResponse,
  CourseDetailResponse,
  CourseLessonResponse,
  CourseProgressResponse,
  EnrollCourseInput,
  IdempotencyHeaders,
  SaveLessonStepInput,
  SaveCourseAssessmentAnswerInput,
  StartCourseAssessmentInput,
  Uuid,
} from '@hanzi/shared'
import { Type } from '@sinclair/typebox'
import type { FastifyInstance } from 'fastify'
import type { Clock } from '../study/clock.js'
import { CourseRepository } from './course.repository.js'
import { CourseService, type CourseContentProvider } from './course.service.js'

const courseParams = Type.Object({ courseId: ContentId }, { additionalProperties: false })
const lessonParams = Type.Object({ courseId: ContentId, lessonId: ContentId }, { additionalProperties: false })
const checkpointParams = Type.Object({ courseId: ContentId, checkpointId: ContentId }, { additionalProperties: false })
const progressParams = Type.Object({ courseId: ContentId, lessonId: ContentId, stepId: ContentId }, { additionalProperties: false })
const assessmentParams = Type.Object({ attemptId: Uuid }, { additionalProperties: false })
const assessmentAnswerParams = Type.Object({ attemptId: Uuid, questionIndex: Type.Integer({ minimum: 0, maximum: 49 }) }, { additionalProperties: false })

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

  app.post('/api/v1/courses/:courseId/lessons/:lessonId/assessments', {
    onRequest: [app.authenticate],
    schema: {
      params: lessonParams, headers: IdempotencyHeaders, body: StartCourseAssessmentInput,
      response: { 201: CourseAssessmentAttemptResponse },
    },
  }, async (request, reply) => {
    const params = request.params as typeof lessonParams.static
    return reply.code(201).send(await service.startAssessment(
      request.user.id, params.courseId, params.lessonId,
      (request.headers as typeof IdempotencyHeaders.static)['idempotency-key'],
    ))
  })

  app.post('/api/v1/courses/:courseId/checkpoints/:checkpointId/assessments', {
    onRequest: [app.authenticate],
    schema: {
      params: checkpointParams, headers: IdempotencyHeaders, body: StartCourseAssessmentInput,
      response: { 201: CourseAssessmentAttemptResponse },
    },
  }, async (request, reply) => {
    const params = request.params as typeof checkpointParams.static
    return reply.code(201).send(await service.startCheckpointAssessment(
      request.user.id, params.courseId, params.checkpointId,
      (request.headers as typeof IdempotencyHeaders.static)['idempotency-key'],
    ))
  })

  app.put('/api/v1/course-assessments/:attemptId/answers/:questionIndex', {
    onRequest: [app.authenticate],
    schema: {
      params: assessmentAnswerParams, headers: IdempotencyHeaders, body: SaveCourseAssessmentAnswerInput,
      response: { 200: CourseAssessmentAnswerResponse },
    },
  }, async (request) => {
    const params = request.params as typeof assessmentAnswerParams.static
    return service.saveAssessmentAnswer(
      request.user.id, params.attemptId, params.questionIndex,
      (request.headers as typeof IdempotencyHeaders.static)['idempotency-key'],
      request.body as typeof SaveCourseAssessmentAnswerInput.static,
    )
  })

  app.post('/api/v1/course-assessments/:attemptId/submit', {
    onRequest: [app.authenticate],
    schema: {
      params: assessmentParams, headers: IdempotencyHeaders, body: StartCourseAssessmentInput,
      response: { 200: CourseAssessmentResultResponse },
    },
  }, async (request) => service.submitAssessment(
    request.user.id, (request.params as typeof assessmentParams.static).attemptId,
    (request.headers as typeof IdempotencyHeaders.static)['idempotency-key'],
  ))

  app.get('/api/v1/course-assessments/:attemptId/result', {
    onRequest: [app.authenticate],
    schema: { params: assessmentParams, response: { 200: CourseAssessmentResultResponse } },
  }, async (request) => service.getAssessmentResult(
    request.user.id, (request.params as typeof assessmentParams.static).attemptId,
  ))
}
