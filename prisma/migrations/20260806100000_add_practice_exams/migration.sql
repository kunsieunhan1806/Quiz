-- Add durable, retry-safe HSK practice exam attempts without rewriting existing
-- users, decks, cards, or study history.
BEGIN;

-- CreateEnum
CREATE TYPE "ExamStatus" AS ENUM ('IN_PROGRESS', 'SUBMITTED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ExamMutationKind" AS ENUM ('START', 'ANSWER', 'PLAY', 'SUBMIT');

-- CreateTable
CREATE TABLE "ExamAttempt" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "hskLevel" "HskLevel" NOT NULL,
    "questionCount" INTEGER NOT NULL,
    "status" "ExamStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "startedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "finalizedAt" TIMESTAMP(3),
    "questionSnapshot" JSONB NOT NULL,
    "totalScore" INTEGER,
    "listeningScore" INTEGER,
    "readingScore" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExamAttempt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ExamAttempt_questionCount_check" CHECK ("questionCount" IN (10, 20)),
    CONSTRAINT "ExamAttempt_expiresAt_check" CHECK ("expiresAt" > "startedAt"),
    CONSTRAINT "ExamAttempt_totalScore_check" CHECK ("totalScore" IS NULL OR "totalScore" BETWEEN 0 AND 100),
    CONSTRAINT "ExamAttempt_listeningScore_check" CHECK ("listeningScore" IS NULL OR "listeningScore" BETWEEN 0 AND 100),
    CONSTRAINT "ExamAttempt_readingScore_check" CHECK ("readingScore" IS NULL OR "readingScore" BETWEEN 0 AND 100),
    CONSTRAINT "ExamAttempt_status_check" CHECK (
      (
        "status" = 'IN_PROGRESS'
        AND "finalizedAt" IS NULL
        AND "totalScore" IS NULL
        AND "listeningScore" IS NULL
        AND "readingScore" IS NULL
      ) OR (
        "status" IN ('SUBMITTED', 'EXPIRED')
        AND "finalizedAt" IS NOT NULL
        AND "totalScore" IS NOT NULL
        AND "listeningScore" IS NOT NULL
        AND "readingScore" IS NOT NULL
      )
    )
);

-- CreateTable
CREATE TABLE "ExamAnswer" (
    "id" UUID NOT NULL,
    "attemptId" UUID NOT NULL,
    "questionIndex" INTEGER NOT NULL,
    "selectedOptionId" UUID,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "isCorrect" BOOLEAN,
    "answeredAt" TIMESTAMP(3),
    "playCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ExamAnswer_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ExamAnswer_questionIndex_check" CHECK ("questionIndex" >= 0),
    CONSTRAINT "ExamAnswer_revision_check" CHECK ("revision" >= 0),
    CONSTRAINT "ExamAnswer_playCount_check" CHECK ("playCount" BETWEEN 0 AND 2),
    CONSTRAINT "ExamAnswer_selection_check" CHECK (
      (
        "selectedOptionId" IS NULL
        AND "revision" = 0
        AND "answeredAt" IS NULL
        AND "isCorrect" IS NULL
      ) OR (
        "selectedOptionId" IS NOT NULL
        AND "revision" > 0
        AND "answeredAt" IS NOT NULL
      )
    )
);

-- CreateTable
CREATE TABLE "ExamMutation" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "attemptId" UUID NOT NULL,
    "kind" "ExamMutationKind" NOT NULL,
    "questionIndex" INTEGER,
    "idempotencyKey" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "canonicalStatus" INTEGER NOT NULL,
    "canonicalOutcome" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExamMutation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ExamMutation_questionIndex_check" CHECK ("questionIndex" IS NULL OR "questionIndex" >= 0),
    CONSTRAINT "ExamMutation_requestHash_check" CHECK (char_length("requestHash") = 64),
    CONSTRAINT "ExamMutation_canonicalStatus_check" CHECK ("canonicalStatus" BETWEEN 200 AND 499)
);

-- CreateIndex
CREATE INDEX "ExamAttempt_userId_startedAt_idx" ON "ExamAttempt"("userId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ExamAttempt_userId_id_key" ON "ExamAttempt"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ExamAnswer_attemptId_questionIndex_key" ON "ExamAnswer"("attemptId", "questionIndex");

-- CreateIndex
CREATE UNIQUE INDEX "ExamMutation_userId_idempotencyKey_key" ON "ExamMutation"("userId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "ExamMutation_attemptId_createdAt_idx" ON "ExamMutation"("attemptId", "createdAt");

-- AddForeignKey
ALTER TABLE "ExamAttempt" ADD CONSTRAINT "ExamAttempt_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExamAnswer" ADD CONSTRAINT "ExamAnswer_attemptId_fkey"
  FOREIGN KEY ("attemptId") REFERENCES "ExamAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExamMutation" ADD CONSTRAINT "ExamMutation_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExamMutation" ADD CONSTRAINT "ExamMutation_userId_attemptId_fkey"
  FOREIGN KEY ("userId", "attemptId") REFERENCES "ExamAttempt"("userId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Keep the ledger immutable while its owning user and attempt exist. Cascades
-- remain available for account or attempt deletion.
CREATE FUNCTION reject_exam_mutation_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'ExamMutation_immutable',
      MESSAGE = 'ExamMutation rows are immutable';
  END IF;

  IF EXISTS (SELECT 1 FROM "User" WHERE id = OLD."userId")
    AND EXISTS (SELECT 1 FROM "ExamAttempt" WHERE id = OLD."attemptId") THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'ExamMutation_immutable',
      MESSAGE = 'ExamMutation rows are immutable';
  END IF;

  RETURN OLD;
END;
$$;

CREATE TRIGGER "ExamMutation_immutable_trigger"
BEFORE UPDATE OR DELETE ON "ExamMutation"
FOR EACH ROW EXECUTE FUNCTION reject_exam_mutation_change();

COMMIT;
