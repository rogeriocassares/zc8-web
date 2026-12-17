-- D126: what a box is, one list for devices and equipment (@zc8/types EQUIPMENT_TYPES). The catalog models whose role
-- is clear get their type where none is set yet (an install that already set one keeps it); the rest are set in
-- /admin › Catalog. On an empty database (no models yet) this changes nothing.
UPDATE "public"."device_models" SET "equipment_type" = v.t, "updated_at" = now()
FROM (VALUES
  ('ks3000_lora', 'energy_meter'),
  ('ks3000_wifi', 'energy_meter'),
  ('em300_di', 'pulse_counter'),
  ('uc100', 'modbus_gateway'),
  ('em500_swl', 'level_sensor'),
  ('lnv3_svc', 'solenoid_valve'),
  ('nit21li_emw104', 'weather_station')
) AS v(code, t)
WHERE "device_models"."code" = v.code AND "device_models"."equipment_type" IS NULL;
