import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '../src/db/prisma.js'
import { assertSafeTestDatabaseUrl, resetDatabase } from './database.js'

const MIGRATIONS_ROOT = new URL('../../../prisma/migrations/', import.meta.url)
const COURSE_MIGRATION = '20260808010000_add_course_progress'
const CONTENT_VERSION_MIGRATION = '20260808020000_add_course_content_versions'
const PREVIOUS_MIGRATION = '20260806100000_add_practice_exams'
const STARTED_AT = new Date('2026-08-08T10:00:00.000Z')
const SUBMITTED_AT = new Date('2026-08-08T10:10:00.000Z')
const REQUEST_HASH = 'a'.repeat(64)

type CourseClient = {
  courseEnrollment: { create: (input: { data: Record<string, unknown> }) => Promise<Record<string, unknown>> }
  lessonProgress: { create: (input: { data: Record<string, unknown> }) => Promise<Record<string, unknown>> }
  lessonStepProgress: { create: (input: { data: Record<string, unknown> }) => Promise<Record<string, unknown>> }
  courseProgressMutation: { create: (input: { data: Record<string, unknown> }) => Promise<Record<string, unknown>> }
  courseAssessmentAttempt: { create: (input: { data: Record<string, unknown> }) => Promise<Record<string, unknown>> }
  courseAssessmentAnswer: { create: (input: { data: Record<string, unknown> }) => Promise<Record<string, unknown>> }
  courseAssessmentMutation: { create: (input: { data: Record<string, unknown> }) => Promise<Record<string, unknown>> }
}

const coursePrisma = prisma as unknown as CourseClient

