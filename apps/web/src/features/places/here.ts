// Places' "What's here" (WhatsHere.tsx): the registry's tree and devices, and how to describe where something is.
import { registryFetch } from "@/features/registry/api";
import type { Device } from "@/features/registry/types";

export type Node = { id: string; asset_name: string; asset_type: string | null; category: string | null; code: string | null; parent_asset_id: string | null; measure?: string | null; utility?: string | null; pipe_dn?: number | null };
export const assetsQuery = { queryKey: ["registry", "assets"] as const, queryFn: () => registryFetch<Node[]>("/assets"), staleTime: 30_000 };
export const devicesQuery = { queryKey: ["registry", "devices"] as const, queryFn: () => registryFetch<Device[]>("/devices") };

export const deviceLabel = (d: Device) => `${d.device_model.toUpperCase()} · ${d.serial_number ?? d.dev_eui ?? d.gateway_id ?? d.id.slice(0, 8)}`;

export function pathOf(byId: Map<string, Node>, id: string | null | undefined) {
  const out: string[] = [];
  for (let n = id ? byId.get(id) : undefined, i = 0; n && i < 20; n = n.parent_asset_id ? byId.get(n.parent_asset_id) : undefined, i++) out.unshift(n.code ? `${n.code} · ${n.asset_name}` : n.asset_name);
  return out.join(" › ");
}
