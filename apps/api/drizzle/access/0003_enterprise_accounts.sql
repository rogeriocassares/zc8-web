-- D118: enterprise accounts above organizations, and Entra group mapping.
--   enterprise_accounts   a company or institution on an Enterprise contract; home_org = the org whose sign-in provider
--                         (auth.sso_provider, with its verified domains) signs in the whole account
--   enterprise_orgs       its organizations (an org belongs to at most one account)
--   enterprise_admins     who manages the account; they are made admins of every org of the account
--   sso_group_mappings    an identity-provider group (Entra: the group's object id) -> an org (any org of the account, or
--                         the provider's own org), optionally a team, and a role; applied at every SSO sign-in
--   sso_managed_members   the memberships a mapping created, so leaving the group removes exactly those (never one
--                         added by hand)
-- Platform-level (cross-org) tables: owner-only, the tenant role can't read them (scripts/apply-rls.ts OWNER_ONLY).
CREATE TABLE "access"."enterprise_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"home_org_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "access"."enterprise_orgs" (
	"account_id" uuid NOT NULL,
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "access"."enterprise_admins" (
	"account_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text DEFAULT 'admin' NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "enterprise_admins_pk" PRIMARY KEY ("account_id", "user_id"),
	CONSTRAINT "enterprise_admins_role_check" CHECK ("role" in ('owner', 'admin'))
);
--> statement-breakpoint
CREATE TABLE "access"."sso_group_mappings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"source_org_id" uuid NOT NULL,
	"group_id" text NOT NULL,
	"label" text,
	"target_org_id" uuid NOT NULL,
	"team_id" uuid,
	"role" text DEFAULT 'member' NOT NULL,
	"team_role" text DEFAULT 'member' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sso_group_mappings_role_check" CHECK ("role" in ('member', 'admin')),
	CONSTRAINT "sso_group_mappings_team_role_check" CHECK ("team_role" in ('member', 'lead'))
);
--> statement-breakpoint
CREATE TABLE "access"."sso_managed_members" (
	"user_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"team_id" uuid,
	"mapping_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "access"."enterprise_accounts" ADD CONSTRAINT "enterprise_accounts_home_org_fk" FOREIGN KEY ("home_org_id") REFERENCES "auth"."organization"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."enterprise_accounts" ADD CONSTRAINT "enterprise_accounts_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."enterprise_orgs" ADD CONSTRAINT "enterprise_orgs_account_fk" FOREIGN KEY ("account_id") REFERENCES "access"."enterprise_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."enterprise_orgs" ADD CONSTRAINT "enterprise_orgs_org_fk" FOREIGN KEY ("organization_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."enterprise_admins" ADD CONSTRAINT "enterprise_admins_account_fk" FOREIGN KEY ("account_id") REFERENCES "access"."enterprise_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."enterprise_admins" ADD CONSTRAINT "enterprise_admins_user_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."sso_group_mappings" ADD CONSTRAINT "sso_group_mappings_source_fk" FOREIGN KEY ("source_org_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."sso_group_mappings" ADD CONSTRAINT "sso_group_mappings_target_fk" FOREIGN KEY ("target_org_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."sso_group_mappings" ADD CONSTRAINT "sso_group_mappings_team_fk" FOREIGN KEY ("team_id") REFERENCES "auth"."team"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."sso_managed_members" ADD CONSTRAINT "sso_managed_members_user_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."sso_managed_members" ADD CONSTRAINT "sso_managed_members_mapping_fk" FOREIGN KEY ("mapping_id") REFERENCES "access"."sso_group_mappings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sso_group_mappings_unique" ON "access"."sso_group_mappings" USING btree ("source_org_id", "group_id", "target_org_id", coalesce("team_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE UNIQUE INDEX "sso_managed_members_unique" ON "access"."sso_managed_members" USING btree ("user_id", "organization_id", coalesce("team_id", '00000000-0000-0000-0000-000000000000'::uuid), "mapping_id");--> statement-breakpoint
CREATE INDEX "enterprise_orgs_account_idx" ON "access"."enterprise_orgs" USING btree ("account_id");
