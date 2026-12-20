-- Milesight EM320-TH (temperature and humidity, LoRaWAN): decoder packages/go-parse/devices/milesight/em320_th.go, from
-- Milesight's em320-th / -v3 decoder.js. Catalog model code = the routing key (EM320_TH), its sensor types.
INSERT INTO "public"."device_vendors" ("code", "name") VALUES ('milesight', 'Milesight') ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
INSERT INTO "public"."sensor_types" ("code") VALUES ('air_temp'), ('air_rh'), ('battery_level') ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "public"."device_models" ("vendor_id", "code", "name", "device_type", "kind")
SELECT v."id", 'em320_th', 'EM320-TH', 'lorawan', 'end_device' FROM "public"."device_vendors" v WHERE v."code" = 'milesight'
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
INSERT INTO "public"."device_model_sensors" ("device_model_id", "sensor_type", "value_type", "description")
SELECT m."id", v.st, 'float', v.d
FROM "public"."device_models" m
CROSS JOIN (VALUES ('air_temp', 'temperature (°C)'), ('air_rh', 'relative humidity (%)'), ('battery_level', 'battery (%)')) AS v(st, d)
WHERE m."code" = 'em320_th'
ON CONFLICT DO NOTHING;
