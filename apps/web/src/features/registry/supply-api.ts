// D108: the supply tree's types and query (apps/api src/routes/supply.ts); the views are in Supply.tsx.
import { registryFetch } from "./api";

export type Utility = "energy" | "water" | "gas";
export const UTILITIES: Utility[] = ["energy", "water", "gas"];
export type SupplyPoint = {
  id: string;
  name: string;
  code: string | null;
  utility: Utility | null;
  // D127: consumption flows (tree, balance); a condition (a level, a pressure) is never fed and never summed
  measure: "consumption" | "condition";
  path: string[];
  fedBy: string | null;
  serves: { id: string; name: string; code: string | null }[];
  meters: { id: string; model: string; label: string }[];
  channels: number;
  canEdit: boolean;
};
export type Balance = { id: string; fedBy: string | null; value: number | null; children: number; childrenMeasured: number; childrenSum: number | null; unmetered: number | null; unmeteredShare: number | null; over: boolean };

export const supplyQuery = (utility?: Utility) => ({
  queryKey: ["registry", "supply", utility ?? "all"],
  queryFn: () => registryFetch<{ points: SupplyPoint[] }>(`/supply${utility ? `?utility=${utility}` : ""}`),
});
