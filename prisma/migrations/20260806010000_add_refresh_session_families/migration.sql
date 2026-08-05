-- Add an immutable refresh-session family, backfilling existing sessions to their own family.
ALTER TABLE "RefreshSession" ADD COLUMN "familyId" UUID;

UPDATE "RefreshSession" SET "familyId" = "id" WHERE "familyId" IS NULL;

ALTER TABLE "RefreshSession" ALTER COLUMN "familyId" SET NOT NULL;

CREATE INDEX "RefreshSession_familyId_revokedAt_idx" ON "RefreshSession"("familyId", "revokedAt");
