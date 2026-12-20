// D128/D129: which supply point each of a device's sensors measures. The sensor TYPE decides whether it can join a
// supply (sensor_types.supply_utility / supply_role, from the vocabulary); what is attributed is the SENSOR
// (sensors.asset_id = its supply point; history in sensor_attributions, by trigger). A supply point with a sensor
// attributed to it is "measured" -- a measurement point is that state, not a node of its own (D129).
//
// A reading belongs where its measuring element is:
//   - built in (the device measures by itself) -> the supply point the device is installed at;
//   - through an input (device_model_inputs) -> the supply point the meter wired to it stands at (sensors.meter_id, or
//     a Modbus channel's meter, D109). With no meter wired: the meter standing at the device's supply point, when there
//     is exactly one; else the device's supply point itself when it has a utility; else nothing.
// A sensor type of utility "any" (a counter, an analog input) takes its meter's utility, else its supply point's.
// Sensors of no supply (a button, a temperature) are attributed only when wired to a meter (a generator controller's fuel
// level follows the controller); devices in a vehicle or a place are never attributed here (option B: supply is
// measured at supply points).
import { and, eq } from "drizzle-orm";
import { utilityOfEquipmentType } from "@zc8/types";
import { db } from "../db/client";
import { assets, deviceModelInputs, devices, modbusChannels, sensors, sensorTypes } from "../db/schema";

type Tx = Pick<typeof db, "select" | "selectDistinct" | "insert" | "update" | "execute">;
type Utility = "energy" | "water" | "gas";
type Node = { id: string; category: string | null; type: string | null; parent: string | null; utility: Utility | null };

const isUtility = (u: unknown): u is Utility => u === "energy" || u === "water" || u === "gas";

async function node(tx: Tx, orgId: string, id: string | null | undefined): Promise<Node | null> {
  if (!id) return null;
  const [n] = await tx
    .select({ id: assets.id, category: assets.category, type: assets.asset_type, parent: assets.parent_asset_id, utility: assets.utility })
    .from(assets)
    .where(and(eq(assets.organization_id, orgId), eq(assets.id, id)));
  return (n as Node | undefined) ?? null;
}

// A supply point gets the utility of what is attributed to it when it has none yet.
async function claimUtility(tx: Tx, point: Node, utility: Utility) {
  if (!point.utility) {
    await tx.update(assets).set({ utility }).where(eq(assets.id, point.id));
    point.utility = utility;
  }
}

// D128 option B: the utilities a device measures BY ITSELF (built-in supply sensors of a set utility). Such a device is
// installed at a supply point, never straight in a place: supply is measured at spots, not rooms.
export async function builtInUtilities(tx: Tx, orgId: string, deviceId: string): Promise<Utility[]> {
  const [d] = await tx.select({ model: devices.device_model }).from(devices).where(and(eq(devices.organization_id, orgId), eq(devices.id, deviceId)));
  if (!d) return [];
  const rows = await tx
    .select({ type: sensors.sensor_type, input: sensors.input, meterId: sensors.meter_id, utility: sensorTypes.supply_utility, modbusMeter: modbusChannels.meter_asset_id })
    .from(sensors)
    .innerJoin(sensorTypes, eq(sensorTypes.code, sensors.sensor_type))
    .leftJoin(modbusChannels, eq(modbusChannels.sensor_id, sensors.id))
    .where(and(eq(sensors.organization_id, orgId), eq(sensors.device_id, deviceId)));
  const inputs = await tx.select({ types: deviceModelInputs.sensor_types }).from(deviceModelInputs).where(eq(deviceModelInputs.model_code, d.model));
  const out = new Set<Utility>();
  for (const r of rows) {
    if (!isUtility(r.utility) || r.input || r.meterId || r.modbusMeter) continue;
    if (inputs.some((i) => i.types.includes(r.type))) continue;
    out.add(r.utility);
  }
  return [...out];
}

type SensorRow = { id: string; type: string; input: string | null; meterId: string | null; assetId: string | null; utility: string | null; role: string | null; modbusMeter: string | null };

