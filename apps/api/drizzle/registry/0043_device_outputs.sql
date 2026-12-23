-- D152: what a device's outputs switch. The catalog says which outputs a model has and the command that drives them
-- (from its codec: KS-3000 relay 1 = command "relay" {state: 1 | 0}, Kron manual §7); a link says what one output switches
-- in this organization -- an energy supply point (a circuit, a capacitor bank's panel: a circuit enabler) or a valve / pump
-- (equipment at a water or gas supply point). One switch per thing.
CREATE TABLE IF NOT EXISTS "public"."device_model_outputs" (
  "model_code" text NOT NULL REFERENCES "public"."device_models"("code") ON UPDATE CASCADE ON DELETE CASCADE,
  "output" text NOT NULL,
  "kind" text NOT NULL DEFAULT 'relay',
  "command" text NOT NULL,
  "note" text,
  PRIMARY KEY ("model_code", "output")
);
--> statement-breakpoint
INSERT INTO "public"."device_model_outputs" ("model_code", "output", "kind", "command", "note")
SELECT v.model, v.output, 'relay', 'relay', v.note
FROM (VALUES
  ('ks3000_lora', 'out1', 'KS-3000 relay 1 (COIL:031ON/OFF); it acts only when enabled in the meter''s calibration register'),
  ('ks3000_wifi', 'out1', 'KS-3000 relay 1 (MQTT sd1); it acts only when enabled in the meter''s calibration register')
) AS v(model, output, note)
WHERE EXISTS (SELECT 1 FROM "public"."device_models" m WHERE m.code = v.model)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."device_output_links" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "organization_id" uuid NOT NULL,
  "device_id" uuid NOT NULL REFERENCES "public"."devices"("id") ON DELETE CASCADE,
  "output" text NOT NULL,
  "target_id" uuid NOT NULL,
  "set_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "device_output_links_target_fk" FOREIGN KEY ("organization_id", "target_id") REFERENCES "public"."assets"("organization_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "device_output_links_output_key" ON "public"."device_output_links" ("device_id", "output");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "device_output_links_target_key" ON "public"."device_output_links" ("target_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_output_links_org_idx" ON "public"."device_output_links" ("organization_id");
