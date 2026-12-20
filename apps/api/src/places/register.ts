// D93/D94: one way in for each kind of node in the asset tree (public.assets, one id space):
//   places     -- registerPlace, called by Places only (its managers create the place tree): site > building >
//                 floor > room / zone, and outdoor areas. Sites, buildings and areas may have an outline (boundary).
//   supply     -- registerSupplyPoint (D129): a supply point (a panel, a circuit in it, a tank, a water entrance) in a
//                 place or in another supply point. Created in Places › What's here, Energy / Water › Supply, or while
//                 installing a device (Devices › Installation). No Inventory item; devices installed at it make it measured.
//   D128: registerEquipment registers any THING by its type (@zc8/types categoryOfType): a supply point (delegated to
//                 registerSupplyPoint), a meter (measures, sends nothing), a vehicle (a mobile carrier) or equipment (the
//                 rest). Devices are never things: registerDevice.
//   equipment  -- registerEquipment, called by Inventory and by the apps that model equipment (Irrigation,
//                 Manufacturing, Test benches, the registry API). The database gives every equipment its Inventory
//                 item (trigger inventory.zc8_equipment_item) and starts its placement history (asset_placements).
// Devices are installed on any of them (D86); a device's location follows device -> asset -> place (locate.ts).
import { and, eq, sql } from "drizzle-orm";
import { checkLimit } from "../billing/limits";
import { db } from "../db/client";
import { assets, MAPPED_PLACE_KINDS, PLACE_KINDS, type GeoPolygon, type PlaceKind } from "../db/schema";
import { slugify } from "../lib/slug";
import { categoryOfType, measureOfType, utilityOfEquipmentType } from "@zc8/types";

type Tx = Pick<typeof db, "select" | "insert" | "update" | "execute">;

export class PlaceError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

// Where each place kind may sit (null = at the top, as a site). Areas are outdoor: a field, a parking lot, a rooftop.
export const PLACE_PARENTS: Record<PlaceKind, (PlaceKind | null)[]> = {
  site: [null],
  building: ["site", null],
  floor: ["building"],
  room: ["floor", "building"],
  zone: ["floor", "building", "area"],
  area: ["site", "building", "area", null],
};

async function uniqueSlug(tx: Tx, orgId: string, name: string) {
  const base = slugify(name) || "asset";
  for (let i = 1; i < 500; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    const [hit] = await tx.select({ id: assets.id }).from(assets).where(and(eq(assets.organization_id, orgId), eq(assets.asset_slug, slug)));
    if (!hit) return slug;
  }
  return `${base}-${Bun.randomUUIDv7().slice(-8)}`;
}

async function parentOf(tx: Tx, orgId: string, id: string | null | undefined) {
  if (!id) return null;
  const [p] = await tx.select({ id: assets.id, category: assets.category, type: assets.asset_type }).from(assets).where(and(eq(assets.organization_id, orgId), eq(assets.id, id)));
  if (!p) throw new PlaceError("the parent isn't part of this organization");
  return p;
}

export function placeParentProblem(kind: PlaceKind, parent: { category: string | null; type: string | null } | null): string | null {
  const allowed = PLACE_PARENTS[kind];
  if (!parent) return allowed.includes(null) ? null : `a ${kind} must be inside a ${allowed.filter(Boolean).join(" or ")}`;
  if (parent.category !== "place") return "a place can only be inside another place";
  return allowed.includes(parent.type as PlaceKind) ? null : `a ${kind} can't be inside a ${parent.type ?? "place"} (allowed: ${allowed.map((a) => a ?? "nothing").join(", ")})`;
}

// A place's outline: one closed ring of 3 to 500 [lng, lat] points (the first repeated at the end, or closed here).
export function normalizeBoundary(kind: string, b: unknown): GeoPolygon | null {
  if (b === null || b === undefined) return null;
  if (!(MAPPED_PLACE_KINDS as readonly string[]).includes(kind)) throw new PlaceError(`only a ${MAPPED_PLACE_KINDS.join(", ")} has an outline`);
  const g = b as { type?: unknown; coordinates?: unknown };
  const ring = g?.type === "Polygon" && Array.isArray(g.coordinates) && Array.isArray(g.coordinates[0]) ? (g.coordinates[0] as unknown[]) : null;
  if (!ring) throw new PlaceError("boundary: a GeoJSON Polygon");
  const pts = ring.map((p) => (Array.isArray(p) && p.length >= 2 ? [Number(p[0]), Number(p[1])] : [NaN, NaN]) as [number, number]);
  if (pts.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90)) throw new PlaceError("boundary: [lng, lat] points");
  const first = pts[0]!, last = pts.at(-1)!;
  if (first[0] !== last[0] || first[1] !== last[1]) pts.push([first[0], first[1]]);
  if (pts.length < 4 || pts.length > 501) throw new PlaceError("boundary: 3 to 500 points");
  return { type: "Polygon", coordinates: [pts] };
}

