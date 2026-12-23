// The supply tree (DECISIONS.md D108): what feeds what, per utility (energy, water, gas) -- separate from the place tree
// (where things are). A supply point has a utility, at most one upstream supply point at a time (same utility, no loops),
// kept with dates, and the places it serves. The flow map's lines are drawn from it (src/routes/flows.ts).
//
//   GET /api/registry/v0.1/supply?utility=energy          the supply points of that utility (and those without one yet), their
//                                                          link, the places they serve, the meters measuring them
//   PUT /api/registry/v0.1/supply-points/:id/supply       { utility?, fedBy?, serves?, untree? }  (who may edit the supply point;
//                                                          untree = back to "Not linked yet", D155)
//   PUT /api/registry/v0.1/supply/order                   { fedBy, ids }  the order of one supply point's children (D134:
//                                                          drag and drop; a move to another upstream point is the PUT above)
// D127: a supply point measures a consumption (null / "consumption": kWh, m³ -- fed by, serves, the balance) or a condition
// ("condition": a level, a pressure -- listed with its utility, never feeding, never served, never summed). D135: it may
// hang on the chain -- fed by a consumption point (a reservoir filled from the water entrance), drawn on the flow map.
//   GET /api/registry/v0.1/supply/balance?utility&from&to  per supply point: own consumption, its children's, the unmetered rest
//   GET /api/registry/v0.1/supply/live?utility            per supply point: its meter's live value (kW / m³/h)
//   GET /api/registry/v0.1/supply/readings?ids=a,b         D141: per supply point, every supply reading it has now (power,
//                                                          current, voltage, power factor, energy, flow, level...) with units
//
// Consumption comes from each supply point's meters -- devices installed AT the supply point (a KS3000 at the main inlet) -- read from
// the daily rollups (energy_a_plus kWh; water pulse_count x liters per pulse / 1000 m³) -- and from the sensors attributed
// to it on a controller's channels (a UC100 reading the supply point's meter over RS-485, D109), read per sensor
// (rollups.sensor_days, LAST per sensor). A sensor of a device that is itself installed at the supply point isn't counted twice.
import { Elysia, t } from "elysia";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { db } from "../db/client";
import { assets, devices, meterConfigs, meterModels, modbusChannels, sensors, sensorTypes, supplyLinks, supplyServes } from "../db/schema";
import { latestValues } from "../energy/overview";
import { isDenied, resolveAccess, type Access } from "../access/guard";
import { appView } from "../access/app-view";
import { categoryOfType, measureOfType, utilityOfEquipmentType, type AppSlug } from "@zc8/types";
import { canEditTeamRow, teamRights } from "../access/team-rights";
import { oneOf } from "../lib/one-of";
import { dailyCounter, sensorDailyCounter } from "../data/rollups";
import { lastSensorsFromNats } from "../live/last";
import { getWaterSettings } from "../water/overview";
import { liveMeterValues } from "./flows";
import { placeFailure, registerSupplyPoint } from "../places/register";

export const UTILITIES = ["energy", "water", "gas"] as const;
export type Utility = (typeof UTILITIES)[number];
type Set = { status?: number | string };
const fail = (set: Set, status: number, error: string) => ((set.status = status), { error });

// Read by every app that shows supply (Energy / Water Centers, the map, Places, Inventory, Devices); edits are checked
// per supply point with the team rights of that point.
const SUPPLY_APPS = ["devices", "inventory", "places", "energy", "water", "flows", "maps"] as const;
async function access(request: Request, set: Set): Promise<Extract<Access, { kind: "user" }> | { error: string }> {
  const a = await resolveAccess(request, [...SUPPLY_APPS]);
  if (isDenied(a)) return fail(set, a.status, a.error);
  if (a.kind !== "user") return fail(set, 403, "users only");
  return a;
}

