// D150: what a supply point may take. A supply point is measured by METERS of its own utility (an energy panel never
// takes a hydrometer): an Inventory meter (a hydrometer, a Mult-K) stands at it, or a device that is a meter itself (a
// KS3000, a level sensor) is installed at it. A device that only READS meters -- a pulse counter (EM300-DI), a Modbus
// gateway (UC100) -- is never installed at a supply point: it is attached to the meter it reads, at the supply point
// in Places (the meter's Read by, D155), and its readings measure where that meter stands (attribute.ts).
// One check for every path that puts something at a supply point: the installation route, a meter's placement.
import { and, eq } from "drizzle-orm";
import { roleOfEquipmentType, utilityOfEquipmentType, type Utility } from "@zc8/types";
import { db } from "../db/client";
import { assets, deviceModels, devices, meterConfigs, meterModels } from "../db/schema";
import { builtInUtilities } from "./attribute";

type Tx = Pick<typeof db, "select" | "selectDistinct" | "insert" | "update" | "execute">;
export type Refusal = { error: string; code: "reader_reads_meters" | "wrong_utility" };

const isUtility = (u: unknown): u is Utility => u === "energy" || u === "water" || u === "gas";

// A supply point's utility: its own, else the one its type suggests. null = not a supply point.
async function supplyUtility(tx: Tx, orgId: string, supplyId: string): Promise<{ utility: Utility | null } | null> {
  const [s] = await tx.select({ category: assets.category, type: assets.asset_type, utility: assets.utility }).from(assets).where(and(eq(assets.organization_id, orgId), eq(assets.id, supplyId)));
  if (s?.category !== "supply") return null;
  return { utility: isUtility(s.utility) ? s.utility : utilityOfEquipmentType(s.type) };
}

// A device's model is a meter reader (role transmitter: pulse_counter, modbus_gateway).
export async function isReaderDevice(tx: Tx, orgId: string, deviceId: string) {
  const [d] = await tx.select({ type: deviceModels.equipment_type }).from(devices).innerJoin(deviceModels, eq(deviceModels.code, devices.device_model)).where(and(eq(devices.organization_id, orgId), eq(devices.id, deviceId)));
  return roleOfEquipmentType(d?.type) === "transmitter";
}

// null when the device may be installed at this supply point, else why not.
export async function deviceSupplyRefusal(tx: Tx, orgId: string, deviceId: string, supplyId: string): Promise<Refusal | null> {
  const sp = await supplyUtility(tx, orgId, supplyId);
  if (!sp) return null;
  if (await isReaderDevice(tx, orgId, deviceId))
    return { code: "reader_reads_meters", error: "this device reads meters (a pulse counter, a Modbus gateway): it is not installed at a supply point -- put its meter there and attach the device to that meter (the meter's Read by, at the supply point in Places)" };
  if (!sp.utility) return null;
  const [d] = await tx.select({ type: deviceModels.equipment_type }).from(devices).innerJoin(deviceModels, eq(deviceModels.code, devices.device_model)).where(and(eq(devices.organization_id, orgId), eq(devices.id, deviceId)));
  const own = new Set<Utility>(await builtInUtilities(tx, orgId, deviceId));
  const suggested = utilityOfEquipmentType(d?.type);
  if (suggested) own.add(suggested);
  if (own.size && !own.has(sp.utility)) return { code: "wrong_utility", error: `this device measures ${[...own].join(" and ")}: a ${sp.utility} supply point takes ${sp.utility} meters only` };
  return null;
}

// null when the meter may stand at this supply point (or the target is not a supply point), else why not.
export async function meterSupplyRefusal(tx: Tx, orgId: string, meterId: string, supplyId: string): Promise<Refusal | null> {
  const sp = await supplyUtility(tx, orgId, supplyId);
  if (!sp?.utility) return null;
  const [m] = await tx
    .select({ type: assets.asset_type, modelUtility: meterModels.utility })
    .from(assets)
    .leftJoin(meterConfigs, eq(meterConfigs.meter_id, assets.id))
    .leftJoin(meterModels, eq(meterModels.code, meterConfigs.model_code))
    .where(and(eq(assets.organization_id, orgId), eq(assets.id, meterId)));
  const u = isUtility(m?.modelUtility) ? m.modelUtility : utilityOfEquipmentType(m?.type);
  if (u && u !== sp.utility) return { code: "wrong_utility", error: `this meter measures ${u}: a ${sp.utility} supply point takes ${sp.utility} meters only` };
  return null;
}

// D155: a supply point always stands in a physical place -- in a place, or inside a supply point that does (a circuit in
// a panel). null when `parentId` may hold it, else why not (moving it nowhere is refused).
export async function supplyParentRefusal(tx: Tx, orgId: string, parentId: string | null | undefined): Promise<{ error: string } | null> {
  if (!parentId) return { error: "a supply point always stands in a place: move it to another place instead of nowhere" };
  const [p] = await tx.select({ category: assets.category }).from(assets).where(and(eq(assets.organization_id, orgId), eq(assets.id, parentId)));
  if (p?.category !== "place" && p?.category !== "supply") return { error: "a supply point stands in a place (or inside another supply point: a circuit in a panel)" };
  return null;
}
