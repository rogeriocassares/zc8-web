-- D124 step 2: an organization's email domains. Education and Enterprise always have one (taken from the requester's
-- address, set by a platform admin). From approval nobody else of that domain (or under it) creates a workspace or an
-- organization; once DNS-verified (TXT _zc8-verify.{domain} = "zc8-verify={token}") its people join at sign-in with
-- join_role. domain_joins remembers who joined that way: someone an admin removed isn't added back.
CREATE TABLE IF NOT EXISTS "access"."org_email_domains" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "auth"."organization"("id") ON DELETE cascade,
	"domain" text NOT NULL,
	"join_role" text DEFAULT 'member' NOT NULL,
	"verification_token" text NOT NULL,
	"verified_at" timestamp with time zone,
	"last_check_error" text,
	"created_by" uuid REFERENCES "auth"."user"("id") ON DELETE set null,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "org_email_domains_domain" ON "access"."org_email_domains" ("domain");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "org_email_domains_org" ON "access"."org_email_domains" ("organization_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "access"."domain_joins" (
	"organization_id" uuid NOT NULL REFERENCES "auth"."organization"("id") ON DELETE cascade,
	"user_id" uuid NOT NULL REFERENCES "auth"."user"("id") ON DELETE cascade,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("organization_id", "user_id")
);
--> statement-breakpoint
ALTER TABLE "projects"."org_requests" ADD COLUMN IF NOT EXISTS "domain" text;