// Recompute where each sensor of the device belongs (call after an install, a wiring change or new sensors).
export async function attributeDevice(tx: Tx, orgId: string, deviceId: string): Promise<{ attributed: number; changed: number }> {
  const [d] = await tx.select({ id: devices.id, at: devices.asset_id, model: devices.device_model }).from(devices).where(and(eq(devices.organization_id, orgId), eq(devices.id, deviceId)));
  if (!d) return { attributed: 0, changed: 0 };
  const rows: SensorRow[] = await tx
    .select({
      id: sensors.id,
      type: sensors.sensor_type,
      input: sensors.input,
      meterId: sensors.meter_id,
      assetId: sensors.asset_id,
      utility: sensorTypes.supply_utility,
      role: sensorTypes.supply_role,
      modbusMeter: modbusChannels.meter_asset_id,
    })
    .from(sensors)
    .innerJoin(sensorTypes, eq(sensorTypes.code, sensors.sensor_type))
    .leftJoin(modbusChannels, eq(modbusChannels.sensor_id, sensors.id))
    .where(and(eq(sensors.organization_id, orgId), eq(sensors.device_id, d.id)));
  if (!rows.length) return { attributed: 0, changed: 0 };
  const inputs = await tx.select({ input: deviceModelInputs.input, types: deviceModelInputs.sensor_types, kind: deviceModelInputs.kind }).from(deviceModelInputs).where(eq(deviceModelInputs.model_code, d.model));
  const inputOf = (s: SensorRow) => s.input ?? inputs.find((i) => i.types.includes(s.type))?.input ?? (s.modbusMeter !== null ? inputs.find((i) => i.kind === "rs485")?.input ?? "rs485" : null);

  const at = await node(tx, orgId, d.at);
  // a device at a supply point: the meters standing there (an EM300-DI at a hydrometer's supply point reads that hydrometer)
  const metersThere = at?.category === "supply" ? await tx.select({ id: assets.id }).from(assets).where(and(eq(assets.parent_asset_id, at.id), eq(assets.category, "meter"))) : [];

  const target = new Map<string, string | null>();
  const meterCache = new Map<string, Node | null>();
  const meterOf = async (id: string) => {
    if (!meterCache.has(id)) meterCache.set(id, await node(tx, orgId, id));
    return meterCache.get(id)!;
  };
  for (const s of rows) {
    target.set(s.id, null);
    if (!s.utility || !s.role) continue; // no supply
    const viaInput = inputOf(s) !== null;
    let meterId = s.meterId ?? s.modbusMeter ?? null;
    if (!meterId && viaInput && metersThere.length === 1) meterId = metersThere[0]!.id;
    const meter = meterId ? await meterOf(meterId) : null;
    let host: Node | null;
    if (meter) host = await node(tx, orgId, meter.parent);
    else if (viaInput && !(at?.category === "supply" && at.utility)) continue; // an input with nothing wired to it
    else host = at;
    if (!host || host.category !== "supply") continue;
    const utility = isUtility(s.utility) ? s.utility : (utilityOfEquipmentType(meter?.type) ?? host.utility);
    if (!utility) continue;
    await claimUtility(tx, host, utility);
    target.set(s.id, host.id);
  }
  // a meter's other readings (a generator's fuel level, its engine speed) are its own: they follow it to its supply point
  for (const s of rows) {
    if (s.utility || target.get(s.id)) continue;
    const meterId = s.meterId ?? s.modbusMeter;
    if (!meterId) continue;
    const parent = await node(tx, orgId, (await meterOf(meterId))?.parent);
    if (parent?.category === "supply") target.set(s.id, parent.id);
  }
  let changed = 0;
  for (const s of rows) {
    const to = target.get(s.id) ?? null;
    const meterId = s.meterId ?? null;
    // a sensor on a Modbus channel gets its meter recorded on the sensor too (the general wiring, D128)
    const wire = !meterId && s.modbusMeter ? s.modbusMeter : meterId;
    if (to !== s.assetId || wire !== meterId) {
      await tx.update(sensors).set({ asset_id: to, meter_id: wire, updated_at: new Date() }).where(eq(sensors.id, s.id));
      changed++;
    }
  }
  return { attributed: [...target.values()].filter(Boolean).length, changed };
}

// Every device wired to a meter, or installed at the supply point where it stands, after the meter moved.
export async function attributeMeter(tx: Tx, orgId: string, meterId: string) {
  const viaWire = await tx.selectDistinct({ id: sensors.device_id }).from(sensors).where(and(eq(sensors.organization_id, orgId), eq(sensors.meter_id, meterId)));
  const viaModbus = await tx
    .selectDistinct({ id: sensors.device_id })
    .from(modbusChannels)
    .innerJoin(sensors, eq(sensors.id, modbusChannels.sensor_id))
    .where(and(eq(sensors.organization_id, orgId), eq(modbusChannels.meter_asset_id, meterId)));
  const [m] = await tx.select({ parent: assets.parent_asset_id }).from(assets).where(eq(assets.id, meterId));
  const atPoint = m?.parent ? await tx.select({ id: devices.id }).from(devices).where(and(eq(devices.organization_id, orgId), eq(devices.asset_id, m.parent))) : [];
  const ids = new Set([...viaWire, ...viaModbus, ...atPoint].map((r) => r.id));
  for (const id of ids) await attributeDevice(tx, orgId, id);
  return ids.size;
}
