// The supply tree (DECISIONS.md D108): what feeds what, per utility (energy, water, gas) -- separate from the place tree
// (where things are). A measurement point has a utility, at most one upstream point at a time (same utility, no loops),
// kept with dates, and the places it serves. The flow map's lines are drawn from it (src/routes/flows.ts).
//
//   GET /api/registry/v0.1/supply?utility=energy          the points of that utility (and those without one yet), their
//                                                          link, the places they serve, the meters measuring them
//   PUT /api/registry/v0.1/points/:id/supply              { utility?, fedBy?, serves? }  (who may edit the point)
//   GET /api/registry/v0.1/supply/balance?utility&from&to  per point: own consumption, its children's, the unmetered rest
//   GET /api/registry/v0.1/supply/live?utility            per point: its meter's live value (kW / m³/h)
//
// Consumption comes from each point's meters -- devices installed AT the point (a KS3000 at the main inlet) -- read from
// the daily rollups (energy_a_plus kWh; water pulse_count x liters per pulse / 1000 m³) -- and from the sensors attributed
// to it on a controller's channels (a UC100 reading the point's meter over RS-485, D109), read per sensor
// (rollups.sensor_days, LAST per sensor). A sensor of a device that is itself installed at the point isn't counted twice.
import { Elysia, t } from "elysia";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../db/client";
import { assets, devices, modbusChannels, pointServes, pointSupply, sensors } from "../db/schema";
import { isDenied, resolveAccess, type Access } from "../access/guard";
import { canEditTeamRow, teamRights } from "../access/team-rights";
import { oneOf } from "../lib/one-of";
import { dailyCounter, sensorDailyCounter } from "../data/rollups";
import { lastSensorsFromNats } from "../live/last";
import { getWaterSettings } from "../water/overview";
import { liveMeterValues } from "./flows";

export const UTILITIES = ["energy", "water", "gas"] as const;
export type Utility = (typeof UTILITIES)[number];
type Set = { status?: number | string };
const fail = (set: Set, status: number, error: string) => ((set.status = status), { error });

// Read by every app that shows supply (Energy / Water Centers, the map, Places, Inventory, Devices); edits are checked
// per point with the team rights of that point.
const SUPPLY_APPS = ["devices", "inventory", "places", "energy", "water", "flows", "maps"] as const;
async function access(request: Request, set: Set): Promise<Extract<Access, { kind: "user" }> | { error: string }> {
  const a = await resolveAccess(request, [...SUPPLY_APPS]);
  if (isDenied(a)) return fail(set, a.status, a.error);
  if (a.kind !== "user") return fail(set, 403, "users only");
  return a;
}

async function openLinks(orgId: string) {
  return db.select({ id: pointSupply.id, point: pointSupply.point_id, fedBy: pointSupply.fed_by, since: pointSupply.valid_from }).from(pointSupply).where(and(eq(pointSupply.organization_id, orgId), isNull(pointSupply.valid_to)));
}

// Would `point` fed by `fedBy` close a loop? Walk up from fedBy through the open links.
export function makesLoop(links: { point: string; fedBy: string }[], point: string, fedBy: string): boolean {
  const up = new Map(links.filter((l) => l.point !== point).map((l) => [l.point, l.fedBy]));
  for (let cur: string | undefined = fedBy, n = 0; cur && n < 1000; cur = up.get(cur), n++) if (cur === point) return true;
  return false;
}

// Sensors on a controller's channels attributed to these points, of one type, minus those of devices installed at the
// same point (those count as the device).
async function channelSensorsAt(orgId: string, pointIds: string[], sensorType: string, meters: { id: string; at: string | null }[]) {
  if (!pointIds.length) return [];
  const rows = await db
    .select({ sensorId: sensors.id, deviceId: sensors.device_id, at: sensors.asset_id })
    .from(sensors)
    .innerJoin(modbusChannels, eq(modbusChannels.sensor_id, sensors.id))
    .where(and(eq(sensors.organization_id, orgId), eq(sensors.sensor_type, sensorType), inArray(sensors.asset_id, pointIds)));
  const installed = new globalThis.Set(meters.map((m) => `${m.id}|${m.at}`));
  return rows.filter((r): r is typeof r & { at: string } => !!r.at && !installed.has(`${r.deviceId}|${r.at}`));
}

async function pointsOf(orgId: string, utility?: Utility) {
  const rows = await db
    .select({ id: assets.id, name: assets.asset_name, code: assets.code, utility: assets.utility, parentId: assets.parent_asset_id, ancestors: assets.ancestors, teamId: assets.team_id })
    .from(assets)
    .where(and(eq(assets.organization_id, orgId), eq(assets.category, "point")));
  return utility ? rows.filter((p) => p.utility === utility || !p.utility) : rows;
}

