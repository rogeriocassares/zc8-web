import { queryOptions } from "@tanstack/react-query";
import { API_URL, apiFetch } from "./api";

// Flow map API (apps/api/src/routes/flows.ts; DECISIONS.md D25).

export type FlowLayer = "water" | "energy";
export type NodeKind = "building" | "source" | "tank" | "substation";
export type FlowNode = { id: string; label: string; assetId?: string | null; kind: NodeKind; lat: number; lng: number };
export type FlowEdge = { id: string; from: string; to: string; layer: FlowLayer; meterDeviceId?: string | null; label?: string };
export type FlowDesign = { nodes: FlowNode[]; edges: FlowEdge[] };
export type FlowData = {
  design: FlowDesign;
  canEdit: boolean;
  // D108: the lines come from the supply tree (Energy / Water Center › Supply), not a hand-drawn design
  generated?: boolean;
  assets: { id: string; name: string; lat: number; lng: number }[];
  meters: Record<FlowLayer, { deviceId: string; label: string }[]>;
};
// extra: a second reading on the same line (D139: the voltage of "50 A @ 220 V")
export type FlowValues = Record<string, { value: number; unit: string; at: string; extra?: { value: number; unit: string } }>;

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `${res.status}`);
  return res.json() as Promise<T>;
}
export const flowsQuery = (org: string) =>
  queryOptions({ queryKey: ["flows", org], queryFn: async () => json<FlowData>(await apiFetch(`${API_URL}/api/orgs/${org}/flows`)) });
// D135: what the Energy flow's lines show (chips on the map's Energy layer)
// D139: power (kW), or current at voltage ("50 A @ 220 V") -- one option for both
export type EnergyMetric = "power" | "vi";
export const ENERGY_METRICS: EnergyMetric[] = ["power", "vi"];
export const flowValuesQuery = (org: string, metric: EnergyMetric = "power") =>
  queryOptions({ queryKey: ["flows", org, "values", metric], queryFn: async () => json<FlowValues>(await apiFetch(`${API_URL}/api/orgs/${org}/flows/values?metric=${metric}`)), refetchInterval: 30_000 });
export async function saveFlows(org: string, design: FlowDesign) {
  return json<FlowDesign>(await apiFetch(`${API_URL}/api/orgs/${org}/flows`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(design) }));
}
export const LAYER_COLOR: Record<FlowLayer, string> = { water: "#38bdf8", energy: "#facc15" };
export const FLOW_KINDS: NodeKind[] = ["building", "source", "tank", "substation"];
export const flowUid = (p: string) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
