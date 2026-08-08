import type { PrismaClient } from '../src/generated/prisma/client.js'
export { assertSafeTestDatabaseUrl } from '../src/db/test-database-safety.js'
import { assertSafeTestDatabaseUrl } from '../src/db/test-database-safety.js'

export async function resetDatabase(client: PrismaClient, environment: Pick<NodeJS.ProcessEnv, 'TEST_DATABASE_URL' | 'DATABASE_URL'> = process.env): Promise<void> {
  assertSafeTestDatabaseUrl(environment.TEST_DATABASE_URL, environment.DATABASE_URL)
  await client.$executeRawUnsafe(
    'TRUNCATE TABLE "CourseAssessmentMutation", "CourseAssessmentAnswer", "CourseAssessmentAttempt", "CourseProgressMutation", "LessonStepProgress", "LessonProgress", "CourseEnrollment", "ExamMutation", "ExamAnswer", "ExamAttempt", "QuizQuestionSnapshot", "QuizIssuance", "StudyAttempt", "ReviewState", "StudySession", "Card", "Deck", "RefreshSession", "User" RESTART IDENTITY CASCADE',
  )
}