export const supplyRoutes = new Elysia()
  .get(
    "/api/registry/v0.1/supply",
    async ({ request, set, query }) => {
      const a = await access(request, set);
      if ("error" in a) return a;
      const [points, links, serves, names, rights] = await Promise.all([
        pointsOf(a.orgId, query.utility),
        openLinks(a.orgId),
        db.select({ point: pointServes.point_id, place: pointServes.place_id }).from(pointServes).where(eq(pointServes.organization_id, a.orgId)),
        db.select({ id: assets.id, name: assets.asset_name, code: assets.code }).from(assets).where(eq(assets.organization_id, a.orgId)),
        teamRights(a),
      ]);
      const ids = points.map((p) => p.id);
      const [meters, channels] = ids.length
        ? await Promise.all([
            db.select({ id: devices.id, at: devices.asset_id, model: devices.device_model, serial: devices.serial_number, devEui: devices.dev_eui }).from(devices).where(and(eq(devices.organization_id, a.orgId), inArray(devices.asset_id, ids))),
            db.select({ at: sensors.asset_id, device: sensors.device_id }).from(sensors).where(and(eq(sensors.organization_id, a.orgId), inArray(sensors.asset_id, ids))),
          ])
        : [[], []];
      const nameOf = new Map(names.map((n) => [n.id, n]));
      const link = new Map(links.map((l) => [l.point, l]));
      return {
        points: points.map((p) => ({
          id: p.id,
          name: p.name,
          code: p.code,
          utility: p.utility,
          path: p.ancestors.map((x) => nameOf.get(x)?.name ?? "?"),
          fedBy: link.get(p.id)?.fedBy ?? null,
          since: link.get(p.id)?.since ?? null,
          serves: serves.filter((s) => s.point === p.id).map((s) => ({ id: s.place, name: nameOf.get(s.place)?.name ?? "?", code: nameOf.get(s.place)?.code ?? null })),
          meters: meters.filter((m) => m.at === p.id).map((m) => ({ id: m.id, model: m.model, label: m.serial ?? m.devEui ?? m.id.slice(0, 8) })),
          // measured through a controller's channel (a UC100 sensor attributed to this point)
          channels: new globalThis.Set(channels.filter((c) => c.at === p.id).map((c) => c.device)).size,
          canEdit: canEditTeamRow(rights, p.teamId),
        })),
      };
    },
    { query: t.Object({ utility: t.Optional(oneOf(UTILITIES)) }), detail: { summary: "The supply tree (D108)", tags: ["registry"] } },
  )
  .put(
    "/api/registry/v0.1/points/:id/supply",
    async ({ request, set, params, body }) => {
      const a = await access(request, set);
      if ("error" in a) return a;
      const [p] = await db.select({ id: assets.id, category: assets.category, utility: assets.utility, teamId: assets.team_id }).from(assets).where(and(eq(assets.organization_id, a.orgId), eq(assets.id, params.id)));
      if (!p || p.category !== "point") return fail(set, 404, "measurement point not found");
      if (!canEditTeamRow(await teamRights(a), p.teamId)) return fail(set, 403, "only org owners/admins and the point's team leads change its supply");
      const utility = body.utility !== undefined ? body.utility : p.utility;
      const links = await openLinks(a.orgId);
      if (body.utility !== undefined && body.utility !== p.utility) {
        // points fed by this one must keep the same utility
        const kids = links.filter((l) => l.fedBy === p.id);
        if (kids.length) return fail(set, 409, `${kids.length} points are fed by this one: change theirs first`);
      }
      let fedBy = body.fedBy !== undefined ? body.fedBy : (links.find((l) => l.point === p.id)?.fedBy ?? null);
      if (body.utility !== undefined && body.utility !== p.utility && body.fedBy === undefined) fedBy = null; // a new utility starts at the top
      if (fedBy) {
        if (!utility) return fail(set, 400, "give the point a utility (energy, water, gas) before linking it");
        const [up] = await db.select({ category: assets.category, utility: assets.utility }).from(assets).where(and(eq(assets.organization_id, a.orgId), eq(assets.id, fedBy)));
        if (!up || up.category !== "point") return fail(set, 400, "a point is fed by another measurement point");
        if (up.utility !== utility) return fail(set, 400, `the upstream point must be ${utility} too`);
        if (fedBy === p.id || makesLoop(links, p.id, fedBy)) return fail(set, 400, "that would make a loop: the upstream point is fed (directly or not) by this one");
      }
      if (body.serves?.length) {
        const places = await db.select({ id: assets.id }).from(assets).where(and(eq(assets.organization_id, a.orgId), eq(assets.category, "place"), inArray(assets.id, body.serves)));
        if (places.length !== new globalThis.Set(body.serves).size) return fail(set, 400, "a point serves places (sites, buildings, floors, rooms, areas)");
      }
      const current = links.find((l) => l.point === p.id) ?? null;
      await db.transaction(async (tx) => {
        if (body.utility !== undefined && body.utility !== p.utility) await tx.update(assets).set({ utility: body.utility, updated_at: new Date() }).where(eq(assets.id, p.id));
        if ((current?.fedBy ?? null) !== fedBy) {
          const now = new Date();
          if (current) await tx.update(pointSupply).set({ valid_to: now }).where(eq(pointSupply.id, current.id));
          if (fedBy) await tx.insert(pointSupply).values({ organization_id: a.orgId, point_id: p.id, fed_by: fedBy, valid_from: now, set_by: a.userId });
        }
        if (body.serves !== undefined) {
          await tx.delete(pointServes).where(eq(pointServes.point_id, p.id));
          const uniq = [...new globalThis.Set(body.serves)];
          if (uniq.length) await tx.insert(pointServes).values(uniq.map((place) => ({ organization_id: a.orgId, point_id: p.id, place_id: place })));
        }
      });
      return { ok: true, utility, fedBy };
    },
    {
      params: t.Object({ id: t.String({ format: "uuid" }) }),
      body: t.Object({
        utility: t.Optional(t.Union([oneOf(UTILITIES), t.Null()])),
        fedBy: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])),
        serves: t.Optional(t.Array(t.String({ format: "uuid" }), { maxItems: 500 })),
      }),
      detail: { summary: "Set a point's utility, upstream point and served places (D108)", tags: ["registry"] },
    },
  )
  .get(
    "/api/registry/v0.1/supply/balance",
    async ({ request, set, query }) => {
      const a = await access(request, set);
      if ("error" in a) return a;
      if (query.utility === "gas") return fail(set, 400, "gas meters aren't summed yet");
      const points = (await pointsOf(a.orgId, query.utility)).filter((p) => p.utility === query.utility);
      const links = await openLinks(a.orgId);
      const ids = points.map((p) => p.id);
      const meters = ids.length ? await db.select({ id: devices.id, at: devices.asset_id }).from(devices).where(and(eq(devices.organization_id, a.orgId), inArray(devices.asset_id, ids))) : [];
      const org = { orgId: a.orgId, orgSlug: a.orgSlug };
      const sensorType = query.utility === "energy" ? "energy_a_plus" : "pulse_count";
      const channels = await channelSensorsAt(a.orgId, ids, sensorType, meters);
      const water = query.utility === "water" ? await getWaterSettings(a.orgId) : null;
      // device's (or controller's) pulses -> m³, kWh as is
      const toUnit = (sum: number, dev: string) => (water ? (sum * (water.meters[dev]?.litersPerPulse ?? water.defaultLitersPerPulse)) / 1000 : sum);
      const total = (days: Map<string, number> | undefined) => [...(days?.values() ?? [])].reduce((s, v) => s + v, 0);
      const [byDevice, bySensor] = await Promise.all([
        meters.length ? dailyCounter(org, meters.map((m) => m.id), sensorType, query.from, query.to) : new Map<string, Map<string, number>>(),
        channels.length ? sensorDailyCounter(org, channels, sensorType, query.from, query.to) : new Map<string, Map<string, number>>(),
      ]);
      const own = new Map<string, number | null>();
      for (const p of points) {
        const ms = meters.filter((m) => m.at === p.id);
        const cs = channels.filter((c) => c.at === p.id);
        own.set(
          p.id,
          ms.length || cs.length
            ? ms.reduce((s, m) => s + toUnit(total(byDevice.get(m.id)), m.id), 0) + cs.reduce((s, c) => s + toUnit(total(bySensor.get(c.sensorId.toLowerCase())), c.deviceId), 0)
            : null,
        );
      }
      const kids = (id: string) => links.filter((l) => l.fedBy === id && own.has(l.point)).map((l) => l.point);
      return {
        utility: query.utility,
        unit: query.utility === "energy" ? "kWh" : "m³",
        from: query.from,
        to: query.to,
        points: points.map((p) => {
          const children = kids(p.id);
          const measured = children.filter((c) => own.get(c) !== null);
          const childSum = measured.reduce((s, c) => s + (own.get(c) ?? 0), 0);
          const mine = own.get(p.id) ?? null;
          const unmetered = mine === null || !children.length ? null : mine - childSum;
          return {
            id: p.id,
            fedBy: links.find((l) => l.point === p.id)?.fedBy ?? null,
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
      detail: { summary: "Supply balance per point: own, children, unmetered (D108)", tags: ["registry"] },
    },
  )
  .get(
    "/api/registry/v0.1/supply/live",
    async ({ request, set, query }) => {
      const a = await access(request, set);
      if ("error" in a) return a;
      const points = (await pointsOf(a.orgId, query.utility)).filter((p) => p.utility === query.utility);
      const ids = points.map((p) => p.id);
      const meters = ids.length ? await db.select({ id: devices.id, at: devices.asset_id }).from(devices).where(and(eq(devices.organization_id, a.orgId), inArray(devices.asset_id, ids))) : [];
      // energy: also the power of the meters read through a controller (per sensor, from LAST)
      const channels = query.utility === "energy" ? await channelSensorsAt(a.orgId, ids, "power_p_total", meters) : [];
      const now = new Date();
      const [live, perSensor] = await Promise.all([
        liveMeterValues(a.orgId, a.orgSlug, query.utility === "energy" ? meters.map((m) => m.id) : [], query.utility === "water" ? meters.map((m) => m.id) : []),
        lastSensorsFromNats(a.orgSlug, channels, ["power_p_total"], now, 3_600_000),
      ]);
      const out: Record<string, { value: number; unit: string; at: string }> = {};
      for (const p of points) {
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
  );
