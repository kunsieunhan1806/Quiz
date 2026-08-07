-- Persist versioned course progress and private assessment snapshots while
-- retaining course content itself as versioned repository data.
BEGIN;

ALTER TYPE "StudyMode" ADD VALUE IF NOT EXISTS 'COURSE';

CREATE TYPE "CourseEnrollmentStatus" AS ENUM ('NOT_STARTED', 'IN_PROGRESS', 'COMPLETED');
CREATE TYPE "LessonProgressStatus" AS ENUM ('NOT_STARTED', 'IN_PROGRESS', 'NEEDS_REVIEW', 'COMPLETED', 'MASTERED');
CREATE TYPE "CourseAssessmentKind" AS ENUM ('LESSON', 'CHECKPOINT');
CREATE TYPE "CourseAssessmentStatus" AS ENUM ('IN_PROGRESS', 'SUBMITTED');
CREATE TYPE "CourseAssessmentMutationKind" AS ENUM ('START', 'ANSWER', 'SUBMIT');

CREATE TABLE "CourseEnrollment" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "courseId" TEXT NOT NULL,
    "courseVersion" INTEGER NOT NULL,
    "status" "CourseEnrollmentStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "currentLessonId" TEXT,
    "currentStepId" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourseEnrollment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CourseEnrollment_courseVersion_check" CHECK ("courseVersion" > 0),
    CONSTRAINT "CourseEnrollment_status_check" CHECK (
      ("status" = 'COMPLETED' AND "completedAt" IS NOT NULL)
      OR ("status" <> 'COMPLETED' AND "completedAt" IS NULL)
    )
);

CREATE TABLE "LessonProgress" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "courseId" TEXT NOT NULL,
    "courseVersion" INTEGER NOT NULL,
    "lessonId" TEXT NOT NULL,
    "status" "LessonProgressStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "currentStepId" TEXT NOT NULL,
    "latestScore" INTEGER,
    "bestScore" INTEGER,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "studySeconds" INTEGER NOT NULL DEFAULT 0,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LessonProgress_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "LessonProgress_courseVersion_check" CHECK ("courseVersion" > 0),
    CONSTRAINT "LessonProgress_latestScore_check" CHECK ("latestScore" IS NULL OR "latestScore" BETWEEN 0 AND 100),
    CONSTRAINT "LessonProgress_bestScore_check" CHECK ("bestScore" IS NULL OR "bestScore" BETWEEN 0 AND 100),
    CONSTRAINT "LessonProgress_scores_check" CHECK ("bestScore" IS NULL OR "latestScore" IS NULL OR "bestScore" >= "latestScore"),
    CONSTRAINT "LessonProgress_attemptCount_check" CHECK ("attemptCount" >= 0),
    CONSTRAINT "LessonProgress_studySeconds_check" CHECK ("studySeconds" >= 0),
    CONSTRAINT "LessonProgress_revision_check" CHECK ("revision" >= 0)
);

CREATE TABLE "LessonStepProgress" (
    "id" UUID NOT NULL,
    "lessonProgressId" UUID NOT NULL,
    "stepId" TEXT NOT NULL,
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "score" INTEGER,
    "state" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LessonStepProgress_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "LessonStepProgress_score_check" CHECK ("score" IS NULL OR "score" BETWEEN 0 AND 100),
    CONSTRAINT "LessonStepProgress_completed_check" CHECK (
      ("completed" AND "completedAt" IS NOT NULL) OR (NOT "completed" AND "completedAt" IS NULL)
    )
);

CREATE TABLE "CourseProgressMutation" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "lessonProgressId" UUID NOT NULL,
    "stepId" TEXT NOT NULL,
    "idempotencyKey" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "canonicalStatus" INTEGER NOT NULL,
    "canonicalOutcome" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourseProgressMutation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CourseProgressMutation_requestHash_check" CHECK (char_length("requestHash") = 64),
    CONSTRAINT "CourseProgressMutation_canonicalStatus_check" CHECK ("canonicalStatus" BETWEEN 200 AND 499)
);