describe('course progress and assessment persistence schema', () => {
  beforeEach(async () => {
    await ensureLatestSchema()
    await resetDatabase(prisma)
  })

  afterAll(async () => {
    await ensureLatestSchema()
    await prisma.$disconnect()
  })

  it('enforces one enrollment and one lesson progress per user', async () => {
    const user = await createUser('course-unique')
    const enrollment = enrollmentData(user.id)
    const progress = lessonProgressData(user.id)

    await coursePrisma.courseEnrollment.create({ data: enrollment })
    await coursePrisma.lessonProgress.create({ data: progress })

    await expect(coursePrisma.courseEnrollment.create({ data: enrollment }))
      .rejects.toMatchObject({ code: 'P2002' })
    await expect(coursePrisma.lessonProgress.create({ data: progress }))
      .rejects.toMatchObject({ code: 'P2002' })
  })

  it('persists progress, assessment defaults, and User inverse relations', async () => {
    const user = await createUser('course-graph')
    const graph = await seedCompleteCourseGraph(user.id)

    expect(graph.enrollment).toMatchObject({ status: 'IN_PROGRESS', completedAt: null })
    expect(graph.progress).toMatchObject({
      status: 'IN_PROGRESS', latestScore: null, bestScore: null, attemptCount: 0, studySeconds: 0, revision: 0, completedAt: null,
    })
    expect(graph.step).toMatchObject({ completed: true, score: 80, state: { attempts: 1 }, completedAt: SUBMITTED_AT })
    expect(graph.attempt).toMatchObject({ kind: 'LESSON', status: 'IN_PROGRESS', score: null, submittedAt: null, revision: 0 })
    expect(graph.answer).toMatchObject({ questionIndex: 0, selectedOptionId: null, revision: 0, isCorrect: null, answeredAt: null })
    expect(graph.enrollment.createdAt).toBeInstanceOf(Date)
    expect(graph.attempt.updatedAt).toBeInstanceOf(Date)

    await expect(prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      include: { courseEnrollments: true, lessonProgresses: true, courseProgressMutations: true, courseAssessmentAttempts: true, courseAssessmentMutations: true },
    })).resolves.toMatchObject({
      courseEnrollments: [{ id: graph.enrollment.id }],
      lessonProgresses: [{ id: graph.progress.id }],
      courseProgressMutations: [{ id: graph.progressMutation.id }],
      courseAssessmentAttempts: [{ id: graph.attempt.id }],
      courseAssessmentMutations: [{ id: graph.assessmentMutation.id }],
    })
  })

  it('enforces step, answer, and per-user idempotency uniqueness', async () => {
    const user = await createUser('course-child-unique')
    const graph = await seedCompleteCourseGraph(user.id)

    await expect(coursePrisma.lessonStepProgress.create({ data: { lessonProgressId: graph.progress.id, stepId: 'intro', startedAt: STARTED_AT } }))
      .rejects.toMatchObject({ code: 'P2002' })
    await expect(coursePrisma.courseAssessmentAnswer.create({ data: { attemptId: graph.attempt.id, questionIndex: 0 } }))
      .rejects.toMatchObject({ code: 'P2002' })
    await expect(coursePrisma.courseProgressMutation.create({ data: progressMutationData(user.id, graph.progress.id, 'intro', graph.progressMutation.idempotencyKey as string) }))
      .rejects.toMatchObject({ code: 'P2002' })
    await expect(coursePrisma.courseAssessmentMutation.create({ data: assessmentMutationData(user.id, graph.attempt.id, graph.assessmentMutation.idempotencyKey as string) }))
      .rejects.toMatchObject({ code: 'P2002' })
  })

  it('binds mutations to course rows owned by the same user', async () => {
    const owner = await createUser('course-owner')
    const otherUser = await createUser('course-other')
    const graph = await seedCompleteCourseGraph(owner.id)

    await expect(coursePrisma.courseProgressMutation.create({ data: progressMutationData(otherUser.id, graph.progress.id, 'other-step') }))
      .rejects.toMatchObject({ code: 'P2003' })
    await expect(coursePrisma.courseAssessmentMutation.create({ data: assessmentMutationData(otherUser.id, graph.attempt.id) }))
      .rejects.toMatchObject({ code: 'P2003' })
  })

  it('keeps private assessment snapshots immutable after their one allowed final result write', async () => {
    const user = await createUser('course-assessment-snapshot')
    const graph = await seedCompleteCourseGraph(user.id)

    await expect(prisma.courseAssessmentAttempt.update({
      where: { id: graph.attempt.id as string },
      data: { questionSnapshot: [{ id: randomUUID() }] },
    })).rejects.toMatchObject({ code: 'P2039' })

    const finalized = await prisma.courseAssessmentAttempt.update({
      where: { id: graph.attempt.id as string },
      data: {
        status: 'SUBMITTED',
        score: 80,
        submittedAt: SUBMITTED_AT,
        resultSnapshot: { score: 80, passed: true },
      },
    })
    expect(finalized.resultSnapshot).toEqual({ score: 80, passed: true })

    await expect(executeSql(
      'UPDATE "CourseAssessmentAttempt" SET "resultSnapshot" = $1::jsonb WHERE id = $2::uuid',
      [JSON.stringify({ score: 100, passed: true }), graph.attempt.id as string],
    )).rejects.toMatchObject({ code: '23514', constraint: 'CourseAssessmentAttempt_resultSnapshot_immutable' })
  })

  it('cascades course progress and assessment rows on user deletion', async () => {
    const user = await createUser('course-cascade')
    await seedCompleteCourseGraph(user.id)
    await prisma.user.delete({ where: { id: user.id } })

    expect(await countCourseRows(user.id)).toEqual([0, 0, 0, 0, 0, 0, 0])
  })

  it('applies to an empty database and upgrades the current schema without losing users', async () => {
    await recreatePublicSchema()
    await applyAllMigrationsInLexicalOrder()
    expect(await courseTableNames()).toEqual([
      'CourseAssessmentAnswer', 'CourseAssessmentAttempt', 'CourseAssessmentMutation', 'CourseEnrollment', 'CourseProgressMutation', 'LessonProgress', 'LessonStepProgress',
    ])

    await migrateThrough(PREVIOUS_MIGRATION)
    const client = await migrationClient()
    let userId: string
    try {
      userId = (await client.query<{ id: string }>(`
        INSERT INTO "User" (id, email, "passwordHash", "displayName", timezone, "updatedAt")
        VALUES (gen_random_uuid(), 'course-migration@example.com', 'hash', 'Course migration learner', 'Asia/Bangkok', CURRENT_TIMESTAMP)
        RETURNING id::text AS id
      `)).rows[0].id
    } finally {
      await client.end()
    }
    await applyMigration(COURSE_MIGRATION)
    const oldSchemaClient = await migrationClient()
    try {
      await oldSchemaClient.query(`
        INSERT INTO "CourseEnrollment" (id, "userId", "courseId", "courseVersion", "startedAt", "updatedAt")
        VALUES (gen_random_uuid(), $1::uuid, 'hsk1', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      `, [userId])
      await oldSchemaClient.query(`
        INSERT INTO "LessonProgress" (id, "userId", "courseId", "courseVersion", "lessonId", "currentStepId", "startedAt", "updatedAt")
        VALUES (gen_random_uuid(), $1::uuid, 'hsk1', 1, 'hsk1-lesson-01', 'intro', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      `, [userId])
      await oldSchemaClient.query(`
        INSERT INTO "CourseAssessmentAttempt" (id, "userId", "courseId", "courseVersion", "lessonId", kind, "questionSnapshot", "startedAt", "updatedAt")
        VALUES (gen_random_uuid(), $1::uuid, 'hsk1', 1, 'hsk1-lesson-01', 'LESSON', '[]'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      `, [userId])
    } finally {
      await oldSchemaClient.end()
    }
    await applyMigration(CONTENT_VERSION_MIGRATION)
    expect(await userExists(userId!)).toBe(true)
    const upgraded = await migrationClient()
    try {
      expect((await upgraded.query<{ lessonVersion: number }>('SELECT "lessonVersion" FROM "LessonProgress" WHERE "userId" = $1::uuid', [userId])).rows)
        .toEqual([{ lessonVersion: 1 }])
      expect((await upgraded.query<{ lessonVersion: number }>('SELECT "lessonVersion" FROM "CourseAssessmentAttempt" WHERE "userId" = $1::uuid', [userId])).rows)
        .toEqual([{ lessonVersion: 1 }])
    } finally {
      await upgraded.end()
    }
  })
})

