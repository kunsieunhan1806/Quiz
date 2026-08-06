-- Add optimistic aggregate versions and normalize the official seed in place.
-- User-created card IDs are never rewritten. Existing official cards are mapped
-- by their stable order before phase 2 can attach review state to those IDs.
BEGIN;

ALTER TABLE "Deck" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

LOCK TABLE "Deck" IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE "Card" IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "Card" card
    WHERE card.id IN (
      SELECT ('00000000-0000-4000-8100-' || lpad(position::text, 12, '0'))::uuid
      FROM generate_series(1, 30) AS positions(position)
    )
      AND NOT (
        card."deckId" = '00000000-0000-4000-8000-000000000001'::uuid
        AND card.id = ('00000000-0000-4000-8100-' || lpad(card.position::text, 12, '0'))::uuid
      )
  ) THEN
    RAISE EXCEPTION 'Reserved official card UUID collision';
  END IF;
END $$;

UPDATE "Card"
SET id = ('00000000-0000-4000-8100-' || lpad(position::text, 12, '0'))::uuid
WHERE "deckId" = '00000000-0000-4000-8000-000000000001'::uuid
  AND position BETWEEN 1 AND 30;

UPDATE "Deck"
SET tags = ARRAY(
  SELECT DISTINCT lower(btrim(tag))
  FROM unnest(tags) AS tag
  WHERE btrim(tag) <> ''
)
WHERE "isOfficialSeed" = true;

COMMIT;
