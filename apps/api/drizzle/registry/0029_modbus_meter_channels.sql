-- D109: meters on a UC100's RS-485 bus are applied from a meter profile (apps/api src/modbus/profiles). Each channel value
-- maps to one sensor: a channel read with quantity 2 reports a second value (register_offset 1); the parser converts the
-- raw value to the sensor type's unit with scale, a scale-exponent channel (Schneider PM800) and a transform.
ALTER TABLE "public"."modbus_channels" ADD COLUMN IF NOT EXISTS "register_offset" integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE "public"."modbus_channels" ADD COLUMN IF NOT EXISTS "scale" double precision;--> statement-breakpoint
ALTER TABLE "public"."modbus_channels" ADD COLUMN IF NOT EXISTS "exponent_channel" integer;--> statement-breakpoint
ALTER TABLE "public"."modbus_channels" ADD COLUMN IF NOT EXISTS "transform" text;--> statement-breakpoint
-- where it came from: the profile, its register, the meter equipment it reads (Inventory)
ALTER TABLE "public"."modbus_channels" ADD COLUMN IF NOT EXISTS "profile" text;--> statement-breakpoint
ALTER TABLE "public"."modbus_channels" ADD COLUMN IF NOT EXISTS "register_key" text;--> statement-breakpoint
ALTER TABLE "public"."modbus_channels" ADD COLUMN IF NOT EXISTS "meter_asset_id" uuid REFERENCES "public"."assets"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "public"."modbus_channels" DROP CONSTRAINT IF EXISTS "modbus_channels_offset_check";--> statement-breakpoint
ALTER TABLE "public"."modbus_channels" ADD CONSTRAINT "modbus_channels_offset_check" CHECK ("register_offset" BETWEEN 0 AND 3);--> statement-breakpoint
ALTER TABLE "public"."modbus_channels" DROP CONSTRAINT IF EXISTS "modbus_channels_exponent_check";--> statement-breakpoint
ALTER TABLE "public"."modbus_channels" ADD CONSTRAINT "modbus_channels_exponent_check" CHECK ("exponent_channel" IS NULL OR "exponent_channel" BETWEEN 1 AND 32);--> statement-breakpoint
ALTER TABLE "public"."modbus_channels" DROP CONSTRAINT IF EXISTS "modbus_channels_transform_check";--> statement-breakpoint
ALTER TABLE "public"."modbus_channels" ADD CONSTRAINT "modbus_channels_transform_check" CHECK ("transform" IS NULL OR "transform" IN ('pf4q'));--> statement-breakpoint
-- a UC100 channel number is one register whatever the slave: one row per channel value
ALTER TABLE "public"."modbus_channels" DROP CONSTRAINT IF EXISTS "modbus_channels_device_bus_id_modbus_channel_modbus_slave_id_un";--> statement-breakpoint
ALTER TABLE "public"."modbus_channels" DROP CONSTRAINT IF EXISTS "modbus_channels_bus_channel_offset_key";--> statement-breakpoint
ALTER TABLE "public"."modbus_channels" ADD CONSTRAINT "modbus_channels_bus_channel_offset_key" UNIQUE ("device_bus_id", "modbus_channel", "register_offset");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "modbus_channels_meter_idx" ON "public"."modbus_channels" ("meter_asset_id");
