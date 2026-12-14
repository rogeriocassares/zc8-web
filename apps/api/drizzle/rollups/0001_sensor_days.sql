-- D109: daily rollups per sensor -- a controller reading several meters (a UC100 on RS-485) has one sensor per meter of
-- the same type, so its days are kept per sensor (the sensor_id tag on readings), not per device.
CREATE TABLE "rollups"."sensor_days" (
	"organization_id" uuid NOT NULL,
	"sensor_id" uuid NOT NULL,
	"sensor_type" text NOT NULL,
	"day" date NOT NULL,
	"delta" double precision,
	"q15" "bytea",
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revised_at" timestamp with time zone,
	CONSTRAINT "sensor_days_pkey" PRIMARY KEY("organization_id","sensor_id","sensor_type","day")
);
--> statement-breakpoint
ALTER TABLE "rollups"."sensor_days" ADD CONSTRAINT "sensor_days_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rollups"."sensor_days" ADD CONSTRAINT "sensor_days_sensor_fk" FOREIGN KEY ("organization_id","sensor_id") REFERENCES "public"."sensors"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sensor_days_revised_idx" ON "rollups"."sensor_days" USING btree ("organization_id","revised_at");
