-- D129: supply points. The installation point (D128) and the measurement point become ONE node, category `supply`: a
-- spot of a supply network in a place -- an electrical panel, a circuit in it, a water tank, a water entrance, a gas
-- regulator. "Measurement point" is no longer a node but a state: a supply point (or a space) that something measures.
-- Devices are installed at it, meters stand at it, sensors are attributed to it; a panel's circuits are supply points
-- inside it. The supply tree's tables follow the name: point_supply -> supply_links, point_serves -> supply_serves,
-- sensor_attributions.point_* -> supply_*.
ALTER TABLE "public"."assets" DROP CONSTRAINT IF EXISTS "assets_category_check";
--> statement-breakpoint
ALTER TABLE "public"."assets" DROP CONSTRAINT IF EXISTS "assets_measure_check";
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."zc8_asset_tree"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  p record;
BEGIN
  IF NEW.parent_asset_id IS NULL THEN
    NEW.ancestors := '{}';
  ELSE
    SELECT id, category, ancestors INTO p FROM public.assets WHERE id = NEW.parent_asset_id;
    IF p.id = NEW.id OR NEW.id = ANY (p.ancestors) THEN
      RAISE EXCEPTION 'an asset can''t be inside itself' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.category = 'place' AND p.category IS DISTINCT FROM 'place' THEN
      RAISE EXCEPTION 'a place can only be inside another place' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.category = 'supply' AND p.category IS DISTINCT FROM 'place' AND p.category IS DISTINCT FROM 'supply' THEN
      RAISE EXCEPTION 'a supply point is in a place (or in another supply point: a circuit in a panel)' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.category = 'meter' AND p.category IS DISTINCT FROM 'supply' AND p.category IS DISTINCT FROM 'place' THEN
      RAISE EXCEPTION 'a meter stands at a supply point (or is kept in a place)' USING ERRCODE = 'check_violation';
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
-- Placement history of what can move (equipment, meters, vehicles, supply points). A change of category alone is not a move.
CREATE OR REPLACE FUNCTION "public"."zc8_asset_placement"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  who uuid := nullif(current_setting('zc8.place_by', true), '')::uuid;
  why text := nullif(current_setting('zc8.place_note', true), '');
BEGIN
  IF NEW.category IS NULL OR NEW.category NOT IN ('equipment', 'meter', 'vehicle', 'supply') THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.parent_asset_id IS NOT DISTINCT FROM OLD.parent_asset_id AND OLD.category IN ('equipment', 'meter', 'vehicle', 'supply', 'installation', 'point') THEN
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
-- Data: measurement points in a piece of equipment (D127) move to the place the equipment stands in (or stay unplaced);
-- then installation points and measurement points become supply points, parents first.
UPDATE "public"."assets" a SET "parent_asset_id" = (
  SELECT x."id" FROM unnest(a."ancestors") WITH ORDINALITY AS u(id, n) JOIN "public"."assets" x ON x."id" = u.id
  WHERE x."category" = 'place' ORDER BY u.n DESC LIMIT 1)
WHERE a."category" = 'point' AND EXISTS (SELECT 1 FROM "public"."assets" p WHERE p."id" = a."parent_asset_id" AND p."category" NOT IN ('place', 'installation', 'point'));
--> statement-breakpoint
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT "id" FROM "public"."assets" WHERE "category" IN ('installation', 'point') ORDER BY cardinality("ancestors") LOOP
    UPDATE "public"."assets" SET "category" = 'supply' WHERE "id" = r."id";
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE "public"."assets" ADD CONSTRAINT "assets_category_check" CHECK ("category" IS NULL OR "category" IN ('place', 'supply', 'meter', 'vehicle', 'equipment'));
--> statement-breakpoint
-- D127 kept: a supply point that only reports a state (a tank's level) is "condition": never fed, never feeding, never summed.
ALTER TABLE "public"."assets" ADD CONSTRAINT "assets_measure_check" CHECK ("measure" IS NULL OR ("category" = 'supply' AND "measure" IN ('consumption', 'condition')));
--> statement-breakpoint
-- The supply tree's tables
ALTER TABLE "public"."point_supply" RENAME TO "supply_links";
--> statement-breakpoint
ALTER TABLE "public"."supply_links" RENAME COLUMN "point_id" TO "supply_id";
--> statement-breakpoint
ALTER TABLE "public"."supply_links" RENAME CONSTRAINT "point_supply_point_fk" TO "supply_links_supply_fk";
--> statement-breakpoint
ALTER TABLE "public"."supply_links" RENAME CONSTRAINT "point_supply_fed_by_fk" TO "supply_links_fed_by_fk";
--> statement-breakpoint
ALTER INDEX IF EXISTS "public"."point_supply_fed_by_idx" RENAME TO "supply_links_fed_by_idx";
--> statement-breakpoint
ALTER TABLE "public"."supply_links" RENAME CONSTRAINT "point_supply_not_self" TO "supply_links_not_self";
--> statement-breakpoint
ALTER TABLE "public"."supply_links" RENAME CONSTRAINT "point_supply_period" TO "supply_links_period";
--> statement-breakpoint
ALTER TABLE "public"."supply_links" RENAME CONSTRAINT "point_supply_pkey" TO "supply_links_pkey";
--> statement-breakpoint
ALTER INDEX IF EXISTS "public"."point_supply_open_key" RENAME TO "supply_links_open_key";
--> statement-breakpoint
ALTER TABLE "public"."point_serves" RENAME TO "supply_serves";
--> statement-breakpoint
ALTER TABLE "public"."supply_serves" RENAME COLUMN "point_id" TO "supply_id";
--> statement-breakpoint
ALTER TABLE "public"."supply_serves" RENAME CONSTRAINT "point_serves_pkey" TO "supply_serves_pkey";
--> statement-breakpoint
ALTER TABLE "public"."supply_serves" RENAME CONSTRAINT "point_serves_point_fk" TO "supply_serves_supply_fk";
--> statement-breakpoint
ALTER TABLE "public"."supply_serves" RENAME CONSTRAINT "point_serves_place_fk" TO "supply_serves_place_fk";
--> statement-breakpoint
ALTER TABLE "public"."sensor_attributions" RENAME COLUMN "point_id" TO "supply_id";
--> statement-breakpoint
ALTER TABLE "public"."sensor_attributions" RENAME COLUMN "point_name" TO "supply_name";
--> statement-breakpoint
ALTER TABLE "public"."sensor_attributions" RENAME CONSTRAINT "sensor_attributions_point_fk" TO "sensor_attributions_supply_fk";
--> statement-breakpoint
ALTER INDEX IF EXISTS "public"."sensor_attributions_point_idx" RENAME TO "sensor_attributions_supply_idx";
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
    INSERT INTO public.sensor_attributions (organization_id, sensor_id, supply_id, supply_name, meter_id, attributed_by, note)
    VALUES (NEW.organization_id, NEW.id, NEW.asset_id, (SELECT asset_name FROM public.assets WHERE id = NEW.asset_id), NEW.meter_id, who, why);
  END IF;
  RETURN NEW;
END $$;
