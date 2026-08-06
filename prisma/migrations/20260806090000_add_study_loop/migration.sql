-- Add server-authoritative study sessions, review scheduling, idempotent
-- attempts, and recoverable encrypted quiz issuance without rewriting core rows.
BEGIN;

-- CreateEnum
CREATE TYPE "StudyMode" AS ENUM ('FLASHCARD', 'QUIZ', 'REVIEW', 'WRITING');

-- CreateEnum
CREATE TYPE "ReviewRating" AS ENUM ('AGAIN', 'HARD', 'GOOD', 'EASY');

-- CreateEnum
CREATE TYPE "QuizQuestionType" AS ENUM ('HANZI_TO_MEANING', 'MEANING_TO_HANZI', 'PINYIN_TO_HANZI');

-- CreateTable
CREATE TABLE "ReviewState" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "cardId" UUID NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "intervalDays" INTEGER NOT NULL DEFAULT 0,
    "easeFactor" DOUBLE PRECISION NOT NULL DEFAULT 2.5,
    "repetitions" INTEGER NOT NULL DEFAULT 0,
    "lapses" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudySession" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "deckId" UUID,
    "mode" "StudyMode" NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "durationSeconds" INTEGER,
    "completedItems" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "StudySession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudyAttempt" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "deckId" UUID,
    "cardId" UUID,
    "sessionId" UUID,
    "mode" "StudyMode" NOT NULL,
    "rating" "ReviewRating",
    "isCorrect" BOOLEAN,
    "metadata" JSONB,
    "answeredAt" TIMESTAMP(3) NOT NULL,
    "idempotencyKey" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "resultSnapshot" JSONB NOT NULL,
    "quizQuestionJti" UUID,

    CONSTRAINT "StudyAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuizIssuance" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "idempotencyKey" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "responseCiphertext" BYTEA NOT NULL,
    "responseNonce" BYTEA NOT NULL,
    "responseTag" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuizIssuance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuizQuestionSnapshot" (
    "id" UUID NOT NULL,
    "jti" UUID NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "issuanceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "deckId" UUID,
    "cardId" UUID,
    "sessionId" UUID,
    "position" INTEGER NOT NULL,
    "type" "QuizQuestionType" NOT NULL,
    "prompt" TEXT NOT NULL,
    "options" JSONB NOT NULL,
    "correctOptionId" TEXT NOT NULL,
    "explanation" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuizQuestionSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReviewState_userId_cardId_key" ON "ReviewState"("userId", "cardId");

-- CreateIndex
CREATE INDEX "ReviewState_userId_dueAt_idx" ON "ReviewState"("userId", "dueAt");

-- CreateIndex
CREATE INDEX "StudySession_userId_startedAt_idx" ON "StudySession"("userId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "StudyAttempt_userId_idempotencyKey_key" ON "StudyAttempt"("userId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "StudyAttempt_userId_quizQuestionJti_key" ON "StudyAttempt"("userId", "quizQuestionJti");

-- CreateIndex
CREATE INDEX "StudyAttempt_userId_answeredAt_idx" ON "StudyAttempt"("userId", "answeredAt");

-- CreateIndex
CREATE INDEX "StudyAttempt_cardId_idx" ON "StudyAttempt"("cardId");

-- CreateIndex
CREATE UNIQUE INDEX "QuizIssuance_sessionId_key" ON "QuizIssuance"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "QuizIssuance_userId_idempotencyKey_key" ON "QuizIssuance"("userId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "QuizQuestionSnapshot_jti_key" ON "QuizQuestionSnapshot"("jti");

-- CreateIndex
CREATE UNIQUE INDEX "QuizQuestionSnapshot_tokenHash_key" ON "QuizQuestionSnapshot"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "QuizQuestionSnapshot_issuanceId_position_key" ON "QuizQuestionSnapshot"("issuanceId", "position");

-- CreateIndex
CREATE INDEX "QuizQuestionSnapshot_userId_expiresAt_idx" ON "QuizQuestionSnapshot"("userId", "expiresAt");

-- AddForeignKey
ALTER TABLE "ReviewState" ADD CONSTRAINT "ReviewState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewState" ADD CONSTRAINT "ReviewState_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "Card"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudySession" ADD CONSTRAINT "StudySession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudySession" ADD CONSTRAINT "StudySession_deckId_fkey" FOREIGN KEY ("deckId") REFERENCES "Deck"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudyAttempt" ADD CONSTRAINT "StudyAttempt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudyAttempt" ADD CONSTRAINT "StudyAttempt_deckId_fkey" FOREIGN KEY ("deckId") REFERENCES "Deck"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudyAttempt" ADD CONSTRAINT "StudyAttempt_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "Card"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudyAttempt" ADD CONSTRAINT "StudyAttempt_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "StudySession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuizIssuance" ADD CONSTRAINT "QuizIssuance_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuizIssuance" ADD CONSTRAINT "QuizIssuance_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "StudySession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuizQuestionSnapshot" ADD CONSTRAINT "QuizQuestionSnapshot_issuanceId_fkey" FOREIGN KEY ("issuanceId") REFERENCES "QuizIssuance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuizQuestionSnapshot" ADD CONSTRAINT "QuizQuestionSnapshot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuizQuestionSnapshot" ADD CONSTRAINT "QuizQuestionSnapshot_deckId_fkey" FOREIGN KEY ("deckId") REFERENCES "Deck"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuizQuestionSnapshot" ADD CONSTRAINT "QuizQuestionSnapshot_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "Card"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuizQuestionSnapshot" ADD CONSTRAINT "QuizQuestionSnapshot_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "StudySession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
