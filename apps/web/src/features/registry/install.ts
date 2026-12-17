// D100: the ONE way a device's location changes (PUT /api/registry/v0.1/devices/:id/installation), shared by every app:
// Devices and Inventory (the Installation panel, Installations.tsx) and Places (a place's devices).
import { registryFetch } from "./api";

export type TreeNode = { id: string; asset_name: string; parent_asset_id?: string | null; category?: string | null; code?: string | null; asset_type?: string | null; measure?: string | null; utility?: string | null };

// Install (asset id), move, or remove (null) one device, with an optional note and a new measurement point inside the
// target. Every app's install UI goes through this one call.
export async function installDevice(deviceId: string, assetId: string | null, opts: { note?: string; point?: { name: string; type?: string | null; measure?: "consumption" | "condition"; utility?: "energy" | "water" | "gas" | null } } = {}) {
  await registryFetch(`/devices/${deviceId}/installation`, { method: "PUT", body: JSON.stringify({ asset_id: assetId, note: opts.note?.trim() || undefined, point: opts.point }) });
}
// Everything a device can be installed in -- shared with Devices' own asset list (same query key).
export const assetTreeQuery = { queryKey: ["registry", "assets"] as const, queryFn: () => registryFetch<TreeNode[]>("/assets"), staleTime: 60_000 };
