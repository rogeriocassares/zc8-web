-- D122: a second factor (better-auth twoFactor: authenticator app + backup codes) for anyone; required for the
-- platform admin's powers. session.second_factor_at = when this session last proved it (sign-in or step-up).
ALTER TABLE "auth"."user" ADD COLUMN IF NOT EXISTS "two_factor_enabled" boolean DEFAULT false;
--> statement-breakpoint
ALTER TABLE "auth"."session" ADD COLUMN IF NOT EXISTS "second_factor_at" timestamp with time zone;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "auth"."two_factor" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"user_id" uuid NOT NULL REFERENCES "auth"."user"("id") ON DELETE cascade,
	"verified" boolean DEFAULT true,
	"failed_verification_count" integer DEFAULT 0,
	"locked_until" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "two_factor_user_idx" ON "auth"."two_factor" ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "two_factor_secret_idx" ON "auth"."two_factor" ("secret");
--> statement-breakpoint
-- the devices a platform admin has proved a second factor from (a new one mails every admin)
CREATE TABLE IF NOT EXISTS "auth"."admin_devices" (
	"user_id" uuid NOT NULL REFERENCES "auth"."user"("id") ON DELETE cascade,
	"device" text NOT NULL,
	"first_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_ip" text,
	PRIMARY KEY ("user_id", "device")
);
