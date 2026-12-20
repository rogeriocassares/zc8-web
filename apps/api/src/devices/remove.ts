// D143: one device, one delete -- deleting a device from Devices or its item from Inventory removes, together: its copies
// on the network servers (ChirpStack: the device or gateway itself; ThingPark: zc8 can't delete there yet, it says so),
// zc8's mirror rows of them, its Inventory item, and the device (sensors, keys, installations and channels cascade).
// A network server that refuses or can't be reached stops the delete before anything in zc8 changes: the two never
// disagree about whether a device exists. (Amends D86, which kept the item as company property.)
import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "../db/client";
import { devices } from "../db/schema";
import { items } from "../db/inventory/schema";
import { lnsDevices, lnsGateways, lnsServers } from "../db/lns/schema";
import { clientFor } from "../lns/sync";

export type RemoveResult = { ok: true; removed: { server: string; provider: string; deleted: boolean; note?: string }[] } | { ok: false; status: number; error: string };

export async function removeDevice(orgId: string, deviceId: string): Promise<RemoveResult> {
  const [d] = await db.select({ id: devices.id, devEui: devices.dev_eui, gatewayId: devices.gateway_id }).from(devices).where(and(eq(devices.id, deviceId), eq(devices.organization_id, orgId)));
  if (!d) return { ok: false, status: 404, error: "device not found" };
  const servers = await db.select().from(lnsServers).where(eq(lnsServers.organizationId, orgId));
  const sids = servers.map((s) => s.id);
  const devEui = d.devEui?.toLowerCase() ?? null;
  const gwId = d.gatewayId?.toLowerCase() ?? null;
  // every copy on this org's network servers: linked to the device, or the same DevEUI / Gateway ID (standby copies, D131)
  const devRows = sids.length
    ? await db.select({ id: lnsDevices.id, serverId: lnsDevices.serverId, devEui: lnsDevices.devEui }).from(lnsDevices).where(and(inArray(lnsDevices.serverId, sids), devEui ? or(eq(lnsDevices.registryDeviceId, d.id), eq(lnsDevices.devEui, devEui)) : eq(lnsDevices.registryDeviceId, d.id)))
    : [];
  const gwRows = sids.length
    ? await db.select({ id: lnsGateways.id, serverId: lnsGateways.serverId, gatewayId: lnsGateways.gatewayId }).from(lnsGateways).where(and(inArray(lnsGateways.serverId, sids), gwId ? or(eq(lnsGateways.registryDeviceId, d.id), eq(lnsGateways.gatewayId, gwId)) : eq(lnsGateways.registryDeviceId, d.id)))
    : [];
  const removed: { server: string; provider: string; deleted: boolean; note?: string }[] = [];
  for (const r of [...devRows.map((x) => ({ ...x, kind: "device" as const, ext: x.devEui })), ...gwRows.map((x) => ({ ...x, kind: "gateway" as const, ext: x.gatewayId }))]) {
    const s = servers.find((x) => x.id === r.serverId)!;
    if (s.provider !== "chirpstackv4") {
      removed.push({ server: s.name, provider: s.provider, deleted: false, note: `delete ${r.ext} in ThingPark too: zc8 doesn't delete ThingPark devices yet` });
      continue;
    }
    try {
      const cs = clientFor(s);
      if (r.kind === "device") await cs.deleteDevice(r.ext);
      else await cs.deleteGateway(r.ext);
      removed.push({ server: s.name, provider: s.provider, deleted: true });
    } catch (err) {
      const done = removed.filter((x) => x.deleted).map((x) => x.server);
      return { ok: false, status: 502, error: `couldn't delete ${r.ext} on ${s.name}: ${(err as Error).message}. Nothing was deleted in zc8${done.length ? ` (already deleted on ${done.join(", ")})` : ""}; try again.` };
    }
  }
  await db.transaction(async (tx) => {
    if (devRows.length) await tx.delete(lnsDevices).where(inArray(lnsDevices.id, devRows.map((r) => r.id)));
    if (gwRows.length) await tx.delete(lnsGateways).where(inArray(lnsGateways.id, gwRows.map((r) => r.id)));
    await tx.delete(items).where(and(eq(items.organizationId, orgId), eq(items.deviceId, d.id)));
    await tx.delete(devices).where(eq(devices.id, d.id));
  });
  return { ok: true, removed };
}
