-- D107: a lab PC is the organization's property -- equipment of type "computer" in Inventory (its item: number, serial,
-- cost, invoice; its placement: the room, with history). buildings.computers keeps what is a PC's own (hostname, OS,
-- software, agent token, in use), now tied to that equipment (asset_id); its room (space_id) follows the equipment's
-- nearest place. A trigger keeps the PC row in step with the equipment, whichever app creates, renames or moves it.
ALTER TABLE "buildings"."computers" ADD COLUMN IF NOT EXISTS "asset_id" uuid;
--> statement-breakpoint
ALTER TABLE "buildings"."computers" ALTER COLUMN "space_id" DROP NOT NULL;
--> statement-breakpoint
-- the room may go (or the PC go back to storage): the PC stays, without a room
ALTER TABLE "buildings"."computers" DROP CONSTRAINT IF EXISTS "computers_space_same_org_fk";
--> statement-breakpoint
ALTER TABLE "buildings"."computers" ADD CONSTRAINT "computers_space_same_org_fk" FOREIGN KEY ("organization_id","space_id") REFERENCES "public"."assets"("organization_id","id") ON DELETE SET NULL ("space_id");
--> statement-breakpoint
ALTER TABLE "buildings"."computers" DROP CONSTRAINT IF EXISTS "computers_asset_same_org_fk";
--> statement-breakpoint
ALTER TABLE "buildings"."computers" ADD CONSTRAINT "computers_asset_same_org_fk" FOREIGN KEY ("organization_id","asset_id") REFERENCES "public"."assets"("organization_id","id") ON DELETE CASCADE;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "computers_asset_key" ON "buildings"."computers" ("asset_id");
--> statement-breakpoint
-- the nearest place at or above an asset (a PC in a rack in a room -> the room)
CREATE OR REPLACE FUNCTION "buildings"."zc8_nearest_place"(start uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  WITH RECURSIVE up AS (
    SELECT a.id, a.parent_asset_id, a.category, 0 AS depth FROM public.assets a WHERE a.id = start
    UNION ALL
    SELECT p.id, p.parent_asset_id, p.category, up.depth + 1 FROM public.assets p JOIN up ON p.id = up.parent_asset_id WHERE up.depth < 20
  )
  SELECT id FROM up WHERE category = 'place' ORDER BY depth LIMIT 1
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "buildings"."zc8_computer_equipment"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, buildings, public AS $$
BEGIN
  IF current_setting('zc8.computer_sync', true) = 'off' THEN RETURN NEW; END IF;
  IF NEW.category IS DISTINCT FROM 'equipment' OR NEW.asset_type IS DISTINCT FROM 'computer' THEN RETURN NEW; END IF;
  INSERT INTO buildings.computers (organization_id, asset_id, name, space_id)
  VALUES (NEW.organization_id, NEW.id, NEW.asset_name, CASE WHEN NEW.parent_asset_id IS NULL THEN NULL ELSE buildings.zc8_nearest_place(NEW.parent_asset_id) END)
  ON CONFLICT (asset_id) DO UPDATE SET name = EXCLUDED.name, space_id = EXCLUDED.space_id, updated_at = now();
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "assets_computer_sync" ON "public"."assets";
--> statement-breakpoint
CREATE TRIGGER "assets_computer_sync" AFTER INSERT OR UPDATE OF "asset_name", "parent_asset_id", "asset_type", "category" ON "public"."assets"
FOR EACH ROW EXECUTE FUNCTION "buildings"."zc8_computer_equipment"();
--> statement-breakpoint
-- existing PCs: each becomes equipment with the PC's own id (agent tokens, software, history keep pointing at it),
-- standing in its room; the inventory trigger gives each an item
DO $$
BEGIN
  PERFORM set_config('zc8.computer_sync', 'off', true);
  PERFORM set_config('zc8.place_note', 'lab PC moved into Inventory (D107)', true);
  INSERT INTO public.assets (id, organization_id, asset_name, asset_slug, asset_type, category, parent_asset_id)
  SELECT c.id, c.organization_id, c.name, 'pc-' || replace(c.id::text, '-', ''), 'computer', 'equipment', c.space_id
  FROM buildings.computers c WHERE c.asset_id IS NULL
  ON CONFLICT DO NOTHING;
  UPDATE buildings.computers SET asset_id = id WHERE asset_id IS NULL AND EXISTS (SELECT 1 FROM public.assets a WHERE a.id = computers.id);
  PERFORM set_config('zc8.computer_sync', 'on', true);
END $$;
