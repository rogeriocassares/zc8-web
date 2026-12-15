-- D118: organization SSO and domain verification are a plan feature (Education, Enterprise); how many orgs of a plan one
-- person may own (Free: 1 -- the personal workspace; Education: 1 -- one org per institution; -1 = no cap); the
-- Education plan itself. Inserted here so an empty database gets it too (scripts/seed-auth.ts adds free/pro/enterprise).
ALTER TABLE "billing"."plans" ADD COLUMN "sso" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "billing"."plans" ADD COLUMN "max_per_owner" integer DEFAULT -1 NOT NULL;--> statement-breakpoint
UPDATE "billing"."plans" SET "sso" = true WHERE "code" = 'enterprise';--> statement-breakpoint
UPDATE "billing"."plans" SET "max_per_owner" = 1 WHERE "code" = 'free';--> statement-breakpoint
INSERT INTO "billing"."plans" ("code", "name", "sso", "white_label", "max_per_owner") VALUES ('education', 'Education', true, true, 1) ON CONFLICT ("code") DO NOTHING;
