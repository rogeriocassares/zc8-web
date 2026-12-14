-- D101: app ids "manufacturing" -> "production", "kiosk" -> "kiosks", "irrigation" -> "agro" (Irrigation is now the
-- Agro app's first module). Installs, team grants, plans' app lists and the apps sent to sites are renamed in place;
-- the database schemas (manufacturing, kiosk, irrigation) keep their names.
UPDATE "projects"."org_apps" SET "app_slug" = CASE "app_slug" WHEN 'manufacturing' THEN 'production' WHEN 'kiosk' THEN 'kiosks' WHEN 'irrigation' THEN 'agro' END
WHERE "app_slug" IN ('manufacturing', 'kiosk', 'irrigation');
--> statement-breakpoint
UPDATE "projects"."team_apps" SET "app_slug" = CASE "app_slug" WHEN 'manufacturing' THEN 'production' WHEN 'kiosk' THEN 'kiosks' WHEN 'irrigation' THEN 'agro' END
WHERE "app_slug" IN ('manufacturing', 'kiosk', 'irrigation');
--> statement-breakpoint
UPDATE "billing"."plans" SET "included_apps" = (
  SELECT jsonb_agg(CASE x WHEN 'manufacturing' THEN 'production' WHEN 'kiosk' THEN 'kiosks' WHEN 'irrigation' THEN 'agro' ELSE x END ORDER BY o)
  FROM jsonb_array_elements_text("included_apps") WITH ORDINALITY AS e(x, o)
) WHERE "included_apps" ?| ARRAY['manufacturing', 'kiosk', 'irrigation'];
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('sites.sites') IS NOT NULL THEN
    UPDATE "sites"."sites" SET "apps" = (
      SELECT coalesce(jsonb_agg(CASE x WHEN 'manufacturing' THEN 'production' WHEN 'kiosk' THEN 'kiosks' WHEN 'irrigation' THEN 'agro' ELSE x END ORDER BY o), '[]'::jsonb)
      FROM jsonb_array_elements_text("apps") WITH ORDINALITY AS e(x, o)
    ) WHERE "apps" ?| ARRAY['manufacturing', 'kiosk', 'irrigation'];
  END IF;
END $$;