function enrollmentData(userId: string): Record<string, unknown> {
  return { userId, courseId: 'hsk1', courseVersion: 1, startedAt: STARTED_AT }
}

function lessonProgressData(userId: string): Record<string, unknown> {
  return { userId, courseId: 'hsk1', courseVersion: 1, lessonVersion: 1, lessonId: 'hsk1-lesson-01', currentStepId: 'intro', startedAt: STARTED_AT }
}

function progressMutationData(userId: string, lessonProgressId: string, stepId: string, idempotencyKey = randomUUID()): Record<string, unknown> {
  return { userId, lessonProgressId, stepId, idempotencyKey, requestHash: REQUEST_HASH, canonicalStatus: 200, canonicalOutcome: { revision: 1 } }
}

function assessmentMutationData(userId: string, attemptId: string, idempotencyKey = randomUUID()): Record<string, unknown> {
  return { userId, attemptId, kind: 'START', idempotencyKey, requestHash: REQUEST_HASH, canonicalStatus: 201, canonicalOutcome: { attemptId } }
}

async function createUser(label: string) {
  return prisma.user.create({ data: { email: `${label}-${randomUUID()}@example.com`, passwordHash: 'hash', displayName: 'Course learner' } })
}

async function seedCompleteCourseGraph(userId: string) {
  const enrollment = await coursePrisma.courseEnrollment.create({ data: enrollmentData(userId) })
  const progress = await coursePrisma.lessonProgress.create({ data: lessonProgressData(userId) })
  const step = await coursePrisma.lessonStepProgress.create({ data: { lessonProgressId: progress.id as string, stepId: 'intro', completed: true, score: 80, state: { attempts: 1 }, startedAt: STARTED_AT, completedAt: SUBMITTED_AT } })
  const progressMutation = await coursePrisma.courseProgressMutation.create({ data: progressMutationData(userId, progress.id as string, 'intro') })
  const attempt = await coursePrisma.courseAssessmentAttempt.create({ data: { userId, courseId: 'hsk1', courseVersion: 1, lessonVersion: 1, lessonId: 'hsk1-lesson-01', kind: 'LESSON', questionSnapshot: [{ id: randomUUID() }], startedAt: STARTED_AT } })
  const answer = await coursePrisma.courseAssessmentAnswer.create({ data: { attemptId: attempt.id as string, questionIndex: 0 } })
  const assessmentMutation = await coursePrisma.courseAssessmentMutation.create({ data: assessmentMutationData(userId, attempt.id as string) })
  return { enrollment, progress, step, progressMutation, attempt, answer, assessmentMutation }
}

