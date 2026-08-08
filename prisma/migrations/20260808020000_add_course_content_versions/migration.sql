-- Preserve progress across compatible course releases while refusing to
-- reinterpret persisted work against a changed lesson document.
BEGIN;

ALTER TABLE "LessonProgress"
  ADD COLUMN "lessonVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "LessonProgress"
  ALTER COLUMN "lessonVersion" DROP DEFAULT;
ALTER TABLE "LessonProgress"
  ADD CONSTRAINT "LessonProgress_lessonVersion_check" CHECK ("lessonVersion" > 0);

ALTER TABLE "CourseAssessmentAttempt"
  ADD COLUMN "lessonVersion" INTEGER;
UPDATE "CourseAssessmentAttempt"
SET "lessonVersion" = 1
WHERE "kind" = 'LESSON';
ALTER TABLE "CourseAssessmentAttempt"
  ADD CONSTRAINT "CourseAssessmentAttempt_lessonVersion_check" CHECK (
    ("kind" = 'LESSON' AND "lessonVersion" IS NOT NULL AND "lessonVersion" > 0)
    OR ("kind" = 'CHECKPOINT' AND "lessonVersion" IS NULL)
  );

COMMIT;
