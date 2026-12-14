-- D105: app id "production" (D101) -> "industry": Industry -- process lines of a factory, food processing, packing.
-- Installs, team grants, plans' app lists and the apps sent to sites are renamed in place; schema "manufacturing" and
-- the data class "manufacturing" keep their names.
UPDATE "projects"."org_apps" SET "app_slug" = 'industry' WHERE "app_slug" = 'production';
--> statement-breakpoint
UPDATE "projects"."team_apps" SET "app_slug" = 'industry' WHERE "app_slug" = 'production';
--> statement-breakpoint
UPDATE "billing"."plans" SET "included_apps" = (
  SELECT jsonb_agg(CASE x WHEN 'production' THEN 'industry' ELSE x END ORDER BY o)
  FROM jsonb_array_elements_text("included_apps") WITH ORDINALITY AS e(x, o)
) WHERE "included_apps" ? 'production';
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('sites.sites') IS NOT NULL THEN
    UPDATE "sites"."sites" SET "apps" = (
      SELECT coalesce(jsonb_agg(CASE x WHEN 'production' THEN 'industry' ELSE x END ORDER BY o), '[]'::jsonb)
      FROM jsonb_array_elements_text("apps") WITH ORDINALITY AS e(x, o)
    ) WHERE "apps" ? 'production';
  END IF;
END $$;
