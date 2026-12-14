-- D108: what feeds what -- the supply tree of each utility (energy, water, gas), separate from the place tree (where
-- things are). A measurement point has a utility, at most one upstream point at a time ("fed by", same utility, never a
-- loop -- checked by the API), kept with dates so rewiring never rewrites the past, and the places it serves (a
-- circuit -> the rooms it supplies). Balances (inlet = sub-circuits + unmetered) and the map's flow lines come from it.
ALTER TABLE "public"."assets" ADD COLUMN IF NOT EXISTS "utility" text;
--> statement-breakpoint
ALTER TABLE "public"."assets" DROP CONSTRAINT IF EXISTS "assets_utility_check";
--> statement-breakpoint
ALTER TABLE "public"."assets" ADD CONSTRAINT "assets_utility_check" CHECK ("utility" IS NULL OR "utility" IN ('energy', 'water', 'gas'));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."point_supply" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "auth"."organization"("id") ON DELETE CASCADE,
	"point_id" uuid NOT NULL,
	"fed_by" uuid NOT NULL,
	"valid_from" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_to" timestamp with time zone,
	"set_by" uuid REFERENCES "auth"."user"("id") ON DELETE SET NULL,
	CONSTRAINT "point_supply_point_fk" FOREIGN KEY ("organization_id", "point_id") REFERENCES "public"."assets"("organization_id", "id") ON DELETE CASCADE,
	CONSTRAINT "point_supply_fed_by_fk" FOREIGN KEY ("organization_id", "fed_by") REFERENCES "public"."assets"("organization_id", "id") ON DELETE CASCADE,
	CONSTRAINT "point_supply_not_self" CHECK ("point_id" <> "fed_by"),
	CONSTRAINT "point_supply_period" CHECK ("valid_to" IS NULL OR "valid_to" >= "valid_from")
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "point_supply_open_key" ON "public"."point_supply" ("point_id") WHERE "valid_to" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "point_supply_fed_by_idx" ON "public"."point_supply" ("fed_by");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."point_serves" (
	"organization_id" uuid NOT NULL REFERENCES "auth"."organization"("id") ON DELETE CASCADE,
	"point_id" uuid NOT NULL,
	"place_id" uuid NOT NULL,
	CONSTRAINT "point_serves_pkey" PRIMARY KEY ("point_id", "place_id"),
	CONSTRAINT "point_serves_point_fk" FOREIGN KEY ("organization_id", "point_id") REFERENCES "public"."assets"("organization_id", "id") ON DELETE CASCADE,
	CONSTRAINT "point_serves_place_fk" FOREIGN KEY ("organization_id", "place_id") REFERENCES "public"."assets"("organization_id", "id") ON DELETE CASCADE
);
