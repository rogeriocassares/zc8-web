// Flow map API (DECISIONS.md D25) -- per org, needs the `flows` app. A design is a set of nodes
// (buildings/blocks, usually registry assets placed by their coordinates) and directed edges on a
// water or an energy layer; an edge may be bound to the meter that measures it, and then shows its
// live value: energy = that meter's total active power (kW), water = its hydrometer's flow over the
// last hour (m³/h, from the counter and the meter's liters per pulse).
//   GET /api/orgs/:org/flows            design + assets with coordinates + bindable meters
//   PUT /api/orgs/:org/flows            owners/admins: save the design
//   GET /api/orgs/:org/flows/values     live value per bound edge
// D108: when the org has a supply tree (src/routes/supply.ts), the design is generated from it (generated: true).
import { Elysia, t } from "elysia";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../db/client";
import { orgApps } from "../db/projects/schema";
import { assets, devices, pointSupply } from "../db/schema";
import { isDenied, resolveAccess } from "../access/guard";
import { latestValues, listMeters } from "../energy/overview";
import { getWaterSettings, waterUnits } from "../water/overview";
import { readSensors } from "../data/series";
import { usage } from "../reports/templates/meter-bill";

type Set = { status?: number | string };
async function access(request: Request, set: Set, orgSlug: string) {
  const a = await resolveAccess(request, ["flows"], { orgParam: "org" }, { org: orgSlug });
  if (isDenied(a)) {
    set.status = a.status;
    return { error: a.error } as const;
  }
  if (a.kind !== "user") {
    set.status = 400;
    return { error: "flows are per user/org" } as const;
  }
  return { orgId: a.orgId, orgSlug: a.orgSlug, role: a.role };
}

const nodeSchema = t.Object({
  id: t.String({ maxLength: 40 }),
  label: t.String({ maxLength: 80 }),
  assetId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])),
  kind: t.Union([t.Literal("building"), t.Literal("source"), t.Literal("tank"), t.Literal("substation")]),
  lat: t.Number({ minimum: -90, maximum: 90 }),
  lng: t.Number({ minimum: -180, maximum: 180 }),
});
const edgeSchema = t.Object({
  id: t.String({ maxLength: 40 }),
  from: t.String({ maxLength: 40 }),
  to: t.String({ maxLength: 40 }),
  layer: t.Union([t.Literal("water"), t.Literal("energy")]),
  meterDeviceId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])),
  label: t.Optional(t.String({ maxLength: 80 })),
});
const designSchema = t.Object({ nodes: t.Array(nodeSchema, { maxItems: 300 }), edges: t.Array(edgeSchema, { maxItems: 600 }) });
type Design = typeof designSchema.static;

async function getDesign(orgId: string): Promise<Design & { generated?: boolean }> {
  const supply = await supplyDesign(orgId);
  if (supply) return { ...supply, generated: true };
  const [row] = await db.select({ config: orgApps.config }).from(orgApps).where(and(eq(orgApps.organizationId, orgId), eq(orgApps.appSlug, "flows")));
  const c = (row?.config ?? {}) as Partial<Design>;
  return { nodes: c.nodes ?? [], edges: c.edges ?? [] };
}


// Live value per meter: energy = total active power (kW, a reading from the last hour), water = the hydrometer's flow
// over the last hour (m³/h, from the counter and the meter's liters per pulse). Shared with the supply view (D108).
export async function liveMeterValues(orgId: string, orgSlug: string, energyIds: string[], waterIds: string[]) {
  const now = new Date();
  const wantWater = new Set(waterIds);
  const [latest, water, settings] = await Promise.all([energyIds.length ? latestValues(orgSlug, energyIds, ["power_p_total"], now) : new Map(), waterUnits(orgId), getWaterSettings(orgId)]);
  const out = new Map<string, { value: number; unit: string; at: string }>();
  for (const id of energyIds) {
    const p = latest.get(id)?.get("power_p_total");
    if (p && now.getTime() - p.t < 3_600_000) out.set(id, { value: p.v / 1000, unit: "kW", at: new Date(p.t).toISOString() });
  }
  const wm = water.meters.filter((m) => wantWater.has(m.deviceId));
  if (wm.length) {
    const pulses = await readSensors(orgSlug, wm.map((m) => ({ sensorId: m.sensorId, deviceId: m.deviceId, sensorType: "pulse_count" })), new Date(now.getTime() - 2 * 3_600_000), now);
    for (const m of wm) {
      const lpp = settings.meters[m.deviceId]?.litersPerPulse ?? settings.defaultLitersPerPulse;
      const pts = (pulses.get(m.sensorId) ?? []).filter((x) => x.t >= now.getTime() - 3_600_000);
      if (pts.length >= 2) {
        const hours = (pts.at(-1)!.t - pts[0]!.t) / 3_600_000 || 1;
        out.set(m.deviceId, { value: (usage(pts).total * lpp) / 1000 / hours, unit: "m³/h", at: new Date(pts.at(-1)!.t).toISOString() });
      }
    }
  }
  return out;
}

