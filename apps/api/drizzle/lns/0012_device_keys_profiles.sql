-- A LoRaWAN device's keys, kept by zc8 so moving it to another network server needs nothing typed again: OTAA (AppKey,
-- JoinEUI) or ABP (DevAddr, NwkSKey, AppSKey). The keys are encrypted with SECRETS_KEY (src/lib/secrets.ts) and never
-- returned by the API -- only whether they are set.
CREATE TABLE IF NOT EXISTS "lns"."device_keys" (
	"registry_device_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"activation" text NOT NULL,
	"app_key_enc" text,
	"join_eui" text,
	"dev_addr" text,
	"nwk_s_key_enc" text,
	"app_s_key_enc" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "device_keys_activation" CHECK ("activation" IN ('otaa', 'abp')),
	CONSTRAINT "device_keys_complete" CHECK (("activation" = 'otaa' AND "app_key_enc" IS NOT NULL) OR ("activation" = 'abp' AND "dev_addr" IS NOT NULL AND "nwk_s_key_enc" IS NOT NULL AND "app_s_key_enc" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "lns"."device_keys" DROP CONSTRAINT IF EXISTS "device_keys_org_fk";
--> statement-breakpoint
ALTER TABLE "lns"."device_keys" ADD CONSTRAINT "device_keys_org_fk" FOREIGN KEY ("organization_id") REFERENCES "auth"."organization"("id") ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE "lns"."device_keys" DROP CONSTRAINT IF EXISTS "device_keys_device_fk";
--> statement-breakpoint
ALTER TABLE "lns"."device_keys" ADD CONSTRAINT "device_keys_device_fk" FOREIGN KEY ("registry_device_id") REFERENCES "public"."devices"("id") ON DELETE cascade;
--> statement-breakpoint
-- The device profile a new device gets on this network server, per LoRaWAN version and activation
-- ({"1.0.3:otaa": {"id": <external id>, "name": ...}, "1.0.4:abp": {...}}): ChirpStack has one profile per combination
-- (supports_otaa is part of it); a ThingPark profile describes the radio only, so OTAA and ABP may share one.
ALTER TABLE "lns"."servers" ADD COLUMN IF NOT EXISTS "default_profiles" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
-- ThingPark: the MQTT connection zc8 created there (ThingPark X IoT Flow), and when
ALTER TABLE "lns"."servers" ADD COLUMN IF NOT EXISTS "tp_connection_created_at" timestamp with time zone;
