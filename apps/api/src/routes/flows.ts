// Flow map API (DECISIONS.md D25) -- per org, needs the `flows` app. A design is a set of nodes
// (buildings/blocks, usually registry assets placed by their coordinates) and directed edges on a
// water or an energy layer; an edge may be bound to the meter that measures it, and then shows its
// live value: energy = that meter's total active power (kW), water = its hydrometer's flow over the
// last hour (m³/h, from the counter and the meter's liters per pulse).
//   GET /api/orgs/:org/flows            design + assets with coordinates + bindable meters
//   PUT /api/orgs/:org/flows            owners/admins: save the design
//   GET /api/orgs/:org/flows/values     live value per bound edge (?metric=power|vi for energy: kW, or "A @ V", D139)
// D108: when the org has a supply tree (src/routes/supply.ts), the design is generated from it (generated: true).
import { Elysia, t } from "elysia";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../db/client";
import { wiredPulseRatios } from "../measure/pulse";
import { orgApps } from "../db/projects/schema";
import { assets, devices, sensors, supplyLinks } from "../db/schema";
import { listMapAssets, placePositions } from "../maps/registry-assets";
import { isDenied, resolveAccess } from "../access/guard";
import { latestValues, listMeters } from "../energy/overview";
import { getWaterSettings, waterUnits } from "../water/overview";
import { readSensors } from "../data/series";
import { usage } from "../reports/templates/meter-bill";
import { oneOf } from "../lib/one-of";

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

async function getDesign(orgId: string, orgSlug?: string): Promise<Design & { generated?: boolean }> {
  const supply = await supplyDesign(orgId, orgSlug);
  if (supply) return { ...supply, generated: true };
  const [row] = await db.select({ config: orgApps.config }).from(orgApps).where(and(eq(orgApps.organizationId, orgId), eq(orgApps.appSlug, "flows")));
  const c = (row?.config ?? {}) as Partial<Design>;
  return { nodes: c.nodes ?? [], edges: c.edges ?? [] };
}


// D135/D139: the Energy flow's chips -- what its lines show: power (total active power, kW) or current at voltage
// ("50 A @ 220 V": the phases' current summed, else the average current; the line-to-neutral voltage, else phase 1, else
// line-to-line). Readings from the last hour only. A meter with a voltage but no current shows the voltage alone.
export const ENERGY_METRICS = ["power", "vi"] as const;
export type EnergyMetric = (typeof ENERGY_METRICS)[number];
const VOLTAGE = ["voltage_u_ln_avg", "voltage_u1", "voltage_u_ll_avg"];
const PHASES = ["current_i1", "current_i2", "current_i3"];
type Live = { value: number; unit: string; at: string; extra?: { value: number; unit: string } };
export async function currentAtVoltage(orgSlug: string, ids: string[]) {
  const out = new Map<string, Live>();
  if (!ids.length) return out;
  const now = new Date();
  const fresh = (p: { t: number; v: number } | undefined): p is { t: number; v: number } => !!p && now.getTime() - p.t < 3_600_000;
  const latest = await latestValues(orgSlug, ids, [...VOLTAGE, ...PHASES, "current_i_avg"], now);
  for (const id of ids) {
    const m = latest.get(id);
    if (!m) continue;
    const volt = VOLTAGE.map((k) => m.get(k)).find(fresh);
    const phases = PHASES.map((k) => m.get(k)).filter(fresh);
    const avg = m.get("current_i_avg");
    const amps = phases.length ? { v: phases.reduce((s, p) => s + p.v, 0), t: Math.max(...phases.map((p) => p.t)) } : fresh(avg) ? avg : null;
    if (amps) out.set(id, { value: amps.v, unit: "A", at: new Date(amps.t).toISOString(), ...(volt ? { extra: { value: volt.v, unit: "V" } } : {}) });
    else if (volt) out.set(id, { value: volt.v, unit: "V", at: new Date(volt.t).toISOString() });
  }
  return out;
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
    const wired = await wiredPulseRatios(wm.map((m) => m.deviceId)); // D133: the wired meter model's ratio first
    for (const m of wm) {
      const lpp = wired.get(m.deviceId) ?? settings.meters[m.deviceId]?.litersPerPulse ?? settings.defaultLitersPerPulse;
      const pts = (pulses.get(m.sensorId) ?? []).filter((x) => x.t >= now.getTime() - 3_600_000);
      if (pts.length >= 2) {
        const hours = (pts.at(-1)!.t - pts[0]!.t) / 3_600_000 || 1;
        out.set(m.deviceId, { value: (usage(pts).total * lpp) / 1000 / hours, unit: "m³/h", at: new Date(pts.at(-1)!.t).toISOString() });
      }
    }
  }
  return out;
}