CREATE TABLE "CourseAssessmentAttempt" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "courseId" TEXT NOT NULL,
    "courseVersion" INTEGER NOT NULL,
    "lessonId" TEXT,
    "checkpointId" TEXT,
    "kind" "CourseAssessmentKind" NOT NULL,
    "status" "CourseAssessmentStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "questionSnapshot" JSONB NOT NULL,
    "resultSnapshot" JSONB,
    "score" INTEGER,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourseAssessmentAttempt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CourseAssessmentAttempt_courseVersion_check" CHECK ("courseVersion" > 0),
    CONSTRAINT "CourseAssessmentAttempt_score_check" CHECK ("score" IS NULL OR "score" BETWEEN 0 AND 100),
    CONSTRAINT "CourseAssessmentAttempt_revision_check" CHECK ("revision" >= 0),
    CONSTRAINT "CourseAssessmentAttempt_subject_check" CHECK (
      ("kind" = 'LESSON' AND "lessonId" IS NOT NULL AND "checkpointId" IS NULL)
      OR ("kind" = 'CHECKPOINT' AND "lessonId" IS NULL AND "checkpointId" IS NOT NULL)
    ),
    CONSTRAINT "CourseAssessmentAttempt_status_check" CHECK (
      ("status" = 'IN_PROGRESS' AND "submittedAt" IS NULL AND "score" IS NULL AND "resultSnapshot" IS NULL)
      OR ("status" = 'SUBMITTED' AND "submittedAt" IS NOT NULL AND "score" IS NOT NULL AND "resultSnapshot" IS NOT NULL)
    )
);

CREATE TABLE "CourseAssessmentAnswer" (
    "id" UUID NOT NULL,
    "attemptId" UUID NOT NULL,
    "questionIndex" INTEGER NOT NULL,
    "selectedOptionId" UUID,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "isCorrect" BOOLEAN,
    "answeredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourseAssessmentAnswer_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CourseAssessmentAnswer_questionIndex_check" CHECK ("questionIndex" >= 0),
    CONSTRAINT "CourseAssessmentAnswer_revision_check" CHECK ("revision" >= 0),
    CONSTRAINT "CourseAssessmentAnswer_selection_check" CHECK (
      ("selectedOptionId" IS NULL AND "revision" = 0 AND "isCorrect" IS NULL AND "answeredAt" IS NULL)
      OR ("selectedOptionId" IS NOT NULL AND "revision" > 0 AND "answeredAt" IS NOT NULL)
    )
);

CREATE TABLE "CourseAssessmentMutation" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "attemptId" UUID NOT NULL,
    "kind" "CourseAssessmentMutationKind" NOT NULL,
    "questionIndex" INTEGER,
    "idempotencyKey" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "canonicalStatus" INTEGER NOT NULL,
    "canonicalOutcome" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourseAssessmentMutation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CourseAssessmentMutation_questionIndex_check" CHECK ("questionIndex" IS NULL OR "questionIndex" >= 0),
    CONSTRAINT "CourseAssessmentMutation_requestHash_check" CHECK (char_length("requestHash") = 64),
    CONSTRAINT "CourseAssessmentMutation_canonicalStatus_check" CHECK ("canonicalStatus" BETWEEN 200 AND 499)
);

CREATE UNIQUE INDEX "CourseEnrollment_userId_courseId_key" ON "CourseEnrollment"("userId", "courseId");
CREATE UNIQUE INDEX "LessonProgress_userId_courseId_lessonId_key" ON "LessonProgress"("userId", "courseId", "lessonId");
CREATE UNIQUE INDEX "LessonProgress_userId_id_key" ON "LessonProgress"("userId", "id");
CREATE UNIQUE INDEX "LessonStepProgress_lessonProgressId_stepId_key" ON "LessonStepProgress"("lessonProgressId", "stepId");
CREATE UNIQUE INDEX "CourseProgressMutation_userId_idempotencyKey_key" ON "CourseProgressMutation"("userId", "idempotencyKey");
CREATE INDEX "CourseProgressMutation_lessonProgressId_createdAt_idx" ON "CourseProgressMutation"("lessonProgressId", "createdAt");
CREATE UNIQUE INDEX "CourseAssessmentAttempt_userId_id_key" ON "CourseAssessmentAttempt"("userId", "id");
CREATE INDEX "CourseAssessmentAttempt_userId_startedAt_idx" ON "CourseAssessmentAttempt"("userId", "startedAt");
CREATE UNIQUE INDEX "CourseAssessmentAnswer_attemptId_questionIndex_key" ON "CourseAssessmentAnswer"("attemptId", "questionIndex");
CREATE UNIQUE INDEX "CourseAssessmentMutation_userId_idempotencyKey_key" ON "CourseAssessmentMutation"("userId", "idempotencyKey");
CREATE INDEX "CourseAssessmentMutation_attemptId_createdAt_idx" ON "CourseAssessmentMutation"("attemptId", "createdAt");

