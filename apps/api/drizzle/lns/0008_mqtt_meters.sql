-- D109: meters that are their own MQTT client on NATS's MQTT listener (Kron KS-3000 Wi-Fi). Like LoRaWAN downlinks, a
-- command waits for the meter's next message (with a send interval of 10 minutes or more it is connected only around
-- each publish): services/input/lns publishes the oldest queued one right after forwarding a message, and records
-- which sensor types each message carried, so the command engine verifies a selection the way it does on LoRaWAN.
CREATE TABLE "lns"."meter_commands" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL,
	"registry_device_id" uuid NOT NULL,
	"topic" text NOT NULL,
	"payload" text NOT NULL,
	"command" text NOT NULL,
	"job_id" uuid,
	"job_step" integer,
	"status" text DEFAULT 'queued' NOT NULL,
	"error" text,
	"requested_by" uuid,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meter_commands_status_check" CHECK ("status" in ('queued', 'sent', 'failed', 'expired', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "lns"."meter_uplinks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL,
	"registry_device_id" uuid NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sensor_types" text[] DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lns"."meter_commands" ADD CONSTRAINT "meter_commands_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lns"."meter_commands" ADD CONSTRAINT "meter_commands_registry_device_id_devices_id_fk" FOREIGN KEY ("registry_device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lns"."meter_commands" ADD CONSTRAINT "meter_commands_job_id_command_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "lns"."command_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lns"."meter_commands" ADD CONSTRAINT "meter_commands_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lns"."meter_uplinks" ADD CONSTRAINT "meter_uplinks_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lns"."meter_uplinks" ADD CONSTRAINT "meter_uplinks_registry_device_id_devices_id_fk" FOREIGN KEY ("registry_device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meter_commands_device_idx" ON "lns"."meter_commands" USING btree ("registry_device_id","status","created_at");--> statement-breakpoint
CREATE INDEX "meter_uplinks_device_idx" ON "lns"."meter_uplinks" USING btree ("registry_device_id","received_at");
