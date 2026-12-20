-- D128/D129: which things get an Inventory item. Equipment, meters and vehicles are property; a supply point (a panel,
-- a tank, a water entrance) gets none -- one that already has an item (it was equipment before D128) keeps it in step.
-- Here, not in the registry migrations: on a fresh install the inventory schema exists only after this folder's
-- earlier migrations (0007 made this trigger function).
CREATE OR REPLACE FUNCTION "inventory"."zc8_equipment_item"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, inventory, public AS $$
DECLARE
  who uuid := nullif(current_setting('zc8.place_by', true), '')::uuid;
  why text := nullif(current_setting('zc8.place_note', true), '');
  it record;
  st text;
BEGIN
  IF NEW.category IS NULL OR NEW.category NOT IN ('equipment', 'meter', 'vehicle', 'supply') THEN RETURN NEW; END IF;
  SELECT id, status, asset_id, name INTO it FROM inventory.items WHERE equipment_id = NEW.id;
  IF it.id IS NULL THEN
    IF NEW.category = 'supply' THEN RETURN NEW; END IF;
    st := CASE WHEN NEW.parent_asset_id IS NULL THEN 'in_stock' ELSE 'installed' END;
    INSERT INTO inventory.items (organization_id, team_id, code, name, category, status, equipment_id, asset_id, created_by)
    VALUES (NEW.organization_id, NEW.team_id, inventory.zc8_next_code(NEW.organization_id), NEW.asset_name,
            coalesce(NEW.asset_type, NEW.category), st, NEW.id, NEW.parent_asset_id, who)
    RETURNING id INTO it;
    INSERT INTO inventory.movements (organization_id, item_id, kind, to_status, note, by_user_id)
    VALUES (NEW.organization_id, it.id, 'created', st, 'from its asset', who);
    RETURN NEW;
  END IF;
  IF NEW.asset_name IS DISTINCT FROM it.name THEN
    UPDATE inventory.items SET name = NEW.asset_name, updated_at = now() WHERE id = it.id;
  END IF;
  IF NEW.parent_asset_id IS DISTINCT FROM it.asset_id THEN
    st := CASE WHEN NEW.parent_asset_id IS NOT NULL THEN 'installed' WHEN it.status = 'installed' THEN 'in_stock' ELSE it.status END;
    UPDATE inventory.items SET asset_id = NEW.parent_asset_id, status = st, updated_at = now() WHERE id = it.id;
    INSERT INTO inventory.movements (organization_id, item_id, kind, from_status, to_status, note, by_user_id)
    VALUES (NEW.organization_id, it.id, 'move', it.status, st, coalesce(why, CASE WHEN NEW.parent_asset_id IS NULL THEN 'taken from its place' ELSE 'placed' END), who);
  END IF;
  RETURN NEW;
END $$;