export type PlaceInput = { orgId: string; kind: PlaceKind; name: string; code?: string | null; parentId?: string | null; teamId?: string | null; coords?: unknown; boundary?: unknown };

// D103: a place code as people type it ("a 201", "a_201", "A.201") -> the convention ("A-201"); null when empty.
// Uppercase letters and digits, the hyphen the only separator. Throws a PlaceError when it can't be one.
export const PLACE_CODE = /^[A-Z0-9]+(-[A-Z0-9]+)*$/;
export function normalizePlaceCode(raw: string | null | undefined): string | null {
  const c = (raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase()
    .replace(/[\s_.\/]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (!c) return null;
  if (c.length > 40 || !PLACE_CODE.test(c)) throw new PlaceError("a code is letters and digits, parts joined by a hyphen (A-201)");
  return c;
}

export async function registerPlace(tx: Tx, i: PlaceInput) {
  if (!(PLACE_KINDS as readonly string[]).includes(i.kind)) throw new PlaceError(`kind: one of ${PLACE_KINDS.join(", ")}`);
  const parent = await parentOf(tx, i.orgId, i.parentId);
  const problem = placeParentProblem(i.kind, parent);
  if (problem) throw new PlaceError(problem);
  const over = await checkLimit(i.orgId, "places", tx as never); // D124
  if (over) throw new PlaceError(over);
  const boundary = normalizeBoundary(i.kind, i.boundary);
  const [row] = await tx
    .insert(assets)
    .values({
      organization_id: i.orgId,
      team_id: i.teamId ?? null,
      asset_name: i.name.trim(),
      asset_slug: await uniqueSlug(tx, i.orgId, i.name),
      asset_type: i.kind,
      category: "place",
      code: normalizePlaceCode(i.code),
      parent_asset_id: parent?.id ?? null,
      asset_coords: (i.coords as never) ?? null,
      boundary,
    })
    .returning();
  return row!;
}

// D129: a supply point -- a spot of a supply network in a place (a panel, a tank, a water entrance), or inside another
// supply point (a circuit in a panel). Not property: no Inventory item. Its utility comes from its type (a suggestion)
// or is set later; devices installed at it and meters standing at it make it measured.
export type SupplyPointInput = {
  orgId: string;
  name: string;
  parentId: string;
  teamId?: string | null;
  type?: string | null;
  code?: string | null;
  utility?: "energy" | "water" | "gas" | null;
  measure?: "consumption" | "condition" | null;
  coords?: unknown;
  createdBy?: string | null;
  note?: string | null;
};

export async function registerSupplyPoint(tx: Tx, i: SupplyPointInput) {
  const name = i.name.trim();
  if (!name) throw new PlaceError("a supply point needs a name");
  const type = i.type?.trim().toLowerCase().replace(/\s+/g, "_") || null;
  if (type && categoryOfType(type) !== "supply") throw new PlaceError(`${type} is not a supply point type (a panel, a circuit, a tank, a water entrance...)`);
  const parent = await parentOf(tx, i.orgId, i.parentId);
  if (!parent || (parent.category !== "place" && parent.category !== "supply")) throw new PlaceError("a supply point is in a place (or in another supply point: a circuit in a panel)");
  if (i.createdBy) await tx.execute(sqlSet("zc8.place_by", i.createdBy));
  await tx.execute(sqlSet("zc8.place_note", i.note ?? "supply point created"));
  const [row] = await tx
    .insert(assets)
    .values({
      organization_id: i.orgId,
      team_id: i.teamId ?? null,
      asset_name: name,
      code: normalizePlaceCode(i.code),
      asset_slug: await uniqueSlug(tx, i.orgId, name),
      asset_type: type,
      category: "supply",
      utility: i.utility ?? utilityOfEquipmentType(type),
      // D127/D133: consumption (null) or condition -- from the type when it has one, never chosen against it
      measure: (measureOfType(i.type) ?? i.measure) === "condition" ? "condition" : null,
      parent_asset_id: parent.id,
      asset_coords: (i.coords as never) ?? null,
    })
    .returning();
  return row!;
}

export const EQUIPMENT_VIA = ["inventory", "irrigation", "industry", "testbench", "registry"] as const;
export type EquipmentVia = (typeof EQUIPMENT_VIA)[number];

export type EquipmentInput = {
  orgId: string;
  name: string;
  type?: string | null; // free text: hydrometer, water_tank, pump, vehicle, sprinkler, engine...
  parentId?: string | null; // where it stands: a place, a supply point (a meter), or equipment it sits in
  teamId?: string | null;
  mobile?: boolean;
  coords?: unknown;
  slug?: string;
  via: EquipmentVia;
  createdBy?: string | null;
  note?: string | null;
  code?: string | null; // D129: a supply point's code ("QGBT-A"), formatted like a place's
};

export async function registerEquipment(tx: Tx, i: EquipmentInput) {
  const name = i.name.trim();
  if (!name) throw new PlaceError("equipment needs a name");
  const type = i.type?.trim().toLowerCase().replace(/\s+/g, "_") || null;
  if (type && (PLACE_KINDS as readonly string[]).includes(type)) throw new PlaceError(`"${type}" is a place: places are created in Places`);
  const parent = await parentOf(tx, i.orgId, i.parentId);
  if (parent && parent.category === null) throw new PlaceError("where it stands isn't classified yet (place, supply point or equipment)");
  const category = categoryOfType(type); // D128
  // D129: a supply type makes a supply point (in a place or another supply point)
  if (category === "supply") {
    if (!parent) throw new PlaceError("a supply point is in a place: pick where it is");
    return registerSupplyPoint(tx, { orgId: i.orgId, name, parentId: parent.id, teamId: i.teamId, type, code: i.code, coords: i.coords, createdBy: i.createdBy, note: i.note ?? `registered via ${i.via}` });
  }
  if (category === "vehicle" && parent && parent.category !== "place") throw new PlaceError("a vehicle's home is a place");
  if (category === "meter" && parent && !["supply", "place"].includes(parent.category ?? "")) throw new PlaceError("a meter stands at a supply point (or is kept in a place)");
  const over = await checkLimit(i.orgId, "items", tx as never); // D124: equipment, meters and vehicles get an inventory item
  if (over) throw new PlaceError(over);
  // who and why for the item and the placement history (triggers read them for this transaction)
  if (i.createdBy) await tx.execute(sqlSet("zc8.place_by", i.createdBy));
  await tx.execute(sqlSet("zc8.place_note", i.note ?? `registered via ${i.via}`));
  const [row] = await tx
    .insert(assets)
    .values({
      organization_id: i.orgId,
      team_id: i.teamId ?? null,
      asset_name: name,
      code: normalizePlaceCode(i.code),
      asset_slug: i.slug ?? (await uniqueSlug(tx, i.orgId, name)),
      asset_type: type,
      category,
      mobile: category === "vehicle" || (category === "equipment" && (i.mobile ?? false)),
      parent_asset_id: parent?.id ?? null,
      asset_coords: (i.coords as never) ?? null,
    })
    .returning();
  return row!;
}

const sqlSet = (k: string, v: string) => sql`select set_config(${k}, ${v}, true)`;

// Postgres errors a registration can hit, as user-facing answers.
export function placeFailure(err: unknown): { status: number; error: string } | null {
  if (err instanceof PlaceError) return { status: err.status, error: err.message };
  const e = err as { cause?: { errno?: string; message?: string }; errno?: string; message?: string };
  const code = e?.cause?.errno ?? e?.errno;
  if (code === "23514") return { status: 400, error: e.cause?.message ?? e.message ?? "not allowed by the place rules" };
  if (code === "23503") return { status: 400, error: "team or parent isn't part of this organization" };
  if (code === "23505") return { status: 409, error: /assets_org_code_key/.test(`${e?.cause?.message ?? ""} ${e?.message ?? ""}`) ? "that code is already used by another place" : "something with this name/slug already exists" };
  return null;
}
