// Helpers of the new-equipment form's measurement points (EquipmentSupply.tsx, D126/D127): the draft, the points a type
// proposes, the suggested upstream point, and saving them once the equipment exists.
import { t } from "@/i18n";
import { registryFetch } from "@/features/registry/api";
import { installDevice } from "@/features/registry/install";
import type { Utility } from "@/features/registry/supply-api";
import { defaultPointsOf, isKnownEquipmentType, utilityOfEquipmentType, type PointMeasure } from "@zc8/types";

export type DraftPoint = { key: string; name: string; measure: PointMeasure; deviceId: string };
export type SupplyDraft = { utility: Utility | ""; points: DraftPoint[]; fedBy: string | null | undefined; serves: boolean };
export const emptySupply: SupplyDraft = { utility: "", points: [], fedBy: undefined, serves: true };

// The supply a type proposes (the shared list); a type typed outside the list, by its words.
export function utilityOfType(type: string): Utility | "" {
  if (isKnownEquipmentType(type)) return utilityOfEquipmentType(type) ?? "";
  const s = type.toLowerCase();
  if (/(electric|panel|painel|qgbt|quadro|transform|energ)/.test(s)) return "energy";
  if (/(water|agua|água|caixa|cistern|reservat|hydrom|hidrom)/.test(s)) return "water";
  if (/\bgas\b|gás/.test(s)) return "gas";
  return "";
}

// The points a new piece of equipment of this type usually has, named after it ("QGBT W · Inlet").
export function proposedPoints(type: string, name: string): DraftPoint[] {
  return defaultPointsOf(type).map((p, i) => ({ key: `p${i}`, name: `${name.trim() || "…"} · ${t(`inventory.equipment.supply.pointNames.${p.name}`)}`, measure: p.measure, deviceId: "" }));
}

type Node = { id: string; category?: string | null; parent_asset_id?: string | null };

// The nearest place at or above `id` (equipment stands in a place; its points serve that place).
export function placeAbove(tree: Node[], id: string | null) {
  const byId = new Map(tree.map((n) => [n.id, n]));
  for (let n = id ? byId.get(id) : undefined, i = 0; n && i < 20; n = n.parent_asset_id ? byId.get(n.parent_asset_id) : undefined, i++) if (n.category === "place") return n.id;
  return null;
}

// Suggested upstream: the nearest consumption point of this utility at or above where the equipment stands.
export function suggestUpstream(tree: Node[], points: { id: string; utility: Utility | null; measure?: PointMeasure }[], utility: Utility | "", parentId: string | null) {
  const byId = new Map(tree.map((n) => [n.id, n]));
  const flowing = points.filter((p) => p.utility === utility && p.measure !== "condition");
  for (let n = parentId ? byId.get(parentId) : undefined, i = 0; n && i < 20; n = n.parent_asset_id ? byId.get(n.parent_asset_id) : undefined, i++) {
    const hit = flowing.find((p) => byId.get(p.id)?.parent_asset_id === n!.id);
    if (hit) return hit.id;
  }
  return null;
}

// After the equipment exists: its points (with the supply when there is one: consumption points are fed and serve, a
// condition is neither), then each point's meter. Returns what didn't go through (the equipment is saved either way).
export async function saveEquipmentSupply(draft: SupplyDraft, equipment: { id: string; name: string }, parentId: string | null): Promise<string | null> {
  const points = draft.points.filter((p) => p.name.trim());
  if (!points.length) return null;
  const tree = await registryFetch<Node[]>("/assets").catch(() => [] as Node[]);
  const served = placeAbove(tree, parentId);
  let fedBy: string | null = null;
  if (draft.utility) {
    fedBy =
      draft.fedBy !== undefined
        ? draft.fedBy
        : suggestUpstream(tree, (await registryFetch<{ points: { id: string; utility: Utility | null; measure?: PointMeasure }[] }>("/supply").catch(() => ({ points: [] }))).points, draft.utility, parentId);
  }
  const failed: string[] = [];
  for (const p of points) {
    try {
      let pointId: string;
      if (draft.utility) {
        const flows = p.measure === "consumption";
        const r = await registryFetch<{ pointId: string }>("/supply/points", {
          method: "POST",
          body: JSON.stringify({
            utility: draft.utility,
            where: { id: equipment.id },
            point: { name: p.name.trim(), measure: p.measure },
            ...(flows ? { fedBy, serves: draft.serves && served ? [served] : [] } : {}),
          }),
        });
        pointId = r.pointId;
      } else {
        pointId = (await registryFetch<{ id: string }>("/points", { method: "POST", body: JSON.stringify({ name: p.name.trim(), parent_id: equipment.id, measure: p.measure }) })).id;
      }
      if (p.deviceId) await installDevice(p.deviceId, pointId, { note: t("inventory.equipment.supply.installNote") });
    } catch (e) {
      failed.push(`${p.name.trim()}: ${(e as Error).message}`);
    }
  }
  return failed.length ? t("inventory.equipment.supply.failed", { error: failed.join("; ") }) : null;
}
