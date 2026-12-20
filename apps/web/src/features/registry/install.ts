// D100: the ONE way a device's location changes (PUT /api/registry/v0.1/devices/:id/installation), shared by every app:
// Devices and Inventory (the Installation panel, Installations.tsx) and Places (a place's devices).
import { registryFetch } from "./api";

export type TreeNode = { id: string; asset_name: string; parent_asset_id?: string | null; category?: string | null; code?: string | null; asset_type?: string | null; measure?: string | null; utility?: string | null };

// Install (asset id), move, or remove (null) one device, with an optional note. Every app's install UI goes through
// this one call.
// D129 option B: `supply` = a new supply point made in `assetId` (a place, or a supply point: a circuit in it), the device
// installed at it.
export async function installDevice(deviceId: string, assetId: string | null, opts: { note?: string; supply?: { name: string; type?: string | null; code?: string | null } } = {}) {
  await registryFetch(`/devices/${deviceId}/installation`, { method: "PUT", body: JSON.stringify({ asset_id: assetId, note: opts.note?.trim() || undefined, supply: opts.supply }) });
}
// Everything a device can be installed in -- shared with Devices' own asset list (same query key).
export const assetTreeQuery = { queryKey: ["registry", "assets"] as const, queryFn: () => registryFetch<TreeNode[]>("/assets"), staleTime: 60_000 };
