-- D120: the central platform as its sites' identity provider (better-auth jwt + @better-auth/oauth-provider).
CREATE TABLE "auth"."jwks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"public_key" text NOT NULL,
	"private_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"alg" text,
	"crv" text
);
--> statement-breakpoint
CREATE TABLE "auth"."oauth_client" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"client_id" text NOT NULL,
	"client_secret" text,
	"client_discovery_id" text,
	"disabled" boolean DEFAULT false,
	"skip_consent" boolean,
	"enable_end_session" boolean,
	"subject_type" text,
	"scopes" text[],
	"client_credentials_scopes" text[] DEFAULT '{}'::text[],
	"user_id" uuid REFERENCES "auth"."user"("id") ON DELETE set null,
	"created_at" timestamp with time zone,
	"updated_at" timestamp with time zone,
	"name" text,
	"uri" text,
	"icon" text,
	"contacts" text[],
	"tos" text,
	"policy" text,
	"software_id" text,
	"software_version" text,
	"software_statement" text,
	"redirect_uris" text[] NOT NULL,
	"post_logout_redirect_uris" text[],
	"backchannel_logout_uri" text,
	"backchannel_logout_session_required" boolean,
	"token_endpoint_auth_method" text,
	"application_type" text,
	"jwks" text,
	"jwks_uri" text,
	"grant_types" text[],
	"response_types" text[],
	"require_pkce" boolean,
	"dpop_bound_access_tokens" boolean DEFAULT false,
	"reference_id" text,
	"metadata" jsonb,
	CONSTRAINT "oauth_client_client_id_unique" UNIQUE("client_id")
);
--> statement-breakpoint
CREATE INDEX "oauth_client_user_idx" ON "auth"."oauth_client" USING btree ("user_id");
--> statement-breakpoint
CREATE TABLE "auth"."oauth_refresh_token" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"token" text NOT NULL,
	"client_id" text NOT NULL REFERENCES "auth"."oauth_client"("client_id") ON DELETE cascade,
	"session_id" uuid REFERENCES "auth"."session"("id") ON DELETE set null,
	"user_id" uuid NOT NULL REFERENCES "auth"."user"("id") ON DELETE cascade,
	"reference_id" text,
	"authorization_code_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked" timestamp with time zone,
	"rotated_at" timestamp with time zone,
	"rotation_replay_response" text,
	"rotation_replay_expires_at" timestamp with time zone,
	"auth_time" timestamp with time zone,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL,
	CONSTRAINT "oauth_refresh_token_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE INDEX "oauth_refresh_token_client_idx" ON "auth"."oauth_refresh_token" USING btree ("client_id");
--> statement-breakpoint
CREATE INDEX "oauth_refresh_token_session_idx" ON "auth"."oauth_refresh_token" USING btree ("session_id");
--> statement-breakpoint
CREATE INDEX "oauth_refresh_token_user_idx" ON "auth"."oauth_refresh_token" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX "oauth_refresh_token_code_idx" ON "auth"."oauth_refresh_token" USING btree ("authorization_code_id");
--> statement-breakpoint
CREATE TABLE "auth"."oauth_access_token" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"token" text,
	"client_id" text NOT NULL REFERENCES "auth"."oauth_client"("client_id") ON DELETE cascade,
	"session_id" uuid REFERENCES "auth"."session"("id") ON DELETE set null,
	"user_id" uuid REFERENCES "auth"."user"("id") ON DELETE cascade,
	"reference_id" text,
	"authorization_code_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"refresh_id" uuid REFERENCES "auth"."oauth_refresh_token"("id") ON DELETE cascade,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked" timestamp with time zone,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL,
	CONSTRAINT "oauth_access_token_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE INDEX "oauth_access_token_client_idx" ON "auth"."oauth_access_token" USING btree ("client_id");
--> statement-breakpoint
CREATE INDEX "oauth_access_token_session_idx" ON "auth"."oauth_access_token" USING btree ("session_id");
--> statement-breakpoint
CREATE INDEX "oauth_access_token_user_idx" ON "auth"."oauth_access_token" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX "oauth_access_token_code_idx" ON "auth"."oauth_access_token" USING btree ("authorization_code_id");
--> statement-breakpoint
CREATE INDEX "oauth_access_token_refresh_idx" ON "auth"."oauth_access_token" USING btree ("refresh_id");
--> statement-breakpoint
CREATE TABLE "auth"."oauth_consent" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"client_id" text NOT NULL REFERENCES "auth"."oauth_client"("client_id") ON DELETE cascade,
	"user_id" uuid REFERENCES "auth"."user"("id") ON DELETE cascade,
	"reference_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"scopes" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "oauth_consent_client_idx" ON "auth"."oauth_consent" USING btree ("client_id");
--> statement-breakpoint
CREATE INDEX "oauth_consent_user_idx" ON "auth"."oauth_consent" USING btree ("user_id");
--> statement-breakpoint
CREATE TABLE "auth"."oauth_resource" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"identifier" text NOT NULL,
	"name" text NOT NULL,
	"access_token_ttl" integer,
	"refresh_token_ttl" integer,
	"signing_algorithm" text,
	"signing_key_id" text,
	"allowed_scopes" text[],
	"custom_claims" jsonb,
	"dpop_bound_access_tokens_required" boolean DEFAULT false,
	"disabled" boolean DEFAULT false,
	"created_at" timestamp with time zone,
	"updated_at" timestamp with time zone,
	"policy_version" integer DEFAULT 1,
	"metadata" jsonb,
	CONSTRAINT "oauth_resource_identifier_unique" UNIQUE("identifier")
);
--> statement-breakpoint
CREATE TABLE "auth"."oauth_client_resource" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"client_id" text NOT NULL REFERENCES "auth"."oauth_client"("client_id") ON DELETE cascade,
	"resource_id" text NOT NULL REFERENCES "auth"."oauth_resource"("identifier") ON DELETE cascade,
	"metadata" jsonb,
	"created_at" timestamp with time zone,
	CONSTRAINT "oauth_client_resource_pair" UNIQUE("client_id","resource_id")
);
--> statement-breakpoint
CREATE INDEX "oauth_client_resource_client_idx" ON "auth"."oauth_client_resource" USING btree ("client_id");
--> statement-breakpoint
CREATE INDEX "oauth_client_resource_resource_idx" ON "auth"."oauth_client_resource" USING btree ("resource_id");
--> statement-breakpoint
CREATE TABLE "auth"."oauth_client_assertion" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