// The app that owns a utility's supply: Energy (electricity, gas) or Water. Its managers -- a team granted the app with
// role manager (Administration › Teams) -- edit that utility's supply, like the org's owners/admins and the supply point's leads.
const appOfUtility = (u: string | null | undefined): AppSlug[] => (u === "water" ? ["water"] : u === "energy" || u === "gas" ? ["energy"] : ["energy", "water"]);
async function managesUtility(a: Extract<Access, { kind: "user" }>, utility: string | null | undefined) {
  for (const app of appOfUtility(utility)) {
    const v = await appView(a, app).catch(() => null);
    if (v && !("status" in v && "error" in v) && v.can("settings")) return true;
  }
  return false;
}

async function openLinks(orgId: string) {
  return db.select({ id: supplyLinks.id, supply: supplyLinks.supply_id, fedBy: supplyLinks.fed_by, since: supplyLinks.valid_from }).from(supplyLinks).where(and(eq(supplyLinks.organization_id, orgId), isNull(supplyLinks.valid_to)));
}

// Would `point` fed by `fedBy` close a loop? Walk up from fedBy through the open links.
export function makesLoop(links: { supply: string; fedBy: string }[], supply: string, fedBy: string): boolean {
  const up = new Map(links.filter((l) => l.supply !== supply).map((l) => [l.supply, l.fedBy]));
  for (let cur: string | undefined = fedBy, n = 0; cur && n < 1000; cur = up.get(cur), n++) if (cur === supply) return true;
  return false;
}

// Sensors on a controller's channels attributed to these supply points, of one type, minus those of devices installed at the
// same supply point (those count as the device).
async function channelSensorsAt(orgId: string, supplyIds: string[], sensorType: string, meters: { id: string; at: string | null }[]) {
  if (!supplyIds.length) return [];
  const rows = await db
    .select({ sensorId: sensors.id, deviceId: sensors.device_id, at: sensors.asset_id })
    .from(sensors)
    .innerJoin(modbusChannels, eq(modbusChannels.sensor_id, sensors.id))
    .where(and(eq(sensors.organization_id, orgId), eq(sensors.sensor_type, sensorType), inArray(sensors.asset_id, supplyIds)));
  const installed = new globalThis.Set(meters.map((m) => `${m.id}|${m.at}`));
  return rows.filter((r): r is typeof r & { at: string } => !!r.at && !installed.has(`${r.deviceId}|${r.at}`));
}

async function supplyPointsOf(orgId: string, utility?: Utility) {
  const rows = await db
    .select({ id: assets.id, name: assets.asset_name, code: assets.code, type: assets.asset_type, utility: assets.utility, measure: assets.measure, parentId: assets.parent_asset_id, ancestors: assets.ancestors, teamId: assets.team_id, sort: assets.supply_sort })
    .from(assets)
    .where(and(eq(assets.organization_id, orgId), eq(assets.category, "supply")));
  return utility ? rows.filter((p) => p.utility === utility || !p.utility) : rows;
}

