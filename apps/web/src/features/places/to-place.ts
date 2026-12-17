// Places › To place (ToPlace.tsx): its queries, and how many things still have no place (the tab's badge).
import { useQuery } from "@tanstack/react-query";
import { registryFetch } from "@/features/registry/api";
import type { Device } from "@/features/registry/types";

export type Node = { id: string; asset_name: string; asset_type: string | null; category: string | null; code: string | null; parent_asset_id: string | null; measure?: string | null };
export const assetsQuery = { queryKey: ["registry", "assets"] as const, queryFn: () => registryFetch<Node[]>("/assets"), staleTime: 30_000 };
export const devicesQuery = { queryKey: ["registry", "devices"] as const, queryFn: () => registryFetch<Device[]>("/devices") };

export function useToPlaceCount() {
  const a = useQuery(assetsQuery);
  const d = useQuery(devicesQuery);
  return (a.data ?? []).filter((n) => n.category === "equipment" && !n.parent_asset_id).length + (d.data ?? []).filter((x) => !x.asset_id).length;
}
