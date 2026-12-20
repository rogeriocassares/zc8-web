// D108/D129: the supply tree's types and query (apps/api src/routes/supply.ts); the views are in Supply.tsx. A supply
// point is a panel, a circuit, a tank, a water entrance; it is measured while a device or meter is at it.
import { EQUIPMENT_TYPES } from "@zc8/types";
import { registryFetch } from "./api";

// D129: the types a supply point can be (a panel, a circuit, a tank, a water entrance...)
export const SUPPLY_TYPES = EQUIPMENT_TYPES.filter((x) => x.role === "supply");

export type Utility = "energy" | "water" | "gas";
export const UTILITIES: Utility[] = ["energy", "water", "gas"];
export type SupplyPoint = {
  id: string;
  name: string;
  code: string | null;
  type: string | null; // D133: its type decides `measure` (measureOfType)
  parentId: string | null; // D141: a place, or the supply point it is inside
  utility: Utility | null;
  // D127: consumption flows (tree, balance); a condition (a level, a pressure) is never fed and never summed
  measure: "consumption" | "condition";
  path: string[];
  fedBy: string | null;
  sort: number | null; // D134: order among siblings (drag and drop); null = after the ordered ones, by name
  serves: { id: string; name: string; code: string | null }[];
  meters: { id: string; model: string; label: string }[];
  channels: number;
  canEdit: boolean;
};
export type Balance = { id: string; fedBy: string | null; value: number | null; children: number; childrenMeasured: number; childrenSum: number | null; unmetered: number | null; unmeteredShare: number | null; over: boolean };

export const supplyQuery = (utility?: Utility) => ({
  queryKey: ["registry", "supply", utility ?? "all"],
  queryFn: () => registryFetch<{ supplyPoints: SupplyPoint[] }>(`/supply${utility ? `?utility=${utility}` : ""}`),
});
