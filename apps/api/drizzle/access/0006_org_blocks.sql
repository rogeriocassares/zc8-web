-- D124 step 6: an organization (or workspace) decides who may be in it.
--   org_blocks  people kept out: an account and/or an address. Every way in refuses them (invitation, domain join, SSO
--               auto-join, group mapping, customer, owner) and blocking ends a current membership at once.
--   org_join    who may join AUTOMATICALLY (domain join, SSO auto-join): "anyone" of the verified domains, or only
--               "listed" addresses. Invitations and group mappings are explicit choices and don't need the list.
CREATE TABLE IF NOT EXISTS "access"."org_blocks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "auth"."organization"("id") ON DELETE cascade,
	"user_id" uuid REFERENCES "auth"."user"("id") ON DELETE cascade,
	"email" text NOT NULL,
	"reason" text,
	"created_by" uuid REFERENCES "auth"."user"("id") ON DELETE set null,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "org_blocks_email" ON "access"."org_blocks" ("organization_id", "email");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "access"."org_join" (
	"organization_id" uuid PRIMARY KEY NOT NULL REFERENCES "auth"."organization"("id") ON DELETE cascade,
	"rule" text DEFAULT 'anyone' NOT NULL,
	"allow" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
