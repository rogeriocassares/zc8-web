-- D120: sign-in at a site through the central platform (OIDC). On the platform: the site's own address (its
-- redirect URI) and the OIDC client made for it. At the site: who the platform sent (central_people: their
-- memberships here are the platform's to change) and every local sign-in (break_glass), reported by the zc-agent.
ALTER TABLE "sites"."sites" ADD COLUMN "public_url" text;--> statement-breakpoint
ALTER TABLE "sites"."sites" ADD COLUMN "oidc_client_id" text;--> statement-breakpoint
CREATE TABLE "sites"."central_people" (
	"user_id" uuid PRIMARY KEY NOT NULL REFERENCES "auth"."user"("id") ON DELETE cascade,
	"organization_id" uuid NOT NULL REFERENCES "auth"."organization"("id") ON DELETE cascade,
	"role" text NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "sites"."break_glass" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid REFERENCES "auth"."user"("id") ON DELETE set null,
	"email" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip" text,
	"reported_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX "break_glass_unreported_idx" ON "sites"."break_glass" ("at") WHERE "reported_at" IS NULL;
