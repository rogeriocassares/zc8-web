-- Place codes are formatted, not typed (D125): a floor has its level, a room / zone / area its own number as written
-- on the door ("308", "20", "01", an apartment "1"); a building (or site) says how its floors' and rooms' codes are
-- formatted from them -- {"floor": "hundreds"|"level"|"none", "room": "door"|"floorUnit"|"none"}, null = the default.
ALTER TABLE "buildings"."place_details" ADD COLUMN IF NOT EXISTS "number" text;
--> statement-breakpoint
ALTER TABLE "buildings"."place_details" ADD COLUMN IF NOT EXISTS "numbering" jsonb;
