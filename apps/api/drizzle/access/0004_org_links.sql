-- D119: organization links -- an org shares its own data with another org or an enterprise account.
--   org_links          the offer (owner org, grantee org or enterprise account, apps, role, personal data, purpose, end)
--                      and its state; audience = who on the grantee side gets it: every member, named people, or an
--                      identity-provider group (as last seen at that person's SSO sign-in, user_idp_groups)
--   org_link_people    the named people of an audience "people"
--   org_link_access    who read what through a link (the owner's access log)
--   user_idp_groups    a person's groups as their provider last stated them (src/login/groups.ts)
-- Cross-org: owner-only (scripts/apply-rls.ts OWNER_ONLY).
CREATE TABLE "access"."org_links" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"owner_org_id" uuid NOT NULL,
	"grantee_org_id" uuid,
	"grantee_account_id" uuid,
	"apps" text[] DEFAULT '{}' NOT NULL,
	"role" text DEFAULT 'viewer' NOT NULL,
	"include_personal" boolean DEFAULT false NOT NULL,
	"purpose" text NOT NULL,
	"ends_at" timestamp with time zone,
	"status" text DEFAULT 'offered' NOT NULL,
	"audience" text DEFAULT 'members' NOT NULL,
	"audience_group" text,
	"offered_by" uuid,
	"decided_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "org_links_role_check" CHECK ("role" in ('viewer', 'operator', 'editor')),
	CONSTRAINT "org_links_status_check" CHECK ("status" in ('offered', 'active', 'declined', 'revoked')),
	CONSTRAINT "org_links_audience_check" CHECK ("audience" in ('members', 'people', 'group')),
	CONSTRAINT "org_links_one_grantee" CHECK (("grantee_org_id" IS NULL) <> ("grantee_account_id" IS NULL)),
	CONSTRAINT "org_links_not_self" CHECK ("grantee_org_id" IS NULL OR "grantee_org_id" <> "owner_org_id")
);
--> statement-breakpoint
CREATE TABLE "access"."org_link_people" (
	"link_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "org_link_people_pk" PRIMARY KEY ("link_id", "user_id")
);
--> statement-breakpoint
CREATE TABLE "access"."org_link_access" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"link_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"method" text NOT NULL,
	"path" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "access"."user_idp_groups" (
	"user_id" uuid NOT NULL,
	"source_org_id" uuid NOT NULL,
	"groups" text[] DEFAULT '{}' NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_idp_groups_pk" PRIMARY KEY ("user_id", "source_org_id")
);
--> statement-breakpoint
ALTER TABLE "access"."org_links" ADD CONSTRAINT "org_links_owner_fk" FOREIGN KEY ("owner_org_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."org_links" ADD CONSTRAINT "org_links_grantee_org_fk" FOREIGN KEY ("grantee_org_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."org_links" ADD CONSTRAINT "org_links_grantee_account_fk" FOREIGN KEY ("grantee_account_id") REFERENCES "access"."enterprise_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."org_link_people" ADD CONSTRAINT "org_link_people_link_fk" FOREIGN KEY ("link_id") REFERENCES "access"."org_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."org_link_people" ADD CONSTRAINT "org_link_people_user_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."org_link_access" ADD CONSTRAINT "org_link_access_link_fk" FOREIGN KEY ("link_id") REFERENCES "access"."org_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."user_idp_groups" ADD CONSTRAINT "user_idp_groups_user_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access"."user_idp_groups" ADD CONSTRAINT "user_idp_groups_org_fk" FOREIGN KEY ("source_org_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "org_links_owner_idx" ON "access"."org_links" USING btree ("owner_org_id");--> statement-breakpoint
CREATE INDEX "org_links_grantee_org_idx" ON "access"."org_links" USING btree ("grantee_org_id");--> statement-breakpoint
CREATE INDEX "org_links_grantee_account_idx" ON "access"."org_links" USING btree ("grantee_account_id");--> statement-breakpoint
CREATE INDEX "org_link_access_link_idx" ON "access"."org_link_access" USING btree ("link_id", "at");
