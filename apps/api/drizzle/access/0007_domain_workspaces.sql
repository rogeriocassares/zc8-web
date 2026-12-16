-- D124: people of an organization's domain may ask for their own personal Free workspace (to try their own devices),
-- unless the organization turns it off. Nothing else: no other workspace or organization, no plan requests.
ALTER TABLE "access"."org_email_domains" ADD COLUMN IF NOT EXISTS "personal_workspaces" boolean DEFAULT true NOT NULL;
