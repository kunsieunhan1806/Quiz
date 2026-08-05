-- Add an immutable refresh-session family, backfilling existing sessions to their own family.
BEGIN;

LOCK TABLE "RefreshSession" IN ACCESS EXCLUSIVE MODE;

ALTER TABLE "RefreshSession" ADD COLUMN "familyId" UUID;

UPDATE "RefreshSession" SET "familyId" = "id" WHERE "familyId" IS NULL;

-- Legacy session chains have no reliable family linkage. Revoke active legacy
-- sessions during the one-time upgrade so an old replay cannot retain a successor.
-- Backfilled legacy rows use their own ID as familyId; rows written during the
-- upgrade already have a distinct family UUID and must remain active.
UPDATE "RefreshSession"
SET "revokedAt" = CURRENT_TIMESTAMP
WHERE "familyId" = "id" AND "revokedAt" IS NULL;

ALTER TABLE "RefreshSession" ALTER COLUMN "familyId" SET NOT NULL;

CREATE INDEX "RefreshSession_familyId_revokedAt_idx" ON "RefreshSession"("familyId", "revokedAt");

COMMIT;
