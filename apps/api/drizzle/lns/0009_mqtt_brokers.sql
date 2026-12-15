-- D112: an organization's existing MQTT broker as an input (Administration > Integrations > MQTT brokers). Devices that
-- already publish to a broker of their own -- a KS-3000 Wi-Fi on device/{device id}/telemetry -- reach zc8 without being
-- reconfigured: services/input/lns subscribes to `topic`, takes the device id from the topic, and hands a KS-3000 Wi-Fi's
-- message to the same path as one on NATS's MQTT listener (KronBridge). relay_commands: the meter's queued commands go
-- back out on this broker (ks-01/{serial}/reply); off until someone turns it on.
CREATE TABLE "lns"."mqtt_brokers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"username" text,
	"password_enc" text,
	"topic" text DEFAULT 'device/+/telemetry' NOT NULL,
	"relay_commands" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"connected_at" timestamp with time zone,
	"conn_error" text,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lns"."mqtt_brokers" ADD CONSTRAINT "mqtt_brokers_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mqtt_brokers_org_idx" ON "lns"."mqtt_brokers" USING btree ("organization_id");
