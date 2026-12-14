-- D103: app id "buildings" (Smart Buildings) -> "places" (Places): the place tree is sites, buildings, floors, rooms and
-- outdoor areas, not only buildings. Installs (with their config: audience), team grants (manager teams), plans' app
-- lists and the apps sent to sites are renamed in place; the database schema "buildings" keeps its name.
UPDATE "projects"."org_apps" SET "app_slug" = 'places' WHERE "app_slug" = 'buildings';
--> statement-breakpoint
UPDATE "projects"."team_apps" SET "app_slug" = 'places' WHERE "app_slug" = 'buildings';
--> statement-breakpoint
UPDATE "billing"."plans" SET "included_apps" = (
  SELECT jsonb_agg(CASE x WHEN 'buildings' THEN 'places' ELSE x END ORDER BY o)
  FROM jsonb_array_elements_text("included_apps") WITH ORDINALITY AS e(x, o)
) WHERE "included_apps" ? 'buildings';
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('sites.sites') IS NOT NULL THEN
    UPDATE "sites"."sites" SET "apps" = (
      SELECT coalesce(jsonb_agg(CASE x WHEN 'buildings' THEN 'places' ELSE x END ORDER BY o), '[]'::jsonb)
      FROM jsonb_array_elements_text("apps") WITH ORDINALITY AS e(x, o)
    ) WHERE "apps" ? 'buildings';
  END IF;
END $$;