// D108: when the org has a supply tree, the flow map draws it -- one node per measurement point in a supply link
// (placed at the point's coordinates or its nearest located place; points that share a spot are spread a little),
// one edge per "fed by" link, bound to the meter installed at the fed point. Positions can be refined later; the
// tree itself is edited in the supply view, not here.
async function supplyDesign(orgId: string): Promise<Design | null> {
  const links = await db.select().from(pointSupply).where(and(eq(pointSupply.organization_id, orgId), isNull(pointSupply.valid_to)));
  if (!links.length) return null;
  const all = await db.select({ id: assets.id, name: assets.asset_name, code: assets.code, coords: assets.asset_coords, parent: assets.parent_asset_id, utility: assets.utility }).from(assets).where(eq(assets.organization_id, orgId));
  const byId = new Map(all.map((a) => [a.id, a]));
  const located = (id: string) => {
    for (let cur = byId.get(id), n = 0; cur && n < 20; cur = cur.parent ? byId.get(cur.parent) : undefined, n++) {
      const c = cur.coords as { latitude?: number; longitude?: number } | null;
      if (typeof c?.latitude === "number" && typeof c?.longitude === "number") return { lat: c.latitude, lng: c.longitude };
    }
    return null;
  };
  const ids = [...new Set(links.flatMap((l) => [l.point_id, l.fed_by]))];
  const fedPoints = new Set(links.map((l) => l.point_id));
  const meters = await db.select({ id: devices.id, at: devices.asset_id }).from(devices).where(and(eq(devices.organization_id, orgId), inArray(devices.asset_id, ids)));
  const meterOf = new Map(meters.map((m) => [m.at!, m.id]));
  const taken = new Map<string, number>();
  const nodes: Design["nodes"] = [];
  for (const id of ids) {
    const p = byId.get(id);
    const pos = located(id);
    if (!p || !pos) continue;
    const k = `${pos.lat.toFixed(5)}:${pos.lng.toFixed(5)}`;
    const n = taken.get(k) ?? 0;
    taken.set(k, n + 1);
    const ang = n * 2.4; // golden-angle spiral: points on one building don't sit on top of each other
    const r = n ? 0.00008 * Math.sqrt(n) : 0;
    nodes.push({ id, label: p.code ? `${p.code} · ${p.name}` : p.name, assetId: id, kind: fedPoints.has(id) ? "building" : p.utility === "water" ? "source" : "substation", lat: pos.lat + r * Math.sin(ang), lng: pos.lng + r * Math.cos(ang) });
  }
  const placed = new Set(nodes.map((n) => n.id));
  const edges: Design["edges"] = links
    .filter((l) => placed.has(l.point_id) && placed.has(l.fed_by))
    .map((l) => ({ id: l.id, from: l.fed_by, to: l.point_id, layer: byId.get(l.point_id)?.utility === "water" ? ("water" as const) : ("energy" as const), meterDeviceId: meterOf.get(l.point_id) ?? null }))
    .filter((e) => byId.get(e.to)?.utility !== "gas");
  return { nodes, edges };
}

export const flowRoutes = new Elysia()
  .get(
    "/api/orgs/:org/flows",
    async ({ request, set, params }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [design, aRows, energy, water] = await Promise.all([
        getDesign(ctx.orgId),
        db.select({ id: assets.id, name: assets.asset_name, coords: assets.asset_coords }).from(assets).where(eq(assets.organization_id, ctx.orgId)),
        listMeters(ctx.orgId),
        waterUnits(ctx.orgId),
      ]);
      const located = aRows
        .map((a) => ({ id: a.id, name: a.name, c: a.coords as { latitude?: number; longitude?: number } | null }))
        .filter((a) => typeof a.c?.latitude === "number" && typeof a.c?.longitude === "number")
        .map((a) => ({ id: a.id, name: a.name, lat: a.c!.latitude!, lng: a.c!.longitude! }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return {
        design,
        // D108: a design generated from the supply tree is edited in the supply view (Energy / Water Center)
        canEdit: !design.generated && (ctx.role === "owner" || ctx.role === "admin"),
        generated: !!design.generated,
        assets: located,
        meters: {
          energy: energy.filter((m) => m.power).map((m) => ({ deviceId: m.deviceId, label: m.label })),
          water: water.meters.map((m) => ({ deviceId: m.deviceId, label: m.label })),
        },
      };
    },
    { params: t.Object({ org: t.String() }), detail: { summary: "Flow map design", tags: ["flows"] } },
  )
  .put(
    "/api/orgs/:org/flows",
    async ({ request, set, params, body }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      if (ctx.role !== "owner" && ctx.role !== "admin") {
        set.status = 403;
        return { error: "only organization owners and admins can edit the flow map" };
      }
      const ids = new Set(body.nodes.map((n) => n.id));
      const bad = body.edges.find((e) => !ids.has(e.from) || !ids.has(e.to) || e.from === e.to);
      if (bad) {
        set.status = 400;
        return { error: `edge ${bad.id} must connect two different existing nodes` };
      }
      await db.update(orgApps).set({ config: body }).where(and(eq(orgApps.organizationId, ctx.orgId), eq(orgApps.appSlug, "flows")));
      return body;
    },
    { params: t.Object({ org: t.String() }), body: designSchema, detail: { summary: "Save the flow map design", tags: ["flows"] } },
  )
  .get(
    "/api/orgs/:org/flows/values",
    async ({ request, set, params }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const design = await getDesign(ctx.orgId);
      const energyIds = [...new Set(design.edges.filter((e) => e.layer === "energy" && e.meterDeviceId).map((e) => e.meterDeviceId!))];
      const waterIds = [...new Set(design.edges.filter((e) => e.layer === "water" && e.meterDeviceId).map((e) => e.meterDeviceId!))];
      const live = await liveMeterValues(ctx.orgId, ctx.orgSlug, energyIds, waterIds);
      const out: Record<string, { value: number; unit: string; at: string }> = {};
      for (const e of design.edges) {
        const v = e.meterDeviceId ? live.get(e.meterDeviceId) : undefined;
        if (v && ((e.layer === "energy" && v.unit === "kW") || (e.layer === "water" && v.unit === "m³/h"))) out[e.id] = v;
      }
      return out;
    },
    { params: t.Object({ org: t.String() }), detail: { summary: "Live value per bound flow edge", tags: ["flows"] } },
  );
