-- D103: a place's code -- "A" (Bloco A), "A-2" (its 2nd floor), "A-201" (room 01 on it), "CAMPO-01" -- uppercase
-- letters and digits, hyphen the only separator (it reads aloud, prints in Code 39 / 128 / QR, and maps 1:1 onto the
-- lowercase slugs). Unique per organization; optional. The name describes, the code identifies: "A-201 · Laboratório IoT".
ALTER TABLE "public"."assets" ADD COLUMN IF NOT EXISTS "code" text;
--> statement-breakpoint
ALTER TABLE "public"."assets" DROP CONSTRAINT IF EXISTS "assets_code_format";
--> statement-breakpoint
ALTER TABLE "public"."assets" ADD CONSTRAINT "assets_code_format" CHECK ("code" IS NULL OR "code" ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$');
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "assets_org_code_key" ON "public"."assets" ("organization_id", "code") WHERE "code" IS NOT NULL;
