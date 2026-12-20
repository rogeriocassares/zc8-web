-- D130: the meter catalog. A meter (assets.category = 'meter': it measures and sends nothing) is of a meter MODEL --
-- vendor, model, utility, how a device reads it (interface: rs485 / pulse / analog / mbus) and, for RS-485, its default
-- serial settings and the UC100 register profile (apps/api src/modbus/profiles.json, from the UC100 workbook -- never
-- typed by hand). Each meter keeps its own settings in meter_configs: its model, its Modbus slave id and serial settings
-- (they override the model's), and for a pulse meter its litres per pulse (from its emitter's label, never a default).
-- Vendors are the platform's (device_vendors), shared with the device catalog.
INSERT INTO "public"."device_vendors" ("code", "name") VALUES
  ('schneider', 'Schneider Electric'), ('saga', 'Saga Medição'), ('elster', 'Elster (Honeywell)')
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
INSERT INTO "public"."device_vendors" ("code", "name") VALUES ('kron', 'Kron'), ('abb', 'ABB') ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."meter_models" (
	"code" text PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"model" text NOT NULL,
	"equipment_type" text NOT NULL,
	"utility" text,
	"interface" text NOT NULL,
	"modbus_profile" text,
	"serial" jsonb,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meter_models_utility" CHECK ("utility" IS NULL OR "utility" IN ('energy', 'water', 'gas')),
	CONSTRAINT "meter_models_interface" CHECK ("interface" IN ('rs485', 'pulse', 'analog', 'mbus'))
);
--> statement-breakpoint
ALTER TABLE "public"."meter_models" DROP CONSTRAINT IF EXISTS "meter_models_vendor_fk";
--> statement-breakpoint
ALTER TABLE "public"."meter_models" ADD CONSTRAINT "meter_models_vendor_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."device_vendors"("id") ON DELETE restrict;
--> statement-breakpoint
-- serial = {baudRate, dataBits, stopBits, parity (0 none, 1 odd, 2 even)}, the UC100's encoding (D109). The Kron
-- Mult-K settings are 8N2 at 9600 bps (the NG's confirmed in the workbook; the Série 2's said by the user). The ABB ETE-50
-- has no register profile yet (its Modbus map is needed), and the hydrometers' litres per pulse are set per meter.
INSERT INTO "public"."meter_models" ("code", "vendor_id", "model", "equipment_type", "utility", "interface", "modbus_profile", "serial", "note")
SELECT v.code, d."id", v.model, v.etype, v.util, v.iface, v.profile, v.serial::jsonb, v.note
FROM (VALUES
  ('kron_multk_s2', 'kron', 'Mult-K Série 2', 'energy_meter', 'energy', 'rs485', 'kron_multk_s2', '{"baudRate":9600,"dataBits":8,"stopBits":2,"parity":0}', '8N2, 9600 bps'),
  ('kron_multk_ng', 'kron', 'Mult-K NG', 'energy_meter', 'energy', 'rs485', 'kron_multk_ng', '{"baudRate":9600,"dataBits":8,"stopBits":2,"parity":0}', '8N2, 9600 bps (confirmed)'),
  ('schneider_pm810mg', 'schneider', 'PowerLogic PM810MG', 'energy_meter', 'energy', 'rs485', 'schneider_pm810mg', '{"baudRate":9600,"dataBits":8,"stopBits":1,"parity":2}', 'factory: address 1, 9600 bps, even parity'),
  ('schneider_pm5500', 'schneider', 'PowerLogic PM5500', 'energy_meter', 'energy', 'rs485', 'schneider_pm5500', '{"baudRate":19200,"dataBits":8,"stopBits":1,"parity":2}', 'factory: address 1, 19200 bps, even parity'),
  ('abb_ete50', 'abb', 'ETE-50', 'energy_meter', 'energy', 'rs485', NULL, NULL, 'no register profile yet: needs its Modbus register map from the manual'),
  ('saga_woltmann_dn80', 'saga', 'Woltmann DN80', 'hydrometer', 'water', 'pulse', NULL, NULL, 'reed-switch pulse output: litres per pulse from its emitter, per meter'),
  ('elster_v170', 'elster', 'V170 (volumetric)', 'hydrometer', 'water', 'pulse', NULL, NULL, 'pulse output: litres per pulse from its emitter, per meter')
) AS v(code, vendor, model, etype, util, iface, profile, serial, note)
JOIN "public"."device_vendors" d ON d."code" = v.vendor
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."meter_configs" (
	"meter_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"model_code" text,
	"serial_number" text,
	"slave_id" integer,
	"serial" jsonb,
	"liters_per_pulse" numeric,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "meter_configs_slave" CHECK ("slave_id" IS NULL OR ("slave_id" BETWEEN 1 AND 247)),
	CONSTRAINT "meter_configs_lpp" CHECK ("liters_per_pulse" IS NULL OR "liters_per_pulse" > 0)
);
--> statement-breakpoint
ALTER TABLE "public"."meter_configs" DROP CONSTRAINT IF EXISTS "meter_configs_meter_fk";
--> statement-breakpoint
ALTER TABLE "public"."meter_configs" ADD CONSTRAINT "meter_configs_meter_fk" FOREIGN KEY ("organization_id", "meter_id") REFERENCES "public"."assets"("organization_id", "id") ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE "public"."meter_configs" DROP CONSTRAINT IF EXISTS "meter_configs_model_fk";
--> statement-breakpoint
ALTER TABLE "public"."meter_configs" ADD CONSTRAINT "meter_configs_model_fk" FOREIGN KEY ("model_code") REFERENCES "public"."meter_models"("code") ON UPDATE cascade ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "public"."meter_configs" DROP CONSTRAINT IF EXISTS "meter_configs_by_fk";
--> statement-breakpoint
ALTER TABLE "public"."meter_configs" ADD CONSTRAINT "meter_configs_by_fk" FOREIGN KEY ("updated_by") REFERENCES "auth"."user"("id") ON DELETE set null;
