-- D133: the rest of the UC100 payload workbook's meters (src/modbus/profiles.json, generated from it) in the meter catalog:
-- the Deep Sea Electronics generator controllers, read over RS-485 like a power analyzer (their profile's registers). Serial
-- settings as the workbook gives them -- configurable on the controller, so check the unit's own.
INSERT INTO "public"."device_vendors" ("code", "name") VALUES ('deepsea', 'Deep Sea Electronics') ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
INSERT INTO "public"."meter_models" ("code", "vendor_id", "model", "equipment_type", "utility", "interface", "modbus_profile", "serial", "note")
SELECT v.code, d."id", v.model, 'energy_meter', 'energy', 'rs485', v.code, v.serial::jsonb, v.note
FROM (VALUES
  ('dse8610_mkii', 'DSE8610 MKII', '{"baudRate":19200,"dataBits":8,"stopBits":1,"parity":0}', 'generator controller; baud rate configurable: check the unit'),
  ('dse8660_mkii', 'DSE8660 MKII', '{"baudRate":115200,"dataBits":8,"stopBits":1,"parity":0}', 'mains/generator transfer controller; baud rate configurable: check the unit')
) AS v(code, model, serial, note)
JOIN "public"."device_vendors" d ON d."code" = 'deepsea'
ON CONFLICT ("code") DO NOTHING;
