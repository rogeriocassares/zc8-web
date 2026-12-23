-- D153: the Milesight models of the GMS cabinet. Decoders: packages/go-parse/devices/milesight (one file per model, each
-- with its own channel table, spec.go), from github.com/Milesight-IoT/SensorDecoders; commands: src/lns/codecs/milesight.ts.
-- Catalog model code = the routing key, its sensor types; switched outputs (D152) = the codec action that drives them.
INSERT INTO "public"."device_vendors" ("code", "name") VALUES ('milesight', 'Milesight') ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
INSERT INTO "public"."sensor_types" ("code") VALUES
  ('battery_level'), ('air_temp'), ('air_rh'), ('internal_temp'), ('voltage_u_ln_avg'), ('power_p_total'), ('power_factor'),
  ('energy_a_plus'), ('current_i_avg'), ('switch_status'), ('power_outage'), ('tilt_x'), ('tilt_y'), ('tilt_z'),
  ('sound_level'), ('sound_level_eq'), ('sound_level_max'), ('press_type'), ('door_open'), ('tamper_status'), ('pir_status'),
  ('daylight'), ('water_leak'), ('target_temp'), ('hvac_on'), ('hvac_mode'), ('distance'), ('device_position'),
  ('radar_rssi'), ('current_total')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "public"."device_models" ("vendor_id", "code", "name", "device_type", "kind", "equipment_type")
