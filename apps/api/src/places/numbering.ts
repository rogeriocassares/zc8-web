// D125: codes that follow their place's numbering. After a place changes (a building's numbering or code, a floor's
// level), the places below it whose code was the formatted one get the new formatted code; a code typed by hand (not
// what the old format gave) stays. The place itself is set by the caller (its form sends its code).
import { and, eq, inArray } from "drizzle-orm";
import { formattedCode, type CodePlace, type PlaceNumbering } from "@zc8/types";
import { db } from "../db/client";
import { assets } from "../db/schema";
import { placeDetails } from "../db/buildings/schema";

type Tx = Pick<typeof db, "select" | "update">;

export async function codeTree(tx: Tx, orgId: string): Promise<CodePlace[]> {
  const rows = await tx
    .select({ id: assets.id, kind: assets.asset_type, parentId: assets.parent_asset_id, code: assets.code, level: placeDetails.level, number: placeDetails.number, numbering: placeDetails.numbering })
    .from(assets)
    .leftJoin(placeDetails, eq(placeDetails.assetId, assets.id))
    .where(and(eq(assets.organization_id, orgId), eq(assets.category, "place")));
  return rows.map((r) => ({ ...r, kind: r.kind ?? "", level: r.level ?? null, number: r.number ?? null, numbering: (r.numbering as PlaceNumbering | null) ?? null }));
}

// Returns how many codes moved along.
export async function followCodes(tx: Tx, orgId: string, before: CodePlace[], rootId: string): Promise<number> {
  const after = await codeTree(tx, orgId);
  const kids = new Map<string, string[]>();
  for (const p of after) if (p.parentId) kids.set(p.parentId, [...(kids.get(p.parentId) ?? []), p.id]);
  const below: string[] = [];
  for (const q = [...(kids.get(rootId) ?? [])]; q.length; ) {
    const id = q.shift()!;
    below.push(id);
    q.push(...(kids.get(id) ?? []));
  }
  const byId = new Map(after.map((p) => [p.id, p]));
  const changes: { id: string; code: string | null }[] = [];
  for (const id of below) {
    const was = formattedCode(before, id);
    const now = formattedCode(after, id);
    if (was !== now && (byId.get(id)?.code ?? null) === was) changes.push({ id, code: now });
  }
  // two passes: clear first, so codes that swap between places don't trip the per-org unique code on the way
  if (changes.length) await tx.update(assets).set({ code: null }).where(inArray(assets.id, changes.map((c) => c.id)));
  for (const c of changes) if (c.code) await tx.update(assets).set({ code: c.code, updated_at: new Date() }).where(eq(assets.id, c.id));
  return changes.length;
}
