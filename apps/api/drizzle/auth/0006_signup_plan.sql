-- D123: the plan a person picked at sign-up (free / pro / education / enterprise); null = joined an existing org
-- (invitation, SSO, domain) -- no personal workspace. Cleared once acted on (workspace made, org created, request filed).
ALTER TABLE "auth"."user" ADD COLUMN IF NOT EXISTS "signup_plan" text;