// D108: when the org has a supply tree, the flow map draws it -- one node per supply point in a supply link, one edge
// per "fed by" link, bound to the device measuring the fed supply point. D135: a node stands where the sensor map puts
// that supply point -- on its device's marker when something measures it (so the lines run through the measurement
// points), else at its place's position (coordinate or a spot inside the outline, like the markers); nodes that still
// share a spot are spread a little. A reservoir (a condition point) hangs on the chain: its edge has no flow value.
async function supplyDesign(orgId: string, orgSlug?: string): Promise<Design | null> {
  const links = await db.select().from(supplyLinks).where(and(eq(supplyLinks.organization_id, orgId), isNull(supplyLinks.valid_to)));
  if (!links.length) return null;
  const ids = [...new Set(links.flatMap((l) => [l.supply_id, l.fed_by]))];
  const [all, markers, places, installed, attributed] = await Promise.all([
    db.select({ id: assets.id, name: assets.asset_name, code: assets.code, utility: assets.utility, measure: assets.measure }).from(assets).where(and(eq(assets.organization_id, orgId), inArray(assets.id, ids))),
    listMapAssets(orgId, null, orgSlug),
    placePositions(orgId, ids),
    db.select({ id: devices.id, at: devices.asset_id }).from(devices).where(and(eq(devices.organization_id, orgId), inArray(devices.asset_id, ids))),
    // a device measuring the supply point through a wired meter or a controller's channel (D128): its sensors are attributed there
    db.selectDistinct({ id: sensors.device_id, at: sensors.asset_id }).from(sensors).where(and(eq(sensors.organization_id, orgId), inArray(sensors.asset_id, ids))),
  ]);
  const byId = new Map(all.map((a) => [a.id, a]));
  const meterOf = new Map<string, string>();
  for (const m of [...attributed, ...installed]) if (m.at) meterOf.set(m.at, m.id); // installed at it wins
  const fedSupplyPoints = new Set(links.map((l) => l.supply_id));
  const taken = new Map<string, number>();
  const nodes: Design["nodes"] = [];
  for (const id of ids) {
    const p = byId.get(id);
    const marker = markers.locations[id];
    const pos = marker ? { lat: marker.lat, lng: marker.lng } : places.get(id);
    if (!p || !pos) continue;
    let { lat, lng } = pos;
    if (!marker) {
      const k = `${lat.toFixed(6)}:${lng.toFixed(6)}`;
      const n = taken.get(k) ?? 0;
      taken.set(k, n + 1);
      const ang = n * 2.4; // golden-angle spiral: unmeasured points on one spot don't sit on top of each other
      const r = n ? 0.00008 * Math.sqrt(n) : 0;
      lat += r * Math.sin(ang);
      lng += r * Math.cos(ang);
    }
    const kind = p.measure === "condition" ? "tank" : fedSupplyPoints.has(id) ? "building" : p.utility === "water" ? "source" : "substation";
    nodes.push({ id, label: p.code ? `${p.code} · ${p.name}` : p.name, assetId: id, kind, lat, lng });
  }
  const placed = new Set(nodes.map((n) => n.id));
  const edges: Design["edges"] = links
    .filter((l) => placed.has(l.supply_id) && placed.has(l.fed_by))
    .map((l) => ({ id: l.id, from: l.fed_by, to: l.supply_id, layer: byId.get(l.supply_id)?.utility === "water" ? ("water" as const) : ("energy" as const), meterDeviceId: meterOf.get(l.supply_id) ?? null }))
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
        getDesign(ctx.orgId, ctx.orgSlug),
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
    async ({ request, set, params, query }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const design = await getDesign(ctx.orgId, ctx.orgSlug);
      const metric = query.metric ?? "power";
      const energyIds = [...new Set(design.edges.filter((e) => e.layer === "energy" && e.meterDeviceId).map((e) => e.meterDeviceId!))];
      const waterIds = [...new Set(design.edges.filter((e) => e.layer === "water" && e.meterDeviceId).map((e) => e.meterDeviceId!))];
      const [live, other] = await Promise.all([liveMeterValues(ctx.orgId, ctx.orgSlug, metric === "power" ? energyIds : [], waterIds), metric === "vi" ? currentAtVoltage(ctx.orgSlug, energyIds) : null]);
      const want = metric === "vi" ? ["A", "V"] : ["kW"];
      const out: Record<string, Live> = {};
      for (const e of design.edges) {
        const v = !e.meterDeviceId ? undefined : e.layer === "energy" ? (other ?? live).get(e.meterDeviceId) : live.get(e.meterDeviceId);
        if (v && ((e.layer === "energy" && want.includes(v.unit)) || (e.layer === "water" && v.unit === "m³/h"))) out[e.id] = v;
      }
      return out;
    },
    {
      params: t.Object({ org: t.String() }),
      query: t.Object({ metric: t.Optional(oneOf(ENERGY_METRICS)) }),
      detail: { summary: "Live value per bound flow edge (energy: ?metric=power|vi, D135/D139)", tags: ["flows"] },
    },
  );
