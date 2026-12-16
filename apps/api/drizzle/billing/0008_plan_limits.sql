-- D124: plan limits on everything that can grow without end (places, inventory items, kiosk dashboards, alert rules,
-- camera streams) and customers (Enterprise only); the four plans as decided 2026-12-15 -- Free and Pro are a
-- "workspace" (Free: home / trial, 2 teams; Pro: one company, 1 per person, many teams), Education and Enterprise an
-- "organization" (a verified domain, SSO). -1 = no limit. Written for an empty database too (upsert of all four).
ALTER TABLE "billing"."plans" ADD COLUMN IF NOT EXISTS "max_places" integer DEFAULT -1 NOT NULL;--> statement-breakpoint
ALTER TABLE "billing"."plans" ADD COLUMN IF NOT EXISTS "max_items" integer DEFAULT -1 NOT NULL;--> statement-breakpoint
ALTER TABLE "billing"."plans" ADD COLUMN IF NOT EXISTS "max_dashboards" integer DEFAULT -1 NOT NULL;--> statement-breakpoint
ALTER TABLE "billing"."plans" ADD COLUMN IF NOT EXISTS "max_alert_rules" integer DEFAULT -1 NOT NULL;--> statement-breakpoint
ALTER TABLE "billing"."plans" ADD COLUMN IF NOT EXISTS "max_streams" integer DEFAULT -1 NOT NULL;--> statement-breakpoint
ALTER TABLE "billing"."plans" ADD COLUMN IF NOT EXISTS "max_customers" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
INSERT INTO "billing"."plans" ("code", "name", "max_teams", "max_members", "max_devices", "max_device_groups", "max_players", "max_domains",
  "max_places", "max_items", "max_dashboards", "max_alert_rules", "max_streams", "max_customers", "max_per_owner",
  "sso", "white_label", "sites", "self_service", "included_apps") VALUES
  ('free', 'Free', 2, 5, 10, 2, 0, 0, 20, 100, 3, 10, 0, 0, 1, false, false, false, false,
    '["devices","live","maps","alerts","reports","energy","water","flows","ev","places"]'::jsonb),
  ('pro', 'Pro', 20, 50, 500, 50, 5, 3, 1000, 10000, 50, 200, 10, 0, 1, false, false, false, true,
    '["devices","live","maps","alerts","reports","energy","water","flows","ev","places","inventory","facilities","query","analysis","industry","agro","kiosks","tvs","drones"]'::jsonb),
  ('education', 'Education', -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, 0, 1, true, true, false, false,
    '["devices","live","maps","alerts","reports","energy","water","flows","ev","places","inventory","facilities","query","analysis","industry","agro","kiosks","tvs","drones","safety","weblab","testbench","telemetry","race"]'::jsonb),
  ('enterprise', 'Enterprise', -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, 5000, -1, true, true, true, false, NULL)
ON CONFLICT ("code") DO UPDATE SET
  "max_teams" = EXCLUDED."max_teams", "max_members" = EXCLUDED."max_members", "max_devices" = EXCLUDED."max_devices",
  "max_device_groups" = EXCLUDED."max_device_groups", "max_players" = EXCLUDED."max_players", "max_domains" = EXCLUDED."max_domains",
  "max_places" = EXCLUDED."max_places", "max_items" = EXCLUDED."max_items", "max_dashboards" = EXCLUDED."max_dashboards",
  "max_alert_rules" = EXCLUDED."max_alert_rules", "max_streams" = EXCLUDED."max_streams", "max_customers" = EXCLUDED."max_customers",
  "max_per_owner" = EXCLUDED."max_per_owner", "sso" = EXCLUDED."sso", "white_label" = EXCLUDED."white_label", "sites" = EXCLUDED."sites",
  "self_service" = EXCLUDED."self_service", "included_apps" = EXCLUDED."included_apps";