SELECT v."id", m.code, m.name, 'lorawan', 'end_device', m.eq
FROM "public"."device_vendors" v
CROSS JOIN (VALUES
  ('ws558', 'WS558', 'energy_meter'),       -- smart light controller: 8 lines + their meter
  ('em320_tilt', 'EM320-TILT', NULL),
  ('ws302', 'WS302', NULL),
  ('ws156', 'WS156', NULL),
  ('ws301', 'WS301', NULL),
  ('ws202', 'WS202', NULL),
  ('ws513', 'WS513', 'energy_meter'),       -- smart wall socket (v1/v2 firmware scales)
  ('ws523', 'WS523', 'energy_meter'),       -- portable smart socket
  ('ws501', 'WS501', NULL),
  ('ct101', 'CT101', 'current_meter'),
  ('em300_th', 'EM300-TH', NULL),
  ('em300_sld', 'EM300-SLD', NULL),
  ('em300_mcs', 'EM300-MCS', NULL),
  ('wt201', 'WT201', NULL),
  ('em400_tld', 'EM400-TLD', NULL),
  ('em400_udl', 'EM400-UDL', NULL),
  ('em400_mud', 'EM400-MUD', NULL),
  ('em410_rdl', 'EM410-RDL', 'level_sensor')
) AS m(code, name, eq)
WHERE v."code" = 'milesight'
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
INSERT INTO "public"."device_model_sensors" ("device_model_id", "sensor_type", "value_type", "description")
SELECT dm."id", s.st, s.vt, s.d
FROM "public"."device_models" dm
JOIN (VALUES
  ('ws558', 'voltage_u_ln_avg', 'float', 'voltage (V)'), ('ws558', 'power_p_total', 'float', 'active power (W)'),
  ('ws558', 'power_factor', 'float', 'power factor'), ('ws558', 'energy_a_plus', 'float', 'energy (kW·h)'),
  ('ws558', 'current_i_avg', 'float', 'current (A)'), ('ws558', 'switch_status', 'bool', 'line 1-8 on / off'),
  ('em320_tilt', 'tilt_x', 'float', 'X angle (°)'), ('em320_tilt', 'tilt_y', 'float', 'Y angle (°)'),
  ('em320_tilt', 'tilt_z', 'float', 'Z angle (°)'), ('em320_tilt', 'battery_level', 'float', 'battery (%)'),
  ('ws302', 'sound_level', 'float', 'sound level (dB)'), ('ws302', 'sound_level_eq', 'float', 'Leq (dB)'),
  ('ws302', 'sound_level_max', 'float', 'max (dB)'), ('ws302', 'battery_level', 'float', 'battery (%)'),
  ('ws156', 'press_type', 'int', 'button 1-6 press'), ('ws156', 'battery_level', 'float', 'battery (%)'),
  ('ws301', 'door_open', 'bool', 'open'), ('ws301', 'tamper_status', 'int', 'tamper'), ('ws301', 'battery_level', 'float', 'battery (%)'),
  ('ws202', 'pir_status', 'bool', 'motion'), ('ws202', 'daylight', 'bool', 'bright'), ('ws202', 'battery_level', 'float', 'battery (%)'),
  ('ws513', 'voltage_u_ln_avg', 'float', 'voltage (V)'), ('ws513', 'power_p_total', 'float', 'active power (W)'),
  ('ws513', 'power_factor', 'float', 'power factor'), ('ws513', 'energy_a_plus', 'float', 'energy (kW·h)'),
  ('ws513', 'current_i_avg', 'float', 'current (A)'), ('ws513', 'switch_status', 'bool', 'socket on / off'),
  ('ws513', 'internal_temp', 'float', 'socket temperature (°C)'),
  ('ws523', 'voltage_u_ln_avg', 'float', 'voltage (V)'), ('ws523', 'power_p_total', 'float', 'active power (W)'),
  ('ws523', 'power_factor', 'float', 'power factor'), ('ws523', 'energy_a_plus', 'float', 'energy (kW·h)'),
  ('ws523', 'current_i_avg', 'float', 'current (A)'), ('ws523', 'switch_status', 'bool', 'socket on / off'),
  ('ws523', 'power_outage', 'bool', 'mains lost'),
  ('ws501', 'switch_status', 'bool', 'switch on / off'),
  ('ct101', 'current_i_avg', 'float', 'current (A)'), ('ct101', 'current_total', 'float', 'total current'),
  ('ct101', 'internal_temp', 'float', 'temperature (°C)'),
  ('em300_th', 'air_temp', 'float', 'temperature (°C)'), ('em300_th', 'air_rh', 'float', 'relative humidity (%)'), ('em300_th', 'battery_level', 'float', 'battery (%)'),
  ('em300_sld', 'air_temp', 'float', 'temperature (°C)'), ('em300_sld', 'air_rh', 'float', 'relative humidity (%)'),
  ('em300_sld', 'water_leak', 'bool', 'leak'), ('em300_sld', 'battery_level', 'float', 'battery (%)'),
  ('em300_mcs', 'air_temp', 'float', 'temperature (°C)'), ('em300_mcs', 'air_rh', 'float', 'relative humidity (%)'),
  ('em300_mcs', 'door_open', 'bool', 'open'), ('em300_mcs', 'battery_level', 'float', 'battery (%)'),
  ('wt201', 'air_temp', 'float', 'room temperature (°C)'), ('wt201', 'target_temp', 'float', 'target temperature (°C)'),
  ('wt201', 'air_rh', 'float', 'relative humidity (%)'), ('wt201', 'hvac_on', 'bool', 'system on'), ('wt201', 'hvac_mode', 'int', 'mode'),
  ('em400_tld', 'distance', 'float', 'distance (mm)'), ('em400_tld', 'air_temp', 'float', 'temperature (°C)'),
  ('em400_tld', 'device_position', 'int', 'position'), ('em400_tld', 'battery_level', 'float', 'battery (%)'),
  ('em400_udl', 'distance', 'float', 'distance (mm)'), ('em400_udl', 'air_temp', 'float', 'temperature (°C)'),
  ('em400_udl', 'device_position', 'int', 'position'), ('em400_udl', 'battery_level', 'float', 'battery (%)'),
  ('em400_mud', 'distance', 'float', 'distance (mm)'), ('em400_mud', 'air_temp', 'float', 'temperature (°C)'),
  ('em400_mud', 'device_position', 'int', 'position'), ('em400_mud', 'battery_level', 'float', 'battery (%)'),
  ('em410_rdl', 'distance', 'float', 'distance (mm)'), ('em410_rdl', 'air_temp', 'float', 'temperature (°C)'),
  ('em410_rdl', 'device_position', 'int', 'position'), ('em410_rdl', 'radar_rssi', 'float', 'radar signal (dBm)'),
  ('em410_rdl', 'battery_level', 'float', 'battery (%)')
) AS s(model, st, vt, d) ON s.model = dm."code"
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- D152 outputs: what each one's codec action switches ({state: 1 | 0}).
INSERT INTO "public"."device_model_outputs" ("model_code", "output", "kind", "command", "note")
SELECT v.model, v.output, 'relay', v.command, v.note
FROM (VALUES
  ('ws558', 'line1', 'switch_1', 'WS558 line 1'), ('ws558', 'line2', 'switch_2', 'WS558 line 2'),
  ('ws558', 'line3', 'switch_3', 'WS558 line 3'), ('ws558', 'line4', 'switch_4', 'WS558 line 4'),
  ('ws558', 'line5', 'switch_5', 'WS558 line 5'), ('ws558', 'line6', 'switch_6', 'WS558 line 6'),
  ('ws558', 'line7', 'switch_7', 'WS558 line 7'), ('ws558', 'line8', 'switch_8', 'WS558 line 8'),
  ('ws513', 'socket', 'socket', 'WS513 socket'),
  ('ws523', 'socket', 'socket', 'WS523 socket'),
  ('ws501', 'switch', 'switch', 'WS501 switch')
) AS v(model, output, command, note)
WHERE EXISTS (SELECT 1 FROM "public"."device_models" m WHERE m.code = v.model)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- The KS-3000's relay is normally open: on = contact closed.
UPDATE "public"."device_model_outputs" SET "note" = 'KS-3000 relay 1, normally open: on closes the contact (COIL:031ON/OFF); it acts only when enabled in the meter''s calibration register'
WHERE "model_code" = 'ks3000_lora' AND "output" = 'out1';
--> statement-breakpoint
UPDATE "public"."device_model_outputs" SET "note" = 'KS-3000 relay 1, normally open: on closes the contact (MQTT sd1); it acts only when enabled in the meter''s calibration register'
WHERE "model_code" = 'ks3000_wifi' AND "output" = 'out1';
