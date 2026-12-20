-- ThingPark defaults per connection: the device profile (LoRaWAN MAC version, regional parameters, class -- no payload
-- decoding, which stays in zc8) and the connection (where ThingPark sends the uplinks: zc8) every device created from
-- zc8 gets unless the form picks another. Chosen once in Integrations › Network servers, from the account's catalog.
ALTER TABLE "lns"."servers" ADD COLUMN IF NOT EXISTS "tp_default_profile_id" text;
--> statement-breakpoint
ALTER TABLE "lns"."servers" ADD COLUMN IF NOT EXISTS "tp_default_profile_name" text;
--> statement-breakpoint
ALTER TABLE "lns"."servers" ADD COLUMN IF NOT EXISTS "tp_default_connection_id" text;
--> statement-breakpoint
ALTER TABLE "lns"."servers" ADD COLUMN IF NOT EXISTS "tp_default_connection_name" text;
