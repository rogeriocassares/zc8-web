// D130/D133: a pulse input wired to a meter (sensors.meter_id) counts in that meter MODEL's litres per pulse
// (meter_models.liters_per_pulse: its emitter as specified). Pulses stay as sent (pulse_count); readers convert.
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { ownerDb } from "../db/client";
import { meterConfigs, meterModels, sensors } from "../db/schema";

// deviceId -> litres per pulse, for devices whose pulse_count sensor is wired to a meter whose model has a ratio.
// ownerDb: the ids come from the caller's own org lists (water units, flows); this only reads their wiring.
export async function wiredPulseRatios(deviceIds: string[]): Promise<Map<string, number>> {
  if (!deviceIds.length) return new Map();
  const rows = await ownerDb
    .select({ deviceId: sensors.device_id, lpp: meterModels.liters_per_pulse })
    .from(sensors)
    .innerJoin(meterConfigs, eq(meterConfigs.meter_id, sensors.meter_id))
    .innerJoin(meterModels, eq(meterModels.code, meterConfigs.model_code))
    .where(and(inArray(sensors.device_id, deviceIds), eq(sensors.sensor_type, "pulse_count"), isNotNull(meterModels.liters_per_pulse)));
  const out = new Map<string, number>();
  for (const r of rows) if (!out.has(r.deviceId) && Number(r.lpp) > 0) out.set(r.deviceId, Number(r.lpp));
  return out;
}
