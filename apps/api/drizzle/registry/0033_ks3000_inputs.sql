-- KS-3000 pulse inputs and relay (Kron LoRa manual rev 1.6 §3/§6/§7, MQTT manual rev 3.2 §4/§7.2): EDP-1 / EDP-2 are
-- pulse inputs (counter + state), OUT1 the relay. The counters are inputs a meter is wired to (D128); the energy stays built in.
INSERT INTO "public"."sensor_types" ("code") VALUES ('digital_output'), ('c1_count'), ('c2_count'), ('c1_state'), ('c2_state')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "public"."device_model_sensors" ("device_model_id", "sensor_type", "value_type", "description")
SELECT m."id", v.st, v.vt, v.descr
FROM "public"."device_models" m
CROSS JOIN (VALUES
  ('c1_count', 'int', 'pulse input EDP-1: counter'),
  ('c2_count', 'int', 'pulse input EDP-2: counter'),
  ('c1_state', 'bool', 'pulse input EDP-1: state'),
  ('c2_state', 'bool', 'pulse input EDP-2: state'),
  ('digital_output', 'bool', 'relay (digital output 1): state')
) AS v(st, vt, descr)
WHERE m."code" IN ('ks3000_lora', 'ks3000_wifi')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "public"."device_model_inputs" ("model_code", "input", "kind", "sensor_types", "note")
SELECT v.model, v.input, 'pulse', v.types, v.note
FROM (VALUES
  ('ks3000_lora', 'edp1', ARRAY['c1_count', 'c1_state'], 'pulse input EDP-1'),
  ('ks3000_lora', 'edp2', ARRAY['c2_count', 'c2_state'], 'pulse input EDP-2'),
  ('ks3000_wifi', 'edp1', ARRAY['c1_count', 'c1_state'], 'pulse input EDP-1'),
  ('ks3000_wifi', 'edp2', ARRAY['c2_count', 'c2_state'], 'pulse input EDP-2')
) AS v(model, input, types, note)
WHERE EXISTS (SELECT 1 FROM "public"."device_models" m WHERE m."code" = v.model)
ON CONFLICT DO NOTHING;