async function countCourseRows(userId: string): Promise<number[]> {
  const client = await migrationClient()
  try {
    const result = await client.query<{ enrollment: string; progress: string; step: string; progressMutation: string; attempt: string; answer: string; assessmentMutation: string }>(`
      SELECT
        (SELECT COUNT(*) FROM "CourseEnrollment" WHERE "userId" = $1::uuid)::text AS enrollment,
        (SELECT COUNT(*) FROM "LessonProgress" WHERE "userId" = $1::uuid)::text AS progress,
        (SELECT COUNT(*) FROM "LessonStepProgress")::text AS step,
        (SELECT COUNT(*) FROM "CourseProgressMutation" WHERE "userId" = $1::uuid)::text AS "progressMutation",
        (SELECT COUNT(*) FROM "CourseAssessmentAttempt" WHERE "userId" = $1::uuid)::text AS attempt,
        (SELECT COUNT(*) FROM "CourseAssessmentAnswer")::text AS answer,
        (SELECT COUNT(*) FROM "CourseAssessmentMutation" WHERE "userId" = $1::uuid)::text AS "assessmentMutation"
    `, [userId])
    const row = result.rows[0]
    return [row.enrollment, row.progress, row.step, row.progressMutation, row.attempt, row.answer, row.assessmentMutation].map(Number)
  } finally {
    await client.end()
  }
}

async function ensureLatestSchema(): Promise<void> {
  await recreatePublicSchema()
  await applyAllMigrationsInLexicalOrder()
}

async function recreatePublicSchema(): Promise<void> {
  assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, process.env.DATABASE_URL)
  const client = await migrationClient()
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
  } finally {
    await client.end()
  }
}

async function applyAllMigrationsInLexicalOrder(): Promise<void> {
  for (const migration of await migrationDirectories()) await applyMigration(migration)
}

async function migrateThrough(lastMigration: string): Promise<void> {
  await recreatePublicSchema()
  const migrations = await migrationDirectories()
  const lastIndex = migrations.indexOf(lastMigration)
  if (lastIndex < 0) throw new Error(`Migration not found: ${lastMigration}`)
  for (const migration of migrations.slice(0, lastIndex + 1)) await applyMigration(migration)
}

async function applyMigration(name: string): Promise<void> {
  await applySql(await readFile(new URL(`${name}/migration.sql`, MIGRATIONS_ROOT), 'utf8'))
}

async function applySql(sql: string): Promise<void> {
  const client = await migrationClient()
  try {
    await client.query(sql)
  } finally {
    await client.end()
  }
}

async function migrationDirectories(): Promise<string[]> {
  const entries = await readdir(MIGRATIONS_ROOT, { withFileTypes: true })
  return entries.filter((entry) => entry.isDirectory() && /^\d+_/.test(entry.name)).map((entry) => entry.name).sort((left, right) => left.localeCompare(right))
}

async function courseTableNames(): Promise<string[]> {
  const client = await migrationClient()
  try {
    const result = await client.query<{ table_name: string }>(`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name LIKE 'Course%' OR table_name LIKE 'Lesson%'
      ORDER BY table_name
    `)
    return result.rows.map((row) => row.table_name).filter((name) => !['Course', 'Lesson'].includes(name))
  } finally {
    await client.end()
  }
}

async function userExists(userId: string): Promise<boolean> {
  const client = await migrationClient()
  try {
    return (await client.query('SELECT 1 FROM "User" WHERE id = $1::uuid', [userId])).rowCount === 1
  } finally {
    await client.end()
  }
}

async function executeSql(sql: string, values: unknown[] = []): Promise<void> {
  const client = await migrationClient()
  try {
    await client.query(sql, values)
  } finally {
    await client.end()
  }
}

async function migrationClient(): Promise<Client> {
  const connectionString = process.env.TEST_DATABASE_URL
  if (!connectionString) throw new Error('TEST_DATABASE_URL is required')
  const client = new Client({ connectionString })
  await client.connect()
  return client
}
