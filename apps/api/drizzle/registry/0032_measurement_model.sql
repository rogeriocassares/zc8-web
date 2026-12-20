-- D128: the measurement model. The sensor type decides supply (sensor_types.supply_utility / supply_role, synced from
-- the vocabulary); what is attributed is the SENSOR. New tree categories:
--   installation -- a spot of a supply network (a panel, a tank, a building's water entrance): on the map, in a place.
--                   Measurement points sit in it. Not property: it gets no Inventory item (one it had is kept).
--   meter        -- measures and sends nothing (a hydrometer without radio, an RS-485 meter, a level probe): an
--                   Inventory item, placed AT a measurement point; devices' inputs are wired to it (sensors.meter_id).
--   vehicle      -- a mobile carrier of devices (car, tractor): an Inventory item, its parent is its home place, its
--                   position the GPS of the devices installed in it.
-- equipment stays for what is none of these (valves, pumps, PCs, machines) until they are defined.
ALTER TABLE "public"."sensor_types" ADD COLUMN IF NOT EXISTS "supply_utility" text;
--> statement-breakpoint
ALTER TABLE "public"."sensor_types" ADD COLUMN IF NOT EXISTS "supply_role" text;
--> statement-breakpoint
ALTER TABLE "public"."assets" DROP CONSTRAINT IF EXISTS "assets_category_check";
--> statement-breakpoint
ALTER TABLE "public"."assets" ADD CONSTRAINT "assets_category_check" CHECK ("category" IS NULL OR "category" IN ('place', 'installation', 'point', 'meter', 'vehicle', 'equipment'));
--> statement-breakpoint
ALTER TABLE "public"."assets" DROP CONSTRAINT IF EXISTS "assets_mobile_equipment";
--> statement-breakpoint
ALTER TABLE "public"."assets" ADD CONSTRAINT "assets_mobile_equipment" CHECK (NOT "mobile" OR "category" IN ('equipment', 'vehicle'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."zc8_asset_tree"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  p record;
BEGIN
  IF NEW.parent_asset_id IS NULL THEN
    IF NEW.category = 'point' THEN
      RAISE EXCEPTION 'a measurement point must be in an installation point, a place or equipment' USING ERRCODE = 'check_violation';
    END IF;
    NEW.ancestors := '{}';
  ELSE
    SELECT id, category, ancestors INTO p FROM public.assets WHERE id = NEW.parent_asset_id;
    IF p.id = NEW.id OR NEW.id = ANY (p.ancestors) THEN
      RAISE EXCEPTION 'an asset can''t be inside itself' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.category = 'place' AND p.category IS DISTINCT FROM 'place' THEN
      RAISE EXCEPTION 'a place can only be inside another place' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.category = 'installation' AND p.category IS DISTINCT FROM 'place' AND p.category IS DISTINCT FROM 'installation' THEN
      RAISE EXCEPTION 'an installation point must be in a place (or in another installation point)' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.category = 'point' AND p.category IS DISTINCT FROM 'installation' AND p.category IS DISTINCT FROM 'place' AND p.category IS DISTINCT FROM 'equipment' THEN
      RAISE EXCEPTION 'a measurement point must be in an installation point, a place or equipment' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.category = 'meter' AND p.category IS DISTINCT FROM 'point' AND p.category IS DISTINCT FROM 'installation' AND p.category IS DISTINCT FROM 'place' THEN
      RAISE EXCEPTION 'a meter is placed at a measurement point, an installation point or a place' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.category = 'vehicle' AND p.category IS DISTINCT FROM 'place' THEN
      RAISE EXCEPTION 'a vehicle''s home is a place' USING ERRCODE = 'check_violation';
    END IF;
    IF p.category = 'vehicle' AND NEW.category IS DISTINCT FROM 'equipment' THEN
      RAISE EXCEPTION 'only equipment goes inside a vehicle (devices are installed in it)' USING ERRCODE = 'check_violation';
    END IF;
    NEW.ancestors := p.ancestors || p.id;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Placement history: everything that can be moved (equipment, meters, vehicles, installation points). A change of
-- category alone (the D128 migration below) is not a move.
CREATE OR REPLACE FUNCTION "public"."zc8_asset_placement"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  who uuid := nullif(current_setting('zc8.place_by', true), '')::uuid;
  why text := nullif(current_setting('zc8.place_note', true), '');
BEGIN
  IF NEW.category IS NULL OR NEW.category NOT IN ('equipment', 'meter', 'vehicle', 'installation') THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.parent_asset_id IS NOT DISTINCT FROM OLD.parent_asset_id AND OLD.category IN ('equipment', 'meter', 'vehicle', 'installation') THEN
    RETURN NEW;
  END IF;
  UPDATE public.asset_placements SET removed_at = now(), removed_by = who, removal_note = why
   WHERE asset_id = NEW.id AND removed_at IS NULL;
  IF NEW.parent_asset_id IS NOT NULL THEN
    INSERT INTO public.asset_placements (organization_id, asset_id, place_id, place_name, placed_by, note)
    SELECT NEW.organization_id, NEW.id, p.id, p.asset_name, who, why FROM public.assets p WHERE p.id = NEW.parent_asset_id;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- A sensor on a device's input wired to a meter (the general form of modbus_channels.meter_asset_id); `input` = the
-- model input it comes through (device_model_inputs.input), null = built in.
ALTER TABLE "public"."sensors" ADD COLUMN IF NOT EXISTS "meter_id" uuid;
--> statement-breakpoint
ALTER TABLE "public"."sensors" ADD COLUMN IF NOT EXISTS "input" text;
--> statement-breakpoint
ALTER TABLE "public"."sensors" DROP CONSTRAINT IF EXISTS "sensors_meter_same_org_fk";
--> statement-breakpoint
ALTER TABLE "public"."sensors" ADD CONSTRAINT "sensors_meter_same_org_fk" FOREIGN KEY ("organization_id","meter_id") REFERENCES "public"."assets"("organization_id","id") ON DELETE SET NULL ("meter_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sensors_meter_idx" ON "public"."sensors" ("meter_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sensors_asset_idx" ON "public"."sensors" ("asset_id");
--> statement-breakpoint
-- What a sensor measured where: time ranges, never overwritten (like device_installations, D86). Kept by the trigger
-- below on every change of sensors.asset_id / meter_id; who and why from zc8.install_by / zc8.install_note.
CREATE TABLE IF NOT EXISTS "public"."sensor_attributions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL,
	"sensor_id" uuid NOT NULL,
	"point_id" uuid,
	"point_name" text,
	"meter_id" uuid,
	"attributed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"attributed_by" uuid,
	"note" text,
	CONSTRAINT "sensor_attributions_range" CHECK ("removed_at" IS NULL OR "removed_at" >= "attributed_at")
);
--> statement-breakpoint
ALTER TABLE "public"."sensor_attributions" DROP CONSTRAINT IF EXISTS "sensor_attributions_org_fk";
--> statement-breakpoint
ALTER TABLE "public"."sensor_attributions" ADD CONSTRAINT "sensor_attributions_org_fk" FOREIGN KEY ("organization_id") REFERENCES "auth"."organization"("id") ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE "public"."sensor_attributions" DROP CONSTRAINT IF EXISTS "sensor_attributions_sensor_fk";
--> statement-breakpoint
ALTER TABLE "public"."sensor_attributions" ADD CONSTRAINT "sensor_attributions_sensor_fk" FOREIGN KEY ("organization_id","sensor_id") REFERENCES "public"."sensors"("organization_id","id") ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE "public"."sensor_attributions" DROP CONSTRAINT IF EXISTS "sensor_attributions_point_fk";
--> statement-breakpoint
ALTER TABLE "public"."sensor_attributions" ADD CONSTRAINT "sensor_attributions_point_fk" FOREIGN KEY ("point_id") REFERENCES "public"."assets"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "public"."sensor_attributions" DROP CONSTRAINT IF EXISTS "sensor_attributions_meter_fk";
--> statement-breakpoint
ALTER TABLE "public"."sensor_attributions" ADD CONSTRAINT "sensor_attributions_meter_fk" FOREIGN KEY ("meter_id") REFERENCES "public"."assets"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "public"."sensor_attributions" DROP CONSTRAINT IF EXISTS "sensor_attributions_by_fk";
--> statement-breakpoint
ALTER TABLE "public"."sensor_attributions" ADD CONSTRAINT "sensor_attributions_by_fk" FOREIGN KEY ("attributed_by") REFERENCES "auth"."user"("id") ON DELETE set null;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sensor_attributions_open_key" ON "public"."sensor_attributions" ("sensor_id") WHERE "removed_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sensor_attributions_point_idx" ON "public"."sensor_attributions" ("point_id", "attributed_at");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."zc8_sensor_attribution"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  who uuid := nullif(current_setting('zc8.install_by', true), '')::uuid;
  why text := nullif(current_setting('zc8.install_note', true), '');
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.asset_id IS NOT DISTINCT FROM OLD.asset_id AND NEW.meter_id IS NOT DISTINCT FROM OLD.meter_id THEN
    RETURN NEW;
  END IF;
  UPDATE public.sensor_attributions SET removed_at = now() WHERE sensor_id = NEW.id AND removed_at IS NULL;
  IF NEW.asset_id IS NOT NULL OR NEW.meter_id IS NOT NULL THEN
    INSERT INTO public.sensor_attributions (organization_id, sensor_id, point_id, point_name, meter_id, attributed_by, note)
    VALUES (NEW.organization_id, NEW.id, NEW.asset_id, (SELECT asset_name FROM public.assets WHERE id = NEW.asset_id), NEW.meter_id, who, why);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "sensors_attribution_history" ON "public"."sensors";
--> statement-breakpoint
CREATE TRIGGER "sensors_attribution_history" AFTER INSERT OR UPDATE OF "asset_id", "meter_id" ON "public"."sensors"
  FOR EACH ROW EXECUTE FUNCTION "public"."zc8_sensor_attribution"();
--> statement-breakpoint
INSERT INTO "public"."sensor_attributions" ("organization_id", "sensor_id", "point_id", "point_name", "attributed_at", "note")
SELECT s."organization_id", s."id", s."asset_id", a."asset_name", s."created_at", 'attributed before attribution history began'
FROM "public"."sensors" s JOIN "public"."assets" a ON a."id" = s."asset_id"
WHERE NOT EXISTS (SELECT 1 FROM "public"."sensor_attributions" x WHERE x."sensor_id" = s."id" AND x."removed_at" IS NULL);
--> statement-breakpoint
-- A model's ports (D128): built in (the device measures by itself -- the default, no row needed), pulse, analog,
-- digital, rs485, can. A sensor whose type is listed on an input comes through it and is attributed through the meter
-- wired to it. Filled only from the decoders, the meter profiles and the vendors' manuals, never guessed.
CREATE TABLE IF NOT EXISTS "public"."device_model_inputs" (
	"model_code" text NOT NULL,
	"input" text NOT NULL,
	"kind" text NOT NULL,
	"sensor_types" text[] DEFAULT '{}' NOT NULL,
	"note" text,
	CONSTRAINT "device_model_inputs_pk" PRIMARY KEY ("model_code", "input"),
	CONSTRAINT "device_model_inputs_kind" CHECK ("kind" IN ('pulse', 'analog', 'digital', 'rs485', 'can'))
);
--> statement-breakpoint
ALTER TABLE "public"."device_model_inputs" DROP CONSTRAINT IF EXISTS "device_model_inputs_model_fk";
--> statement-breakpoint
ALTER TABLE "public"."device_model_inputs" ADD CONSTRAINT "device_model_inputs_model_fk" FOREIGN KEY ("model_code") REFERENCES "public"."device_models"("code") ON UPDATE cascade ON DELETE cascade;
--> statement-breakpoint
-- from the decoders (packages/go-parse): what each of these models emits through an input
INSERT INTO "public"."device_model_inputs" ("model_code", "input", "kind", "sensor_types", "note")
SELECT v.model, v.input, v.kind, v.types, v.note
FROM (VALUES
  ('em300_di', 'pulse', 'pulse', ARRAY['pulse_count', 'water_flow'], 'EM300-DI: the pulse input (counter, or water volume in water mode)'),
  ('lnv3_svc', 'pulse', 'pulse', ARRAY['pulse_count'], 'the hydrometer pulse input'),
  ('uc511', 'pulse', 'pulse', ARRAY['pulse_count'], 'UC511: the pulse input'),
  ('nit21li_emw104', 'c1', 'pulse', ARRAY['c1_count'], 'counter input C1'),
  ('nit21li_emw104', 'c2', 'pulse', ARRAY['c2_count'], 'counter input C2'),
  ('dtl200', 'analog', 'analog', ARRAY['current_loop', 'voltage_input'], 'the probe input (4-20 mA / voltage); water_level is computed by the device'),
  ('uc100', 'rs485', 'rs485', ARRAY[]::text[], 'RS-485 meters: their sensors come from the meter profiles (D109)')
) AS v(model, input, kind, types, note)
WHERE EXISTS (SELECT 1 FROM "public"."device_models" m WHERE m."code" = v.model)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Today's records into the new categories (types from @zc8/types EQUIPMENT_TYPES, D126): structures -> installation
-- points, instruments -> meters, vehicles -> vehicles. Valves, pumps and the rest stay equipment.
-- parents first (a panel can stand in a tank that becomes an installation point too); one left in something else stays
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT a."id" FROM "public"."assets" a
           WHERE a."category" = 'equipment' AND a."asset_type" IN ('electrical_panel', 'transformer', 'generator', 'ups', 'water_tank', 'cistern', 'gas_regulator', 'silo')
           ORDER BY cardinality(a."ancestors") LOOP
    IF NOT EXISTS (SELECT 1 FROM "public"."assets" c JOIN "public"."assets" p ON p."id" = c."parent_asset_id" WHERE c."id" = r."id" AND p."category" NOT IN ('place', 'installation')) THEN
      UPDATE "public"."assets" SET "category" = 'installation' WHERE "id" = r."id";
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
UPDATE "public"."assets" SET "category" = 'meter'
WHERE "category" = 'equipment' AND "asset_type" IN ('energy_meter', 'current_meter', 'hydrometer', 'gas_meter', 'flow_meter', 'level_sensor', 'pressure_sensor')
  AND ("parent_asset_id" IS NULL OR EXISTS (SELECT 1 FROM "public"."assets" p WHERE p."id" = "assets"."parent_asset_id" AND p."category" IN ('place', 'point', 'installation')));
--> statement-breakpoint
UPDATE "public"."assets" SET "category" = 'vehicle', "mobile" = true
WHERE "category" = 'equipment' AND "asset_type" = 'vehicle'
  AND ("parent_asset_id" IS NULL OR EXISTS (SELECT 1 FROM "public"."assets" p WHERE p."id" = "assets"."parent_asset_id" AND p."category" = 'place'));
