-- D130: a meter's own ratings -- the values its readings are scaled by when the model reports them relative to the meter's
-- configuration (ABB ETE-30: raw × its primary current, voltage or power / 16384). {current: A, voltage: V, power: W},
-- set in its Inventory item › Meter settings; a device reads the meter only once they are set.
ALTER TABLE "public"."meter_configs" ADD COLUMN IF NOT EXISTS "ratings" jsonb;
--> statement-breakpoint
-- The ABB meter's register map in the UC100 workbook is the ETE-30's ("ABB ETE30 - Endereços Modbus.pdf"); the UC100 list
-- calls that meter ETE-50. One model, ETE-30, with its (inferred) register profile and 8N2 at 9600 bps (to confirm).
UPDATE "public"."meter_models" SET "code" = 'abb_ete30', "model" = 'ETE-30', "modbus_profile" = 'abb_ete30',
  "serial" = '{"baudRate":9600,"dataBits":8,"stopBits":2,"parity":0}'::jsonb,
  "note" = 'register map inferred from the manual (FC03/04, address offset and scales to validate); readings scale with the meter''s primary current, voltage and power (its ratings). The UC100 list calls it ETE-50.',
  "updated_at" = now()
WHERE "code" = 'abb_ete50';
