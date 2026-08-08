import { cjkIdeographFormat, isCjkIdeograph } from '@hanzi/shared'
import Fastify, { type FastifyInstance } from 'fastify'
import { resolve } from 'node:path'
import { registerAuthentication } from './auth.js'
import { registerErrorHandler } from './errors.js'
import type { CourseRepository } from './modules/courses/course.repository.js'
import { InMemoryCourseContentProvider, type CourseContentProvider } from './modules/courses/course.service.js'
import type { ExamRepository } from './modules/exams/exam.repository.js'
import { SystemClock, type Clock } from './modules/study/clock.js'
import { registerSecurity } from './plugins/security.js'
import { registerTestClock } from './plugins/test-clock.js'

type DatabaseHealthCheck = {
  $queryRaw(query: TemplateStringsArray): Promise<unknown>
}

type AppLoggerOptions = {
  stream?: { write(message: string): void }
}

export async function buildApp(
  options: {
    logger?: boolean | AppLoggerOptions
    database?: DatabaseHealthCheck
    jwtAccessSecret?: string
    studyTestClockSecret?: string
    authRegisterRateLimitMax?: number
    authRefreshRateLimitMax?: number
    nodeEnv?: string
    clock?: Clock
    examRepository?: ExamRepository
    courseRepository?: CourseRepository
    courseContentProvider?: CourseContentProvider
  } = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: 1,
    ajv: {
      customOptions: {
        formats: { [cjkIdeographFormat]: isCjkIdeograph },
        removeAdditional: false,
      },
    },
    logger: options.logger === false ? false : {
      ...(typeof options.logger === 'object' ? options.logger : {}),
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.headers.x-hanzi-test-clock-secret',
          'req.body.password',
          'req.body.token',
          'req.body.questionToken',
          '*.authorization',
          '*.cookie',
          '*.x-hanzi-test-clock-secret',
          'studyTestClockSecret',
          '*.studyTestClockSecret',
          'STUDY_TEST_CLOCK_SECRET',
          '*.STUDY_TEST_CLOCK_SECRET',
          '*.password',
          '*.token',
          '*.questionToken',
        ],
        censor: '[REDACTED]',
      },
    },
    genReqId: () => crypto.randomUUID(),
  })
  registerErrorHandler(app)
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? 'development'
  const studyTestClockSecret = options.studyTestClockSecret ?? process.env.STUDY_TEST_CLOCK_SECRET
  const jwtAccessSecret = options.jwtAccessSecret ?? process.env.JWT_ACCESS_SECRET
  if (nodeEnv === 'test' && studyTestClockSecret && jwtAccessSecret === studyTestClockSecret) {
    throw new Error('STUDY_TEST_CLOCK_SECRET must differ from JWT_ACCESS_SECRET')
  }
  const clock = registerTestClock(app, {
    nodeEnv,
    secret: studyTestClockSecret,
    enabled: nodeEnv === 'test' && studyTestClockSecret !== undefined,
    fallback: options.clock ?? new SystemClock(),
  })
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id)
    if (request.url.startsWith('/api/v1/exams')) reply.header('cache-control', 'no-store')
    if (request.url.startsWith('/api/v1/courses') || request.url.startsWith('/api/v1/course-assessments/')) reply.header('cache-control', 'private, no-store')
    return payload
  })
  app.get('/api/health', async () => {
    const database = options.database ?? (await import('./db/prisma.js')).prisma
    await database.$queryRaw`SELECT 1`
    return { status: 'ok' as const, database: 'ok' as const }
  })
  if (jwtAccessSecret) {
    await registerSecurity(app, { jwtAccessSecret })
    registerAuthentication(app)
    const [{ registerAuthRoutes }, { registerUserRoutes }, { registerDeckRoutes }, { registerStudyRoutes }, { registerWritingRoutes }, { registerExamRoutes }, { registerCourseRoutes }, { CourseRepository }, { loadCourse }] = await Promise.all([
      import('./modules/auth/auth.routes.js'),
      import('./modules/users/user.routes.js'),
      import('./modules/decks/deck.routes.js'),
      import('./modules/study/study.routes.js'),
      import('./modules/writing/writing.routes.js'),
      import('./modules/exams/exam.routes.js'),
      import('./modules/courses/course.routes.js'),
      import('./modules/courses/course.repository.js'),
      import('@hanzi/course-content'),
    ])
    await registerAuthRoutes(app, {
      nodeEnv,
      registerRateLimitMax: options.authRegisterRateLimitMax ?? 5,
      refreshRateLimitMax: options.authRefreshRateLimitMax ?? 10,
    })
    await registerUserRoutes(app)
    await registerDeckRoutes(app)
    await registerStudyRoutes(app, {
      clock,
      jwtAccessSecret,
    })
    await registerWritingRoutes(app, {
      clock,
      jwtAccessSecret,
    })
    await registerExamRoutes(app, { clock, repository: options.examRepository })
    const courseContent = options.courseContentProvider ?? new InMemoryCourseContentProvider([
      await loadCourse(resolve(import.meta.dirname, '../../../content/courses'), 'hsk1'),
    ])
    await registerCourseRoutes(app, {
      clock,
      content: courseContent,
      repository: options.courseRepository ?? new CourseRepository((await import('./db/prisma.js')).prisma),
    })
  }
  return app
}
