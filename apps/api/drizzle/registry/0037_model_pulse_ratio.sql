-- D130: a pulse hydrometer's litres per pulse is its MODEL's (its emitter as specified), not a per-meter setting: the
-- Saga Woltmann DN80 sends 1 pulse per 1000 L, the Elster V170 1 pulse per 1 L (given by the user). Pulses stay as sent
-- (pulse_count); only dashboards and the supply balance turn them into m³. A meter that reports m³ itself keeps its value.
ALTER TABLE "public"."meter_models" ADD COLUMN IF NOT EXISTS "liters_per_pulse" numeric;
--> statement-breakpoint
ALTER TABLE "public"."meter_models" DROP CONSTRAINT IF EXISTS "meter_models_lpp";
--> statement-breakpoint
ALTER TABLE "public"."meter_models" ADD CONSTRAINT "meter_models_lpp" CHECK ("liters_per_pulse" IS NULL OR ("liters_per_pulse" > 0 AND "interface" = 'pulse'));
--> statement-breakpoint
UPDATE "public"."meter_models" SET "liters_per_pulse" = 1000, "note" = '1 pulse = 1000 L (reed-switch emitter)', "updated_at" = now() WHERE "code" = 'saga_woltmann_dn80';
--> statement-breakpoint
UPDATE "public"."meter_models" SET "liters_per_pulse" = 1, "note" = '1 pulse = 1 L', "updated_at" = now() WHERE "code" = 'elster_v170';
--> statement-breakpoint
ALTER TABLE "public"."meter_configs" DROP COLUMN IF EXISTS "liters_per_pulse";
