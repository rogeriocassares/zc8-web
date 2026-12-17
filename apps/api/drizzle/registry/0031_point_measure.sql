-- D127: what a measurement point measures. "consumption" (kWh, m³: it flows -- in the supply tree and its balance:
-- fed by / serves) or "condition" (a level, a pressure, a temperature: a state of where it is -- shown with its
-- equipment, never summed, never fed). Null = consumption (every point so far).
ALTER TABLE "public"."assets" ADD COLUMN IF NOT EXISTS "measure" text;
--> statement-breakpoint
ALTER TABLE "public"."assets" DROP CONSTRAINT IF EXISTS "assets_measure_check";
--> statement-breakpoint
ALTER TABLE "public"."assets" ADD CONSTRAINT "assets_measure_check" CHECK ("measure" IS NULL OR ("category" = 'point' AND "measure" IN ('consumption', 'condition')));