export const supplyRoutes = new Elysia()
  .get(
    "/api/registry/v0.1/supply",
    async ({ request, set, query }) => {
      const a = await access(request, set);
      if ("error" in a) return a;
      const [supplyPoints, links, serves, names, rights] = await Promise.all([
        supplyPointsOf(a.orgId, query.utility),
        openLinks(a.orgId),
        db.select({ supply: supplyServes.supply_id, place: supplyServes.place_id }).from(supplyServes).where(eq(supplyServes.organization_id, a.orgId)),
        db.select({ id: assets.id, name: assets.asset_name, code: assets.code }).from(assets).where(eq(assets.organization_id, a.orgId)),
        teamRights(a),
      ]);
      const ids = supplyPoints.map((p) => p.id);
      const [meters, channels, invMeters] = ids.length
        ? await Promise.all([
            db.select({ id: devices.id, at: devices.asset_id, model: devices.device_model, serial: devices.serial_number, devEui: devices.dev_eui }).from(devices).where(and(eq(devices.organization_id, a.orgId), inArray(devices.asset_id, ids))),
            db.select({ at: sensors.asset_id, device: sensors.device_id }).from(sensors).where(and(eq(sensors.organization_id, a.orgId), inArray(sensors.asset_id, ids))),
            // D137: Inventory meters standing at the supply point (a Mult-K NG read by a UC100) measure it too
            db
              .select({ id: assets.id, at: assets.parent_asset_id, name: assets.asset_name, type: assets.asset_type, model: meterConfigs.model_code, serial: meterConfigs.serial_number })
              .from(assets)
              .leftJoin(meterConfigs, eq(meterConfigs.meter_id, assets.id))
              .where(and(eq(assets.organization_id, a.orgId), eq(assets.category, "meter"), inArray(assets.parent_asset_id, ids))),
          ])
        : [[], [], []];
      const nameOf = new Map(names.map((n) => [n.id, n]));
      const link = new Map(links.map((l) => [l.supply, l]));
      // the utilities whose supply this person manages through an app grant ("" = a point with no utility yet)
      const managerOf = new globalThis.Set<string>();
      if (await managesUtility(a, "energy")) ["energy", "gas", ""].forEach((u) => managerOf.add(u));
      if (await managesUtility(a, "water")) ["water", ""].forEach((u) => managerOf.add(u));
      return {
        supplyPoints: supplyPoints.map((p) => ({
          id: p.id,
          name: p.name,
          code: p.code,
          type: p.type,
          parentId: p.parentId, // D141: a place, or the supply point it is inside (a circuit's panel)
          utility: p.utility,
          measure: p.measure ?? "consumption",
          path: p.ancestors.map((x) => nameOf.get(x)?.name ?? "?"),
          fedBy: link.get(p.id)?.fedBy ?? null,
          since: link.get(p.id)?.since ?? null,
          sort: p.sort, // D134: order among siblings (null = after the ordered ones, by name)
          serves: serves.filter((s) => s.supply === p.id).map((s) => ({ id: s.place, name: nameOf.get(s.place)?.name ?? "?", code: nameOf.get(s.place)?.code ?? null })),
          meters: [
            ...meters.filter((m) => m.at === p.id).map((m) => ({ id: m.id, model: m.model, label: m.serial ?? m.devEui ?? m.id.slice(0, 8) })),
            ...invMeters.filter((m) => m.at === p.id).map((m) => ({ id: m.id, model: m.model ?? m.type ?? "meter", label: m.serial ?? m.name })),
          ],
          // measured through a controller's channel (a UC100 sensor attributed to this supply point)
          channels: new globalThis.Set(channels.filter((c) => c.at === p.id).map((c) => c.device)).size,
          canEdit: canEditTeamRow(rights, p.teamId) || managerOf.has(p.utility ?? ""),
        })),
      };
    },
    { query: t.Object({ utility: t.Optional(oneOf(UTILITIES)) }), detail: { summary: "The supply tree (D108)", tags: ["registry"] } },
  )
  .put(
    "/api/registry/v0.1/supply-points/:id/supply",
    async ({ request, set, params, body }) => {
      const a = await access(request, set);
      if ("error" in a) return a;
      const [p] = await db.select({ id: assets.id, category: assets.category, type: assets.asset_type, utility: assets.utility, measure: assets.measure, teamId: assets.team_id }).from(assets).where(and(eq(assets.organization_id, a.orgId), eq(assets.id, params.id)));
      if (!p || p.category !== "supply") return fail(set, 404, "supply point not found");
      const target = body.utility !== undefined ? body.utility : p.utility;
      const mayEdit = canEditTeamRow(await teamRights(a), p.teamId) || ((await managesUtility(a, p.utility)) && (await managesUtility(a, target)));
      if (!mayEdit) return fail(set, 403, "only org owners/admins, the supply point's team leads and the managers of its app (Energy / Water) change its supply");
      const utility = body.utility !== undefined ? body.utility : p.utility;
      const links = await openLinks(a.orgId);
      if (body.utility !== undefined && body.utility !== p.utility) {
        // supply points fed by this one must keep the same utility
        const kids = links.filter((l) => l.fedBy === p.id);
        if (kids.length) return fail(set, 409, `${kids.length} supply points are fed by this one: change theirs first`);
      }
      // "Not linked yet" (untree): fed by nothing and out of the top order -- refused while it feeds others
      if (body.untree && links.some((l) => l.fedBy === p.id)) return fail(set, 409, "supply points are fed by this one: move them before taking it out of the tree");
      let fedBy = body.untree ? null : body.fedBy !== undefined ? body.fedBy : (links.find((l) => l.supply === p.id)?.fedBy ?? null);
      if (body.utility !== undefined && body.utility !== p.utility && body.fedBy === undefined) fedBy = null; // a new utility starts at the top
      // D127: a condition supply point never feeds and serves nothing; D135: it may be fed (hangs on the chain, never summed)
      // D133: a typed supply point's measure is its type's
      const typed = measureOfType(p.type);
      if (typed && body.measure !== undefined && body.measure !== typed) return fail(set, 400, `a ${p.type} measures a ${typed}: change its type instead`);
      const measure = body.measure !== undefined ? body.measure : (p.measure ?? "consumption");
      if (measure === "condition") {
        if (body.serves?.length) return fail(set, 400, "a condition supply point (a level, a pressure) serves nothing: it hangs on the chain, it doesn't supply places");
        if (links.some((l) => l.fedBy === p.id)) return fail(set, 409, "supply points are fed by this one: move them before making it a condition supply point");
      }
      if (fedBy) {
        if (!utility) return fail(set, 400, "give the supply point a utility (energy, water, gas) before linking it");
        const [up] = await db.select({ category: assets.category, utility: assets.utility, measure: assets.measure }).from(assets).where(and(eq(assets.organization_id, a.orgId), eq(assets.id, fedBy)));
        if (!up || up.category !== "supply") return fail(set, 400, "a supply point is fed by another supply point");
        if (up.measure === "condition") return fail(set, 400, "a condition supply point (a level, a pressure) feeds nothing");
        if (up.utility !== utility) return fail(set, 400, `the upstream supply point must be ${utility} too`);
        if (fedBy === p.id || makesLoop(links, p.id, fedBy)) return fail(set, 400, "that would make a loop: the upstream supply point is fed (directly or not) by this one");
      }
      if (body.serves?.length) {
        const places = await db.select({ id: assets.id }).from(assets).where(and(eq(assets.organization_id, a.orgId), eq(assets.category, "place"), inArray(assets.id, body.serves)));
        if (places.length !== new globalThis.Set(body.serves).size) return fail(set, 400, "a supply point serves places (sites, buildings, floors, rooms, areas)");
      }
      const current = links.find((l) => l.supply === p.id) ?? null;
      await db.transaction(async (tx) => {
        if (body.utility !== undefined && body.utility !== p.utility) await tx.update(assets).set({ utility: body.utility, updated_at: new Date() }).where(eq(assets.id, p.id));
        if (body.measure !== undefined && body.measure !== (p.measure ?? "consumption")) {
          await tx.update(assets).set({ measure: body.measure === "condition" ? "condition" : null, updated_at: new Date() }).where(eq(assets.id, p.id));
          if (body.measure === "condition") await tx.delete(supplyServes).where(eq(supplyServes.supply_id, p.id));
        }
        if ((current?.fedBy ?? null) !== fedBy) {
          const now = new Date();
          if (current) await tx.update(supplyLinks).set({ valid_to: now }).where(eq(supplyLinks.id, current.id));
          if (fedBy) await tx.insert(supplyLinks).values({ organization_id: a.orgId, supply_id: p.id, fed_by: fedBy, valid_from: now, set_by: a.userId });
        }
        if (body.untree) await tx.update(assets).set({ supply_sort: null, updated_at: new Date() }).where(eq(assets.id, p.id));
        if (body.serves !== undefined) {
          await tx.delete(supplyServes).where(eq(supplyServes.supply_id, p.id));
          const uniq = [...new globalThis.Set(body.serves)];
          if (uniq.length) await tx.insert(supplyServes).values(uniq.map((place) => ({ organization_id: a.orgId, supply_id: p.id, place_id: place })));
        }
      });
      return { ok: true, utility, fedBy, measure };
    },
    {
      params: t.Object({ id: t.String({ format: "uuid" }) }),
      body: t.Object({
        utility: t.Optional(t.Union([oneOf(UTILITIES), t.Null()])),
        fedBy: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])),
        serves: t.Optional(t.Array(t.String({ format: "uuid" }), { maxItems: 500 })),
        measure: t.Optional(oneOf(["consumption", "condition"])),
        // D155: back to "Not linked yet" -- fed by nothing, out of the tree's top order
        untree: t.Optional(t.Boolean()),
      }),
      detail: { summary: "Set a supply point's utility, upstream supply point and served places (D108), consumption or condition (D127)", tags: ["registry"] },
    },
  )
  .put(
    "/api/registry/v0.1/supply/order",
    async ({ request, set, body }) => {
      const a = await access(request, set);
      if ("error" in a) return a;
      const ids = [...new globalThis.Set(body.ids)];
      const [rows, links, rights] = await Promise.all([
        db.select({ id: assets.id, category: assets.category, utility: assets.utility, teamId: assets.team_id }).from(assets).where(and(eq(assets.organization_id, a.orgId), inArray(assets.id, ids))),
        openLinks(a.orgId),
        teamRights(a),
      ]);
      const up = new Map(links.map((l) => [l.supply, l.fedBy]));
      if (rows.length !== ids.length || rows.some((r) => r.category !== "supply" || (up.get(r.id) ?? null) !== body.fedBy)) return fail(set, 400, "every id must be a supply point fed directly by that supply point (or at the top)");
      for (const r of rows) if (!canEditTeamRow(rights, r.teamId) && !(await managesUtility(a, r.utility))) return fail(set, 403, "only org owners/admins, the supply points' team leads and the managers of their app (Energy / Water) order them");
      await db.transaction(async (tx) => {
        for (const [i, id] of ids.entries()) await tx.update(assets).set({ supply_sort: i }).where(and(eq(assets.organization_id, a.orgId), eq(assets.id, id)));
      });
      return { ok: true };
    },
    {
      body: t.Object({ fedBy: t.Union([t.String({ format: "uuid" }), t.Null()]), ids: t.Array(t.String({ format: "uuid" }), { minItems: 1, maxItems: 1000 }) }),
      detail: { summary: "Order one supply point's children in the supply tree (D134)", tags: ["registry"] },
    },
  )
  .get(
    "/api/registry/v0.1/supply/balance",
    async ({ request, set, query }) => {
      const a = await access(request, set);
      if ("error" in a) return a;
      if (query.utility === "gas") return fail(set, 400, "gas meters aren't summed yet");
      // D127: only what flows adds up
      const supplyPoints = (await supplyPointsOf(a.orgId, query.utility)).filter((p) => p.utility === query.utility && p.measure !== "condition");
      const links = await openLinks(a.orgId);
      const ids = supplyPoints.map((p) => p.id);
      const meters = ids.length ? await db.select({ id: devices.id, at: devices.asset_id }).from(devices).where(and(eq(devices.organization_id, a.orgId), inArray(devices.asset_id, ids))) : [];
      const org = { orgId: a.orgId, orgSlug: a.orgSlug };
      const sensorType = query.utility === "energy" ? "energy_a_plus" : "pulse_count";
      const channels = await channelSensorsAt(a.orgId, ids, sensorType, meters);
      const water = query.utility === "water" ? await getWaterSettings(a.orgId) : null;
      // D130: a pulse device wired to a meter counts that meter model's litres per pulse (its emitter's), before the Water
      // settings. Pulses stay as sent; only reads turn them into m³.
      const lpp = new Map<string, number>();
      if (water && ids.length) {
        const wired = await db
          .selectDistinct({ device: sensors.device_id, lpp: meterModels.liters_per_pulse })
          .from(sensors)
          .innerJoin(meterConfigs, eq(meterConfigs.meter_id, sensors.meter_id))
          .innerJoin(meterModels, eq(meterModels.code, meterConfigs.model_code))
          .where(and(eq(sensors.organization_id, a.orgId), eq(sensors.sensor_type, sensorType), inArray(sensors.asset_id, ids)));
        for (const w of wired) if (w.lpp !== null) lpp.set(w.device, Number(w.lpp));
      }
      // device's (or controller's) pulses -> m³, kWh as is
      const toUnit = (sum: number, dev: string) => (water ? (sum * (lpp.get(dev) ?? water.meters[dev]?.litersPerPulse ?? water.defaultLitersPerPulse)) / 1000 : sum);
      const total = (days: Map<string, number> | undefined) => [...(days?.values() ?? [])].reduce((s, v) => s + v, 0);
      const [byDevice, bySensor] = await Promise.all([
        meters.length ? dailyCounter(org, meters.map((m) => m.id), sensorType, query.from, query.to) : new Map<string, Map<string, number>>(),
        channels.length ? sensorDailyCounter(org, channels, sensorType, query.from, query.to) : new Map<string, Map<string, number>>(),
      ]);
      const own = new Map<string, number | null>();
      for (const p of supplyPoints) {
        const ms = meters.filter((m) => m.at === p.id);
        const cs = channels.filter((c) => c.at === p.id);
        own.set(
          p.id,
          ms.length || cs.length
            ? ms.reduce((s, m) => s + toUnit(total(byDevice.get(m.id)), m.id), 0) + cs.reduce((s, c) => s + toUnit(total(bySensor.get(c.sensorId.toLowerCase())), c.deviceId), 0)
            : null,
        );
      }
      const kids = (id: string) => links.filter((l) => l.fedBy === id && own.has(l.supply)).map((l) => l.supply);
      return {
        utility: query.utility,
        unit: query.utility === "energy" ? "kWh" : "m³",
        from: query.from,
        to: query.to,
        supplyPoints: supplyPoints.map((p) => {
          const children = kids(p.id);
          const measured = children.filter((c) => own.get(c) !== null);
          const childSum = measured.reduce((s, c) => s + (own.get(c) ?? 0), 0);
          const mine = own.get(p.id) ?? null;
          const unmetered = mine === null || !children.length ? null : mine - childSum;
          return {
            id: p.id,
            fedBy: links.find((l) => l.supply === p.id)?.fedBy ?? null,
            value: mine,
            children: children.length,
            childrenMeasured: measured.length,
            childrenSum: children.length ? childSum : null,
            unmetered,
            unmeteredShare: unmetered !== null && mine ? unmetered / mine : null,
            // children add up to more than their parent: a wrong meter, multiplier or wiring
            over: unmetered !== null && mine !== null && unmetered < -0.02 * Math.max(mine, 1),
          };
        }),
      };
    },
    {
      query: t.Object({ utility: oneOf(UTILITIES), from: t.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }), to: t.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }) }),
      detail: { summary: "Supply balance per supply point: own, children, unmetered (D108)", tags: ["registry"] },
    },
  )
  .get(
    "/api/registry/v0.1/supply/live",
    async ({ request, set, query }) => {
      const a = await access(request, set);
      if ("error" in a) return a;
      const supplyPoints = (await supplyPointsOf(a.orgId, query.utility)).filter((p) => p.utility === query.utility);
      const ids = supplyPoints.map((p) => p.id);
      const meters = ids.length ? await db.select({ id: devices.id, at: devices.asset_id }).from(devices).where(and(eq(devices.organization_id, a.orgId), inArray(devices.asset_id, ids))) : [];
      // energy: also the power of the meters read through a controller (per sensor, from LAST)
      const channels = query.utility === "energy" ? await channelSensorsAt(a.orgId, ids, "power_p_total", meters) : [];
      const now = new Date();
      const [live, perSensor] = await Promise.all([
        liveMeterValues(a.orgId, a.orgSlug, query.utility === "energy" ? meters.map((m) => m.id) : [], query.utility === "water" ? meters.map((m) => m.id) : []),
        lastSensorsFromNats(a.orgSlug, channels, ["power_p_total"], now, 3_600_000),
      ]);
      const out: Record<string, { value: number; unit: string; at: string }> = {};
      for (const p of supplyPoints) {
        const fromChannels = channels
          .filter((c) => c.at === p.id)
          .map((c) => perSensor.get(c.sensorId.toLowerCase())?.get("power_p_total"))
          .filter((v) => !!v)
          .map((v) => ({ value: v!.v / 1000, unit: "kW", at: new Date(v!.t).toISOString() }));
        const vs = [...meters.filter((m) => m.at === p.id).map((m) => live.get(m.id)), ...fromChannels].filter((v): v is { value: number; unit: string; at: string } => !!v);
        if (vs.length) out[p.id] = { value: vs.reduce((s, v) => s + v.value, 0), unit: vs[0]!.unit, at: vs.map((v) => v.at).sort().at(-1)! };
      }
      return out;
    },
    { query: t.Object({ utility: oneOf(UTILITIES) }), detail: { summary: "Live value per supply point (D108)", tags: ["registry"] } },
  )
  // D141: everything a supply point's meters read now -- devices installed at it (their newest value per type) and sensors
  // attributed to it through a controller or a wired meter (per sensor, from LAST): every type that can join a supply
  // tree (sensor_types.supply_utility), with its unit. The map's building panel shows them per supply point.
  .get(
    "/api/registry/v0.1/supply/readings",
    async ({ request, set, query }) => {
      const a = await access(request, set);
      if ("error" in a) return a;
      const ids = [...new globalThis.Set(query.ids.split(",").map((x) => x.trim()).filter((x) => /^[0-9a-f-]{36}$/i.test(x)))].slice(0, 200);
      if (!ids.length) return {};
      const [points, types] = await Promise.all([
        db.select({ id: assets.id }).from(assets).where(and(eq(assets.organization_id, a.orgId), eq(assets.category, "supply"), inArray(assets.id, ids))),
        db.select({ code: sensorTypes.code, unit: sensorTypes.unit }).from(sensorTypes).where(isNotNull(sensorTypes.supply_utility)),
      ]);
      const own = points.map((p) => p.id);
      if (!own.length) return {};
      const unitOf = new Map(types.map((x) => [x.code, x.unit]));
      const codes = types.map((x) => x.code);
      const [installed, attributed] = await Promise.all([
        db.select({ id: devices.id, at: devices.asset_id }).from(devices).where(and(eq(devices.organization_id, a.orgId), inArray(devices.asset_id, own))),
        db.select({ sensorId: sensors.id, deviceId: sensors.device_id, at: sensors.asset_id, type: sensors.sensor_type }).from(sensors).where(and(eq(sensors.organization_id, a.orgId), inArray(sensors.asset_id, own), inArray(sensors.sensor_type, codes))),
      ]);
      const now = new Date();
      const viaInstalled = new globalThis.Set(installed.map((d) => `${d.id}|${d.at}`));
      const channelSensors = attributed.filter((x) => !viaInstalled.has(`${x.deviceId}|${x.at}`));
      const [byDevice, bySensor] = await Promise.all([
        installed.length ? latestValues(a.orgSlug, installed.map((d) => d.id), codes, now) : new Map<string, Map<string, { v: number; t: number }>>(),
        lastSensorsFromNats(a.orgSlug, channelSensors.map((x) => ({ sensorId: x.sensorId, deviceId: x.deviceId })), codes, now, 6 * 3_600_000),
      ]);
      const out: Record<string, { at: number; values: Record<string, { v: number; t: number; unit: string | null }> }> = {};
      const put = (id: string, type: string, x: { v: number; t: number }) => {
        const e = (out[id] ??= { at: 0, values: {} });
        const prev = e.values[type];
        if (!prev || prev.t < x.t) e.values[type] = { v: x.v, t: x.t, unit: unitOf.get(type) ?? null };
        e.at = Math.max(e.at, x.t);
      };
      for (const d of installed) for (const [type, x] of byDevice.get(d.id) ?? []) if (unitOf.has(type)) put(d.at!, type, x);
      for (const c of channelSensors) {
        const x = bySensor.get(c.sensorId.toLowerCase())?.get(c.type);
        if (x) put(c.at!, c.type, x);
      }
      return out;
    },
    { query: t.Object({ ids: t.String({ maxLength: 8000 }) }), detail: { summary: "Every supply reading per supply point, now (D141)", tags: ["registry"] } },
  )
  // D129: a new supply point -- in a place (a panel, a tank, a water entrance) or in another supply point (a circuit in a
  // panel) -- with its type, code, utility, what feeds it and the places it serves, in one transaction. Places › What's
  // here and Energy / Water › Supply › Add supply point use it. Devices are installed at it afterwards (PUT
  // /devices/:id/installation, D100); it is measured from then on.
  .post(
    "/api/registry/v0.1/supply-points",
    async ({ request, set, body }) => {
      const a = await access(request, set);
      if ("error" in a) return a;
      const rows = await db.select({ id: assets.id, category: assets.category, teamId: assets.team_id, utility: assets.utility, measure: assets.measure }).from(assets).where(eq(assets.organization_id, a.orgId));
      const byId = new Map(rows.map((r) => [r.id, r]));
      const parent = byId.get(body.parentId);
      if (!parent || (parent.category !== "place" && parent.category !== "supply")) return fail(set, 400, "a supply point is in a place (or in another supply point: a circuit in a panel)");
      if (body.type && categoryOfType(body.type) !== "supply") return fail(set, 400, `${body.type} is not a supply point type (a panel, a circuit, a tank, a water entrance...)`);
      const utility = body.utility ?? utilityOfEquipmentType(body.type) ?? (parent.category === "supply" ? parent.utility : null);
      const rights = await teamRights(a);
      if (!(await managesUtility(a, utility)) && !canEditTeamRow(rights, parent.teamId ?? null)) return fail(set, 403, "only org owners/admins, the place's team leads and the managers of the utility's app (Energy / Water) add supply points");
      const condition = (measureOfType(body.type) ?? body.measure) === "condition"; // D133: the type decides
      if (condition && body.serves?.length) return fail(set, 400, "a condition supply point (a level, a pressure) serves nothing: it hangs on the chain, it doesn't supply places"); // D135: it may be fed
      if (body.fedBy) {
        const up = byId.get(body.fedBy);
        if (!up || up.category !== "supply") return fail(set, 400, "a supply point is fed by another supply point");
        if (up.measure === "condition") return fail(set, 400, "a condition supply point (a level, a pressure) feeds nothing");
        if (!utility || up.utility !== utility) return fail(set, 400, `the upstream supply point must be ${utility ?? "of the same utility"} too`);
      }
      const serves = [...new globalThis.Set(body.serves ?? [])];
      if (serves.some((id) => byId.get(id)?.category !== "place")) return fail(set, 400, "a supply point serves places (sites, buildings, floors, rooms, areas)");
      try {
        const out = await db.transaction(async (tx) => {
          const sp = await registerSupplyPoint(tx, { orgId: a.orgId, name: body.name, parentId: parent.id, teamId: parent.teamId ?? null, type: body.type ?? null, code: body.code ?? null, utility, measure: body.measure ?? null, createdBy: a.userId });
          if (body.fedBy) await tx.insert(supplyLinks).values({ organization_id: a.orgId, supply_id: sp.id, fed_by: body.fedBy, valid_from: new Date(), set_by: a.userId });
          if (serves.length) await tx.insert(supplyServes).values(serves.map((place) => ({ organization_id: a.orgId, supply_id: sp.id, place_id: place })));
          return sp;
        });
        set.status = 201;
        return out;
      } catch (e) {
        const f = placeFailure(e);
        if (!f) throw e;
        return fail(set, f.status, f.status === 409 ? "that code or name is already used" : f.error);
      }
    },
    {
      body: t.Object({
        name: t.String({ minLength: 1, maxLength: 120 }),
        parentId: t.String({ format: "uuid" }),
        type: t.Optional(t.Union([t.String({ maxLength: 60 }), t.Null()])),
        code: t.Optional(t.Union([t.String({ maxLength: 40 }), t.Null()])),
        utility: t.Optional(t.Union([oneOf(UTILITIES), t.Null()])),
        measure: t.Optional(oneOf(["consumption", "condition"])),
        fedBy: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])),
        serves: t.Optional(t.Array(t.String({ format: "uuid" }), { maxItems: 500 })),
      }),
      detail: { summary: "Create a supply point: where, type, code, utility, what feeds it, what it serves (D129)", tags: ["registry"] },
    },
  );
