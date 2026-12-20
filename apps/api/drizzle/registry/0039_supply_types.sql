-- D133: supply point types (@zc8/types EQUIPMENT_TYPES). A cistern is a reservoir (water_tank: its level); silo is no longer
-- a supply type (classify those again); what a supply point measures follows its type -- a reservoir's level is a condition,
-- every other supply type a consumption (null). A condition takes no part in the supply flow: its links end, it serves nothing.
UPDATE "public"."assets" SET "asset_type" = 'water_tank' WHERE "asset_type" = 'cistern';
--> statement-breakpoint
UPDATE "public"."assets" SET "asset_type" = NULL WHERE "asset_type" = 'silo';
--> statement-breakpoint
UPDATE "public"."device_models" SET "equipment_type" = 'water_tank' WHERE "equipment_type" = 'cistern';
--> statement-breakpoint
UPDATE "public"."device_models" SET "equipment_type" = NULL WHERE "equipment_type" = 'silo';
--> statement-breakpoint
UPDATE "public"."assets" SET "measure" = 'condition' WHERE "category" = 'supply' AND "asset_type" = 'water_tank' AND "measure" IS DISTINCT FROM 'condition';
--> statement-breakpoint
UPDATE "public"."assets" SET "measure" = NULL
WHERE "category" = 'supply' AND "measure" = 'condition'
  AND "asset_type" IN ('electrical_panel', 'circuit', 'transformer', 'generator', 'ups', 'water_entrance', 'water_branch', 'gas_regulator');
--> statement-breakpoint
UPDATE "public"."supply_links" l SET "valid_to" = now()
FROM "public"."assets" a WHERE a."id" IN (l."supply_id", l."fed_by") AND a."measure" = 'condition' AND l."valid_to" IS NULL;
--> statement-breakpoint
DELETE FROM "public"."supply_serves" s USING "public"."assets" a WHERE a."id" = s."supply_id" AND a."measure" = 'condition';