ALTER TABLE "CourseEnrollment" ADD CONSTRAINT "CourseEnrollment_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LessonProgress" ADD CONSTRAINT "LessonProgress_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LessonStepProgress" ADD CONSTRAINT "LessonStepProgress_lessonProgressId_fkey"
  FOREIGN KEY ("lessonProgressId") REFERENCES "LessonProgress"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourseProgressMutation" ADD CONSTRAINT "CourseProgressMutation_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourseProgressMutation" ADD CONSTRAINT "CourseProgressMutation_userId_lessonProgressId_fkey"
  FOREIGN KEY ("userId", "lessonProgressId") REFERENCES "LessonProgress"("userId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourseAssessmentAttempt" ADD CONSTRAINT "CourseAssessmentAttempt_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourseAssessmentAnswer" ADD CONSTRAINT "CourseAssessmentAnswer_attemptId_fkey"
  FOREIGN KEY ("attemptId") REFERENCES "CourseAssessmentAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourseAssessmentMutation" ADD CONSTRAINT "CourseAssessmentMutation_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourseAssessmentMutation" ADD CONSTRAINT "CourseAssessmentMutation_userId_attemptId_fkey"
  FOREIGN KEY ("userId", "attemptId") REFERENCES "CourseAssessmentAttempt"("userId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE FUNCTION reject_course_progress_mutation_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'CourseProgressMutation_immutable', MESSAGE = 'CourseProgressMutation rows are immutable';
  END IF;
  IF EXISTS (SELECT 1 FROM "User" WHERE id = OLD."userId")
    AND EXISTS (SELECT 1 FROM "LessonProgress" WHERE id = OLD."lessonProgressId") THEN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'CourseProgressMutation_immutable', MESSAGE = 'CourseProgressMutation rows are immutable';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER "CourseProgressMutation_immutable_trigger"
BEFORE UPDATE OR DELETE ON "CourseProgressMutation"
FOR EACH ROW EXECUTE FUNCTION reject_course_progress_mutation_change();

CREATE FUNCTION reject_course_assessment_mutation_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'CourseAssessmentMutation_immutable', MESSAGE = 'CourseAssessmentMutation rows are immutable';
  END IF;
  IF EXISTS (SELECT 1 FROM "User" WHERE id = OLD."userId")
    AND EXISTS (SELECT 1 FROM "CourseAssessmentAttempt" WHERE id = OLD."attemptId") THEN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'CourseAssessmentMutation_immutable', MESSAGE = 'CourseAssessmentMutation rows are immutable';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER "CourseAssessmentMutation_immutable_trigger"
BEFORE UPDATE OR DELETE ON "CourseAssessmentMutation"
FOR EACH ROW EXECUTE FUNCTION reject_course_assessment_mutation_change();

-- Question snapshots are private source-of-truth data and cannot be rewritten
-- after creation. A result snapshot may be written only once, atomically with
-- the in-progress to submitted transition; later raw SQL and Prisma updates
-- are rejected as well.
CREATE FUNCTION guard_course_assessment_attempt_snapshots() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."questionSnapshot" IS DISTINCT FROM OLD."questionSnapshot" THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'CourseAssessmentAttempt_questionSnapshot_immutable',
      MESSAGE = 'CourseAssessmentAttempt question snapshots are immutable';
  END IF;

  IF OLD."resultSnapshot" IS NOT NULL
    AND NEW."resultSnapshot" IS DISTINCT FROM OLD."resultSnapshot" THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'CourseAssessmentAttempt_resultSnapshot_immutable',
      MESSAGE = 'CourseAssessmentAttempt result snapshots are immutable';
  END IF;

  IF OLD."resultSnapshot" IS NULL AND NEW."resultSnapshot" IS NOT NULL
    AND NOT (
      OLD.status = 'IN_PROGRESS'
      AND NEW.status = 'SUBMITTED'
      AND NEW."submittedAt" IS NOT NULL
      AND NEW.score IS NOT NULL
    ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'CourseAssessmentAttempt_resultSnapshot_transition',
      MESSAGE = 'CourseAssessmentAttempt result snapshots require submission';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "CourseAssessmentAttempt_snapshot_guard_trigger"
BEFORE UPDATE ON "CourseAssessmentAttempt"
FOR EACH ROW EXECUTE FUNCTION guard_course_assessment_attempt_snapshots();

COMMIT;
