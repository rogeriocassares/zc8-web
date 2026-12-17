// "It measures" (MeasuresPicker.tsx): where in a place or equipment a device is installed -- directly in it, at one of
// its points, or at a new point from a preset (Inlet, Circuit 2, Level...) or named by hand (D127).
import { POINT_PRESETS, pointPresetsOf, utilityOfEquipmentType, type PointMeasure, type PointPreset } from "@zc8/types";
import { t } from "@/i18n";
import type { TreeNode } from "./install";

export type Measures = { kind: "here" } | { kind: "point"; id: string } | { kind: "preset"; preset: PointPreset; n: string } | { kind: "other"; name: string; measure: PointMeasure };

export const presetName = (preset: PointPreset, n?: string) => `${t(`inventory.equipment.supply.pointNames.${preset}`)}${preset === "circuit" ? ` ${n?.trim() || "1"}` : ""}`;

// Where it starts: equipment -> its usual point; a place -> directly in it (a room's sensor).
export function initialMeasures(target: TreeNode | undefined, points: TreeNode[]): Measures {
  if (!target || target.category !== "equipment") return { kind: "here" };
  const offered = pointPresetsOf(target.asset_type);
  const first = offered[0]!;
  const existing = points.find((p) => p.asset_name.toLowerCase() === presetName(first, "1").toLowerCase());
  return existing ? { kind: "point", id: existing.id } : { kind: "preset", preset: first, n: "1" };
}

// What to send: the asset to install at, and the new point to make (or reuse by name) inside it.
export function installArgs(target: TreeNode, m: Measures): { assetId: string; point?: { name: string; measure: PointMeasure; utility: "energy" | "water" | "gas" | null } } {
  const utility = utilityOfEquipmentType(target.asset_type);
  if (m.kind === "point") return { assetId: m.id };
  if (m.kind === "preset") return { assetId: target.id, point: { name: presetName(m.preset, m.n), measure: POINT_PRESETS[m.preset], utility } };
  if (m.kind === "other" && m.name.trim()) return { assetId: target.id, point: { name: m.name.trim(), measure: m.measure, utility } };
  return { assetId: target.id };
}
