// Places API (DECISIONS.md D40, D93, D94; src/db/buildings/schema.ts) -- an org app. It owns the PLACE tree
// (site > building > floor > room / zone, outdoor areas); a SPACE is a place people use (room, zone, area).
//
//   GET    /api/orgs/:org/places                          place tree, their devices, plans, rights
//   GET    /api/orgs/:org/places/live                     latest readings of the places' devices
//   GET    /api/orgs/:org/places/history?place&type&hours one metric's series for one place's devices
//   GET    /api/orgs/:org/places/devices?q=               org devices to mount (editors)
//   POST   /api/orgs/:org/places                          { kind, name, parentId?, teamId?, level?, areaM2?, capacity?, use?, coords?, boundary? }
//   PATCH  /api/orgs/:org/places/:id                      same fields + code, shape, sort, booking
//   PUT    /api/orgs/:org/places/order                    { parentId, ids }  the order of one place's children (D104)
//   DELETE /api/orgs/:org/places/:id                      only when empty (nothing inside, no devices)
//   (a device is installed in a place with PUT /api/registry/v0.1/devices/:id/installation, D100)
//   PUT    /api/orgs/:org/places/plans/:id?w=&h=          raw image body (png/jpeg/webp/svg, <= 15 MB)
//   PUT    /api/orgs/:org/places/plans/:id/source?name=   raw original (the PDF the image was rendered from)
//   GET    /api/orgs/:org/places/plans/:id/image|source
//   DELETE /api/orgs/:org/places/plans/:id
//   PUT    /api/orgs/:org/places/plans/:id/layout         { devices: [{id, x, y} | {id, remove}], rooms: [{id, shape}] }
//   GET    /api/orgs/:org/map/buildings                      the sensor map's Buildings layer (maps app)
//   GET    /api/orgs/:org/map/outlines                       sites', buildings' and areas' outlines (maps app, D94)
//
// Rights (D35 + D42, src/places/access.ts): everyone who may open the app sees every place
// (campus infrastructure). A place is edited by org owners/admins, the leads of its owning team
// (assets.team_id), or the members of an "admin" manager team covering it. Mounting a device also
// needs the right to edit that device's team (managers: org-owned devices and their own teams').
// Rooms, computers and bookings: src/routes/places-rooms.ts.
import { hiddenTypes } from "../links/links";
import { createHash } from "node:crypto";
import { Elysia, t } from "elysia";
import { and, asc, eq, ilike, inArray, isNull, or } from "drizzle-orm";
import { FLOOR_CODE_FORMATS, PLACE_METRICS, PLACE_SENSOR_TYPES, ROOM_CODE_FORMATS, deviceMetric, placeNumber, rollup } from "@zc8/types";
import { db, ownerDb } from "../db/client";
import { team } from "../db/auth/schema";
import { projects } from "../db/projects/schema";
import { assets, devices, MAPPED_PLACE_KINDS, PLACE_KINDS, sensors, type GeoPolygon } from "../db/schema";
import { normalizeBoundary, normalizePlaceCode, PlaceError, placeFailure, placeParentProblem, registerPlace } from "../places/register";
import { BOOKING_MODES, placeDetails, type PlaceMapView, placements, plans, SPACE_KINDS, SPACE_USES, type PlaceKind, type Rect } from "../db/buildings/schema";
import { isDenied, resolveAccess, type Access } from "../access/guard";
import { canEditTeamRow, teamRights, type TeamRights } from "../access/team-rights";
import { chain, managerRows, manages, managesAny, type Mgr } from "../places/access";
import { latestValues } from "../energy/overview";
import { lastStatesOf } from "../live/last";
import { readSeries } from "../data/series";
import { interiorPoint } from "../maps/registry-assets";
import { codeTree, followCodes } from "../places/numbering";
import { sniffImage } from "./site";
import { oneOf } from "../lib/one-of";

type Set = { status?: number | string };
// Rooms people teach or meet in take booking requests from the start (D42); the rest stay off.
const BOOKABLE_USES = new Set(["classroom", "lab", "meeting", "auditorium"]);
const PLAN_MAX = 15 * 1024 * 1024;
const SOURCE_MAX = 30 * 1024 * 1024;
const PLAN_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/svg+xml"]);

async function access(request: Request, set: Set, org: string, apps: string[] = ["places"]) {
  const a = await resolveAccess(request, apps as never, { orgParam: "org" }, { org });
  if (isDenied(a)) {
    set.status = a.status;
    return { error: a.error } as const;
  }
  if (a.kind !== "user") {
    set.status = 400;
    return { error: "per user/org" } as const;
  }
  const rights = await teamRights(a as Access);
  const mgr = await managerRows(a.orgId, rights.member);
  let parents: Map<string, string | null> | null = null;
  const ctx: Ctx = {
    a: a as Ctx["a"],
    rights,
    mgr,
    orgAdmin: rights.orgAdmin,
    // The place's ancestor chain (self first), loaded once per request.
    chainOf: async (id: string) => {
      parents ??= new Map((await db.select({ id: assets.id, p: assets.parent_asset_id }).from(assets).where(eq(assets.organization_id, a.orgId))).map((r) => [r.id, r.p]));
      return chain(parents, id);
    },
  };
  return ctx;
}
export type Ctx = { a: Extract<Access, { kind: "user" }>; rights: TeamRights; mgr: Mgr[]; orgAdmin: boolean; chainOf: (id: string) => Promise<string[]> };
export { access as placesAccess };

// May edit this place: its team's leads (D35) or a manager team covering it (D42).
export async function canEditPlace(ctx: Ctx, asset: { id: string; team_id: string | null }) {
  return canEditTeamRow(ctx.rights, asset.team_id) || manages(ctx, await ctx.chainOf(asset.id), "admin");
}
// May move this device: its team's leads, or admin managers for org-owned devices and their own teams'.
const canMoveDevice = (ctx: Ctx, team: string | null) => canEditTeamRow(ctx.rights, team) || (managesAny(ctx, "admin") && (team === null || ctx.rights.member.has(team)));

const label = (d: { serial_number: string | null; dev_eui: string | null; mac_address: string | null; id: string }) => d.serial_number ?? d.dev_eui ?? d.mac_address ?? d.id.slice(0, 8);
const slugify = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "place";

async function placeRows(orgId: string) {
  return db
    .select({ asset: assets, details: placeDetails })
    .from(assets)
    .leftJoin(placeDetails, eq(placeDetails.assetId, assets.id))
    .where(and(eq(assets.organization_id, orgId), eq(assets.category, "place")))
    // D105: the saved order first (the tree's drag and drop, floors included), then level, then name
    .orderBy(asc(placeDetails.sort), asc(placeDetails.level), asc(assets.asset_name));
}

async function onePlace(orgId: string, id: string) {
  const [row] = await db
    .select({ asset: assets, details: placeDetails })
    .from(assets)
    .leftJoin(placeDetails, eq(placeDetails.assetId, assets.id))
    .where(and(eq(assets.organization_id, orgId), eq(assets.id, id), eq(assets.category, "place")));
  return row;
}

// D94/D129: devices count for the place they are in -- installed directly, or at a supply point / on equipment inside
// it. Returns device asset id -> { place, via } (via = the supply point or equipment's name; null when direct).
async function insidePlaces(orgId: string, placeIds: ReadonlySet<string>) {
  const rows = await db
    .select({ id: assets.id, name: assets.asset_name, ancestors: assets.ancestors })
    .from(assets)
    .where(and(eq(assets.organization_id, orgId), inArray(assets.category, ["supply", "equipment", "meter", "vehicle"])));
  const out = new Map<string, { place: string; via: string | null }>();
  for (const id of placeIds) out.set(id, { place: id, via: null });
  for (const r of rows) {
    const place = [...r.ancestors].reverse().find((a) => placeIds.has(a));
    if (place) out.set(r.id, { place, via: r.name });
  }
  return out;
}

const planUrl = (org: string, assetId: string, sha: string) => `/api/orgs/${org}/places/plans/${assetId}/image?v=${sha.slice(0, 12)}`;

async function snapshot(ctx: Ctx) {
  const { a, rights } = ctx;
  const rows = await placeRows(a.orgId);
  const parentOf = new Map(rows.map((r) => [r.asset.id, r.asset.parent_asset_id]));
  const ids = rows.map((r) => r.asset.id);
  const inside = await insidePlaces(a.orgId, new Set(ids));
  const [devRows, planRows, teamRows] = await Promise.all([
    inside.size ? db.select().from(devices).where(and(eq(devices.organization_id, a.orgId), inArray(devices.asset_id, [...inside.keys()]))) : [],
    ids.length
      ? db
          .select({ assetId: plans.assetId, width: plans.width, height: plans.height, sha: plans.sha, sourceName: plans.sourceName, sourceMime: plans.sourceMime, bytes: plans.bytes, updatedAt: plans.updatedAt })
          .from(plans)
          .where(eq(plans.organizationId, a.orgId))
      : [],
    ownerDb.select({ id: projects.id, slug: projects.slug, name: team.name }).from(projects).innerJoin(team, eq(team.id, projects.id)).where(eq(projects.organizationId, a.orgId)).orderBy(team.name),
  ]);
  const devIds = devRows.map((d) => d.id);
  const [sensorRows, placementRows] = await Promise.all([
    devIds.length ? db.select({ deviceId: sensors.device_id, type: sensors.sensor_type }).from(sensors).where(and(inArray(sensors.device_id, devIds), eq(sensors.allow, true))) : [],
    devIds.length ? db.select().from(placements).where(inArray(placements.deviceId, devIds)) : [],
  ]);
  return {
    canCreate: rights.orgAdmin || rights.lead.size > 0 || ctx.mgr.some((m) => m.role === "admin" && m.scopeId === null),
    orgAdmin: rights.orgAdmin,
    // D42: what this caller runs (drives the management UI; the API checks every write itself).
    manager: { admin: managesAny(ctx, "admin"), bookings: managesAny(ctx, "bookings") },
    leadTeams: [...rights.lead],
    teams: teamRows,
    places: rows.map(({ asset: s, details: x }) => ({
      id: s.id,
      kind: s.asset_type as PlaceKind,
      name: s.asset_name,
      code: s.code,
      slug: s.asset_slug,
      parentId: s.parent_asset_id && ids.includes(s.parent_asset_id) ? s.parent_asset_id : null,
      teamId: s.team_id,
      coords: (s.asset_coords as { latitude: number; longitude: number } | null) ?? null,
      boundary: (s.boundary as GeoPolygon | null) ?? null,
      // D94: a place people use (room, zone, area): use, capacity, booking, access
      space: (SPACE_KINDS as readonly string[]).includes(s.asset_type ?? ""),
      level: x?.level ?? null,
      number: x?.number ?? null,
      numbering: x?.numbering ?? null,
      mapView: x?.mapView ?? null,
      areaM2: x?.areaM2 ?? null,
      capacity: x?.capacity ?? null,
      use: x?.use ?? null,
      shape: x?.shape ?? null,
      sort: x?.sort ?? 0,
      booking: x?.booking ?? "off",
      canEdit: canEditTeamRow(rights, s.team_id) || manages(ctx, chain(parentOf, s.id), "admin"),
      canManageBookings: manages(ctx, chain(parentOf, s.id), "bookings"),
    })),
    devices: devRows.map((d) => {
      const p = placementRows.find((r) => r.deviceId === d.id);
      return {
        id: d.id,
        label: label(d),
        model: d.device_model,
        // the place it is in; via = the supply point or equipment inside that place it is installed at (D94/D129)
        assetId: inside.get(d.asset_id!)?.place ?? d.asset_id!,
        via: inside.get(d.asset_id!)?.via ?? null,
        teamId: d.team_id,
        allow: d.allow,
        sensorTypes: [...new Set(sensorRows.filter((s) => s.deviceId === d.id).map((s) => s.type))].sort(),
        placement: p ? { planId: p.planAssetId, x: p.x, y: p.y } : null,
        canMove: canMoveDevice(ctx, d.team_id),
      };
    }),
    plans: planRows.map((p) => ({
      assetId: p.assetId,
      width: p.width,
      height: p.height,
      url: planUrl(a.orgSlug, p.assetId, p.sha),
      source: p.sourceMime ? { name: p.sourceName, url: `/api/orgs/${a.orgSlug}/places/plans/${p.assetId}/source` } : null,
      bytes: p.bytes,
      updatedAt: p.updatedAt,
    })),
  };
}

const coords = t.Object({ latitude: t.Number({ minimum: -90, maximum: 90 }), longitude: t.Number({ minimum: -180, maximum: 180 }) });
const rect = t.Object({ x: t.Number({ minimum: 0, maximum: 1 }), y: t.Number({ minimum: 0, maximum: 1 }), w: t.Number({ minimum: 0.002, maximum: 1 }), h: t.Number({ minimum: 0.002, maximum: 1 }) });
const placeFields = {
  name: t.String({ minLength: 1, maxLength: 120 }),
  // D103: "A-201" (normalized and checked by normalizePlaceCode); null clears it
  code: t.Optional(t.Union([t.String({ maxLength: 60 }), t.Null()])),
  parentId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])),
  teamId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])),
  level: t.Optional(t.Union([t.Integer({ minimum: -20, maximum: 300 }), t.Null()])),
  areaM2: t.Optional(t.Union([t.Number({ minimum: 0, maximum: 1e7 }), t.Null()])),
  capacity: t.Optional(t.Union([t.Integer({ minimum: 0, maximum: 100000 }), t.Null()])),
  use: t.Optional(t.Union([oneOf([...SPACE_USES]), t.Null()])),
  // D125: a room / zone / area's number as written on the door; a building's or site's code formats
  number: t.Optional(t.Union([t.String({ maxLength: 20 }), t.Null()])),
  numbering: t.Optional(t.Union([t.Object({ floor: oneOf([...FLOOR_CODE_FORMATS]), room: oneOf([...ROOM_CODE_FORMATS]) }), t.Null()])),
  coords: t.Optional(t.Union([coords, t.Null()])),
  // D94: the outline of a site, building or area (GeoJSON Polygon, [lng, lat])
  boundary: t.Optional(t.Union([t.Object({ type: t.Literal("Polygon"), coordinates: t.Array(t.Array(t.Array(t.Number(), { minItems: 2, maxItems: 3 }), { maxItems: 501 }), { minItems: 1, maxItems: 1 }) }), t.Null()])),
};

// May the caller give a place this owning team? Org admins: any team or none; leads: one they lead.
function teamAllowed(rights: TeamRights, teamId: string | null | undefined) {
  return rights.orgAdmin || (!!teamId && rights.lead.has(teamId));
}

// D93: the place rules (src/places/register.ts): a place sits only in a place, each kind where it belongs.
async function checkParent(orgId: string, kind: PlaceKind, parentId: string | null | undefined, selfId?: string): Promise<string | null> {
  if (parentId === selfId && parentId) return "a place can't be inside itself";
  let p: { category: string | null; type: string | null } | null = null;
  if (parentId) {
    const [row] = await db.select({ category: assets.category, type: assets.asset_type, ancestors: assets.ancestors }).from(assets).where(and(eq(assets.organization_id, orgId), eq(assets.id, parentId)));
    if (!row) return "parent not found";
    // D102: moving a place into one of its own places would make a loop
    if (selfId && row.ancestors.includes(selfId)) return "a place can't go inside one of its own places";
    p = row;
  }
  return placeParentProblem(kind, p);
}

async function readBody(request: Request, max: number) {
  const len = Number(request.headers.get("content-length") ?? 0);
  if (len > max) return null;
  const buf = Buffer.from(await request.arrayBuffer());
  return buf.length && buf.length <= max ? buf : null;
}

const params = t.Object({ org: t.String(), id: t.String({ format: "uuid" }) });

const placePatch = t.Partial(t.Object({ ...placeFields, shape: t.Union([rect, t.Null()]), sort: t.Integer({ minimum: 0, maximum: 10000 }), booking: oneOf([...BOOKING_MODES]) }));
type PlacePatch = (typeof placePatch)["static"];
type PlacePlan = { id: string; ap: Partial<typeof assets.$inferInsert>; sp: Partial<typeof placeDetails.$inferInsert> };
type PlanError = { error: string; status: number; name?: string };

// One place's edit, checked (rights, moving, parent, code, outline, fields its kind has) and turned into the rows to write.
// Shared by the single edit and the group edit (D114), so both say no for the same reasons.
async function preparePlacePatch(ctx: Ctx, id: string, body: PlacePatch): Promise<PlacePlan | PlanError> {
  const { a, rights } = ctx;
  const cur = await onePlace(a.orgId, id);
  if (!cur) return { error: "place not found", status: 404 };
  const name = cur.asset.asset_name;
  const kind = cur.asset.asset_type as PlaceKind;
  if (!(await canEditPlace(ctx, cur.asset)) || (body.teamId !== undefined && !teamAllowed(rights, body.teamId) && !(managesAny(ctx, "admin") && !!body.teamId && rights.member.has(body.teamId))))
    return { error: "only org owners/admins, or the leads of the owning team, can edit this place", status: 403, name };
  // D102: moving a place (a new parent: the tree's drag and drop, or the form) is for who may create places, and only
  // into a place they may edit (or to the top, for a site / building / area)
  if (body.parentId !== undefined && (body.parentId ?? null) !== cur.asset.parent_asset_id) {
    const mayCreate = rights.orgAdmin || rights.lead.size > 0 || ctx.mgr.some((m) => m.role === "admin" && m.scopeId === null);
    const dest = body.parentId ? await onePlace(a.orgId, body.parentId) : null;
    if (!mayCreate || (body.parentId && (!dest || !(await canEditPlace(ctx, dest.asset)))))
      return { error: "only org owners/admins, team leads and the org's building managers move places, and only into places they may edit", status: 403, name };
  }
  if (body.parentId !== undefined) {
    const bad = await checkParent(a.orgId, kind, body.parentId, id);
    if (bad) return { error: bad, status: 400, name };
  }
  // a space's own fields only on spaces (a group edit may mix kinds: the form offers them only when every place is one)
  if ((body.use !== undefined || body.capacity !== undefined || body.booking !== undefined) && !(SPACE_KINDS as readonly string[]).includes(kind))
    return { error: `a ${kind} has no use, capacity or booking`, status: 400, name };
  if (body.level !== undefined && kind !== "floor") return { error: `a ${kind} has no level`, status: 400, name };
  if (body.number !== undefined && !(SPACE_KINDS as readonly string[]).includes(kind)) return { error: `a ${kind} has no number`, status: 400, name };
  if (body.numbering !== undefined && kind !== "building" && kind !== "site") return { error: `a ${kind} has no numbering`, status: 400, name };
  const ap: Partial<typeof assets.$inferInsert> = { updated_at: new Date() };
  if (body.name !== undefined) ap.asset_name = body.name.trim();
  try {
    if (body.code !== undefined) ap.code = normalizePlaceCode(body.code);
    if (body.boundary !== undefined) ap.boundary = normalizeBoundary(cur.asset.asset_type ?? "", body.boundary);
  } catch (e) {
    if (e instanceof PlaceError) return { error: e.message, status: e.status, name };
    throw e;
  }
  if (body.parentId !== undefined) ap.parent_asset_id = body.parentId;
  if (body.teamId !== undefined) ap.team_id = body.teamId;
  if (body.coords !== undefined) ap.asset_coords = body.coords;
  const sp: Partial<typeof placeDetails.$inferInsert> = { updatedAt: new Date() };
  if (body.level !== undefined) sp.level = body.level;
  if (body.number !== undefined) sp.number = placeNumber(body.number);
  if (body.numbering !== undefined) sp.numbering = body.numbering;
  if (body.areaM2 !== undefined) sp.areaM2 = body.areaM2;
  if (body.capacity !== undefined) sp.capacity = body.capacity;
  if (body.use !== undefined) sp.use = body.use;
  if (body.shape !== undefined) sp.shape = body.shape as Rect | null;
  if (body.sort !== undefined) sp.sort = body.sort;
  if (body.booking !== undefined) sp.booking = body.booking;
  return { id, ap, sp };
}

async function writePlacePatch(tx: Pick<typeof db, "update" | "insert">, orgId: string, plan: PlacePlan) {
  await tx.update(assets).set(plan.ap).where(eq(assets.id, plan.id));
  await tx.insert(placeDetails).values({ assetId: plan.id, organizationId: orgId, ...plan.sp }).onConflictDoUpdate({ target: placeDetails.assetId, set: plan.sp });
}

export const placesRoutes = new Elysia()
  .get("/api/orgs/:org/places", async ({ request, set, params }) => {
    const ctx = await access(request, set, params.org);
    if ("error" in ctx) return ctx;
    return snapshot(ctx);
  })
  .get("/api/orgs/:org/places/live", async ({ request, set, params }) => {
    const ctx = await access(request, set, params.org);
    if ("error" in ctx) return ctx;
    const inside = await insidePlaces(ctx.a.orgId, new Set((await placeRows(ctx.a.orgId)).map((r) => r.asset.id)));
    const devRows = inside.size ? await db.select({ id: devices.id }).from(devices).where(and(eq(devices.organization_id, ctx.a.orgId), inArray(devices.asset_id, [...inside.keys()]))) : [];
    // D119: through an organization link, personal types (occupancy, people) only when the owner included them
    const personal = hiddenTypes(ctx.a.link);
    const ids = devRows.map((d) => d.id);
    const [latest, states] = await Promise.all([latestValues(ctx.a.orgSlug, ids, PLACE_SENSOR_TYPES.filter((ty) => !personal?.has(ty)), new Date()), lastStatesOf(ctx.a.orgSlug, ids)]);
    // D133: besides the place metrics, every other type each device decoded (its KV LAST entry), for "last values"
    const out: Record<string, { lastSeen: number; values: Record<string, number> }> = {};
    const put = (id: string, type: string, v: number, t: number) => {
      if (personal?.has(type)) return;
      const e = (out[id] ??= { lastSeen: 0, values: {} });
      if (!(type in e.values)) e.values[type] = v;
      e.lastSeen = Math.max(e.lastSeen, t);
    };
    for (const [id, m] of latest) for (const [type, x] of m) put(id, type, x.v, x.t);
    for (const [id, st] of states ?? []) for (const [type, x] of st.values) put(id, type, x.v, x.t);
    return out;
  })
  .get(
    "/api/orgs/:org/places/history",
    async ({ request, set, params, query }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      if (!PLACE_SENSOR_TYPES.includes(query.type)) {
        set.status = 400;
        return { error: "unknown metric type" };
      }
      if (hiddenTypes(ctx.a.link)?.has(query.type)) return (set.status = 403), { error: "personal data isn't part of this shared access" };
      // The place and everything below it.
      const rows = await placeRows(ctx.a.orgId);
      const ids = new Set([query.place]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const r of rows) if (r.asset.parent_asset_id && ids.has(r.asset.parent_asset_id) && !ids.has(r.asset.id)) ids.add(r.asset.id), (grew = true);
      }
      const inside = await insidePlaces(ctx.a.orgId, ids);
      const devRows = await db.select({ id: devices.id }).from(devices).where(and(eq(devices.organization_id, ctx.a.orgId), inArray(devices.asset_id, [...inside.keys()])));
      if (!devRows.length) return [];
      const hours = Math.min(Math.max(Number(query.hours ?? 24), 1), 24 * 31);
      const end = new Date();
      // a failed read is logged (an empty chart alone says nothing about why)
      const series = await readSeries(ctx.a.orgSlug, { deviceId: devRows.map((d) => d.id), sensorType: [query.type] }, new Date(end.getTime() - hours * 3_600_000), end, 50_000).catch((e) => {
        console.warn(`[places] history of ${query.type} for ${devRows.length} devices: ${(e as Error).message}`);
        return [];
      });
      const norm = (s?: string) => (s ?? "").replaceAll("-", "").toLowerCase();
      return series.map((s) => ({ deviceId: devRows.find((d) => norm(d.id) === norm(s.deviceId))?.id ?? s.deviceId, points: s.points }));
    },
    { query: t.Object({ place: t.String({ format: "uuid" }), type: t.String(), hours: t.Optional(t.String()) }) },
  )
  .get(
    "/api/orgs/:org/places/devices",
    async ({ request, set, params, query }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const q = query.q?.trim();
      const rows = await db
        .select({ d: devices, assetName: assets.asset_name })
        .from(devices)
        .leftJoin(assets, eq(assets.id, devices.asset_id))
        .where(and(eq(devices.organization_id, ctx.a.orgId), eq(devices.kind, "end_device"), q ? or(ilike(devices.serial_number, `%${q}%`), ilike(devices.dev_eui, `%${q}%`), ilike(devices.device_model, `%${q}%`), ilike(assets.asset_name, `%${q}%`)) : undefined))
        .orderBy(asc(devices.device_model))
        .limit(300);
      return rows.map(({ d, assetName }) => ({ id: d.id, label: label(d), model: d.device_model, assetId: d.asset_id, assetName, teamId: d.team_id, canMove: canMoveDevice(ctx, d.team_id) }));
    },
    { query: t.Object({ q: t.Optional(t.String({ maxLength: 80 })) }) },
  )
  .post(
    "/api/orgs/:org/places",
    async ({ request, set, params, body }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const { a, rights } = ctx;
      // A child place inherits its parent's team unless one is given.
      let teamId = body.teamId ?? null;
      if (body.parentId && body.teamId === undefined) {
        const [p] = await db.select({ team: assets.team_id }).from(assets).where(and(eq(assets.organization_id, a.orgId), eq(assets.id, body.parentId)));
        teamId = p?.team ?? null;
      }
      const mgrOk = manages(ctx, body.parentId ? await ctx.chainOf(body.parentId) : [], "admin") && (teamId === null || rights.member.has(teamId) || rights.orgAdmin);
      if (!teamAllowed(rights, teamId) && !mgrOk) {
        set.status = 403;
        return { error: "only org owners/admins, the leads of the owning team or the building's managers can add places" };
      }
      if (body.number != null && !(SPACE_KINDS as readonly string[]).includes(body.kind)) return (set.status = 400), { error: `a ${body.kind} has no number` };
      if (body.numbering != null && body.kind !== "building" && body.kind !== "site") return (set.status = 400), { error: `a ${body.kind} has no numbering` };
      const bad = await checkParent(a.orgId, body.kind, body.parentId);
      if (bad) {
        set.status = 400;
        return { error: bad };
      }
      // D93: places are created here only (Places managers), through registerPlace
      let row: { id: string };
      try {
        row = await db.transaction(async (tx) => {
        const asset = await registerPlace(tx, { orgId: a.orgId, kind: body.kind, name: body.name, code: body.code ?? null, parentId: body.parentId ?? null, teamId, coords: body.coords ?? null, boundary: body.boundary ?? null });
        const siblings = await tx.select({ id: assets.id }).from(assets).where(and(eq(assets.organization_id, a.orgId), body.parentId ? eq(assets.parent_asset_id, body.parentId) : eq(assets.asset_type, body.kind)));
        await tx.insert(placeDetails).values({ assetId: asset!.id, organizationId: a.orgId, level: body.level ?? null, number: placeNumber(body.number), numbering: body.numbering ?? null, areaM2: body.areaM2 ?? null, capacity: body.capacity ?? null, use: body.use ?? null, sort: siblings.length, booking: BOOKABLE_USES.has(body.use ?? "") ? "approval" : "off" });
        return asset!;
        });
      } catch (e) {
        const f = placeFailure(e);
        if (!f) throw e;
        return (set.status = f.status), { error: f.error };
      }
      set.status = 201;
      return { id: row.id };
    },
    { body: t.Object({ kind: oneOf([...PLACE_KINDS]), ...placeFields }) },
  )
  .patch(
    "/api/orgs/:org/places/:id",
    async ({ request, set, params, body }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const plan = await preparePlacePatch(ctx, params.id, body);
      if ("error" in plan) return (set.status = plan.status), { error: plan.error };
      // D125: what changes how codes below are formatted (a building's numbering or code, a floor's level)
      const reformats = body.numbering !== undefined || body.code !== undefined || body.level !== undefined;
      let followed = 0;
      try {
        await db.transaction(async (tx) => {
          const before = reformats ? await codeTree(tx, ctx.a.orgId) : null;
          await writePlacePatch(tx, ctx.a.orgId, plan);
          if (before) followed = await followCodes(tx, ctx.a.orgId, before, params.id);
        });
      } catch (e) {
        const f = placeFailure(e);
        if (!f) throw e;
        return (set.status = f.status), { error: f.error };
      }
      return { ok: true, followed };
    },
    { params, body: placePatch },
  )
  // D114: one change to several places at once (Places › tree › Select): the fields they share -- team, where they are,
  // area, and for spaces use / capacity / booking. All or nothing: every place is checked like a single edit first.
  .patch(
    "/api/orgs/:org/places",
    async ({ request, set, params, body }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const ids = [...new Set(body.ids)];
      const plans: PlacePlan[] = [];
      for (const id of ids) {
        const plan = await preparePlacePatch(ctx, id, body.set);
        if ("error" in plan) return (set.status = plan.status), { error: plan.name ? `${plan.name}: ${plan.error}` : plan.error };
        plans.push(plan);
      }
      try {
        await db.transaction(async (tx) => {
          for (const plan of plans) await writePlacePatch(tx, ctx.a.orgId, plan);
        });
      } catch (e) {
        const f = placeFailure(e);
        if (!f) throw e;
        return (set.status = f.status), { error: f.error };
      }
      return { ok: true, updated: plans.length };
    },
    {
      params: t.Object({ org: t.String() }),
      body: t.Object({
        ids: t.Array(t.String({ format: "uuid" }), { minItems: 1, maxItems: 500 }),
        set: t.Partial(t.Object({ parentId: placeFields.parentId, teamId: placeFields.teamId, areaM2: placeFields.areaM2, capacity: placeFields.capacity, use: placeFields.use, booking: oneOf([...BOOKING_MODES]) })),
      }),
    },
  )
  // D114: delete several places at once (Places › Select › Edit). Like one delete -- rights, nothing inside, no devices or
  // sensors -- except that places inside another selected one go with it (deepest first). All or nothing.
  .delete(
    "/api/orgs/:org/places",
    async ({ request, set, params, body }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const ids = [...new Set(body.ids)];
      const chosen = new Set(ids);
      const depth = new Map<string, number>();
      for (const id of ids) {
        const cur = await onePlace(ctx.a.orgId, id);
        if (!cur) return (set.status = 404), { error: "place not found" };
        const name = cur.asset.asset_name;
        if (!(await canEditPlace(ctx, cur.asset))) return (set.status = 403), { error: `${name}: only org owners/admins, the leads of the owning team or the building's managers can delete this place` };
        const kids = await db.select({ id: assets.id }).from(assets).where(eq(assets.parent_asset_id, id));
        if (kids.some((k) => !chosen.has(k.id))) return (set.status = 409), { error: `${name}: move or delete what is inside it first (places, supply points, equipment), or select it too` };
        const [dev] = await db.select({ id: devices.id }).from(devices).where(eq(devices.asset_id, id)).limit(1);
        const [sen] = await db.select({ id: sensors.id }).from(sensors).where(eq(sensors.asset_id, id)).limit(1);
        if (dev || sen) return (set.status = 409), { error: `${name}: move its devices out first` };
        depth.set(id, (await ctx.chainOf(id)).length);
      }
      await db.transaction(async (tx) => {
        for (const id of [...ids].sort((a, b) => depth.get(b)! - depth.get(a)!)) await tx.delete(assets).where(and(eq(assets.id, id), eq(assets.organization_id, ctx.a.orgId)));
      });
      return { ok: true, deleted: ids.length };
    },
    { params: t.Object({ org: t.String() }), body: t.Object({ ids: t.Array(t.String({ format: "uuid" }), { minItems: 1, maxItems: 500 }) }) },
  )
  // D104: the order of one place's children (or of the places at the top): drag and drop in the tree. Same rights as
  // moving: who may create places, in a place they may edit. ids = every child of that parent, in the new order.
  .put(
    "/api/orgs/:org/places/order",
    async ({ request, set, params, body }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const { a, rights } = ctx;
      const mayCreate = rights.orgAdmin || rights.lead.size > 0 || ctx.mgr.some((m) => m.role === "admin" && m.scopeId === null);
      const parent = body.parentId ? await onePlace(a.orgId, body.parentId) : null;
      if (body.parentId && !parent) return (set.status = 404), { error: "place not found" };
      if (!mayCreate || (parent && !(await canEditPlace(ctx, parent.asset)))) {
        set.status = 403;
        return { error: "only org owners/admins, team leads and the org's building managers order places, and only in places they may edit" };
      }
      const ids = [...new Set(body.ids)];
      const kids = await db
        .select({ id: assets.id })
        .from(assets)
        .where(and(eq(assets.organization_id, a.orgId), eq(assets.category, "place"), inArray(assets.id, ids), body.parentId ? eq(assets.parent_asset_id, body.parentId) : isNull(assets.parent_asset_id)));
      if (kids.length !== ids.length) return (set.status = 400), { error: "every id must be a place directly inside that parent" };
      await db.transaction(async (tx) => {
        for (const [i, id] of ids.entries())
          await tx.insert(placeDetails).values({ assetId: id, organizationId: a.orgId, sort: i }).onConflictDoUpdate({ target: placeDetails.assetId, set: { sort: i, updatedAt: new Date() } });
      });
      return { ok: true };
    },
    { params: t.Object({ org: t.String() }), body: t.Object({ parentId: t.Union([t.String({ format: "uuid" }), t.Null()]), ids: t.Array(t.String({ format: "uuid" }), { minItems: 1, maxItems: 1000 }) }) },
  )
  .delete(
    "/api/orgs/:org/places/:id",
    async ({ request, set, params }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const cur = await onePlace(ctx.a.orgId, params.id);
      if (!cur) {
        set.status = 404;
        return { error: "place not found" };
      }
      if (!(await canEditPlace(ctx, cur.asset))) {
        set.status = 403;
        return { error: "only org owners/admins, the leads of the owning team or the building's managers can delete this place" };
      }
      const [child] = await db.select({ id: assets.id }).from(assets).where(eq(assets.parent_asset_id, params.id)).limit(1);
      const [dev] = await db.select({ id: devices.id }).from(devices).where(eq(devices.asset_id, params.id)).limit(1);
      const [sen] = await db.select({ id: sensors.id }).from(sensors).where(eq(sensors.asset_id, params.id)).limit(1);
      if (child || dev || sen) {
        set.status = 409;
        return { error: child ? "move or delete what is inside it first (places, supply points, equipment)" : "move its devices out first" };
      }
      await db.delete(assets).where(and(eq(assets.id, params.id), eq(assets.organization_id, ctx.a.orgId)));
      return { ok: true };
    },
    { params },
  )
  // D144: the organization's map view of a place, saved from the sensor map (one per mode; null clears that mode)
  .put(
    "/api/orgs/:org/places/:id/map-view",
    async ({ request, set, params, body }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const cur = await onePlace(ctx.a.orgId, params.id);
      if (!cur) return (set.status = 404), { error: "place not found" };
      if (!(await canEditPlace(ctx, cur.asset))) return (set.status = 403), { error: "only org owners/admins, the leads of the owning team or the place's managers set its map view" };
      const [row] = await db.select({ v: placeDetails.mapView }).from(placeDetails).where(eq(placeDetails.assetId, params.id));
      const next: PlaceMapView = { ...(row?.v ?? {}) };
      for (const m of ["2d", "3d"] as const) {
        if (body[m] === null) delete next[m];
        else if (body[m]) next[m] = body[m] as never;
      }
      const mapView = Object.keys(next).length ? next : null;
      await db.insert(placeDetails).values({ assetId: params.id, organizationId: ctx.a.orgId, mapView }).onConflictDoUpdate({ target: placeDetails.assetId, set: { mapView, updatedAt: new Date() } });
      return { ok: true, mapView };
    },
    {
      params: t.Object({ org: t.String(), id: t.String({ format: "uuid" }) }),
      body: t.Object({
        "2d": t.Optional(t.Nullable(t.Object({ lat: t.Number({ minimum: -90, maximum: 90 }), lng: t.Number({ minimum: -180, maximum: 180 }), zoom: t.Number({ minimum: 0, maximum: 22 }) }))),
        "3d": t.Optional(t.Nullable(t.Object({ lat: t.Number({ minimum: -90, maximum: 90 }), lng: t.Number({ minimum: -180, maximum: 180 }), altitude: t.Number({ minimum: -500, maximum: 9000 }), range: t.Number({ minimum: 1, maximum: 2e7 }), tilt: t.Number({ minimum: 0, maximum: 90 }), heading: t.Number({ minimum: -360, maximum: 360 }) }))),
      }),
      detail: { summary: "Set the organization's sensor-map view of a place (D144)", tags: ["places"] },
    },
  )
  .put(
    "/api/orgs/:org/places/plans/:id",
    async ({ request, set, params, query }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const cur = await onePlace(ctx.a.orgId, params.id);
      if (!cur || !["building", "floor"].includes(cur.asset.asset_type ?? "")) {
        set.status = 404;
        return { error: "building or floor not found" };
      }
      if (!(await canEditPlace(ctx, cur.asset))) {
        set.status = 403;
        return { error: "only org owners/admins, the leads of the owning team or the building's managers can change the plan" };
      }
      const buf = await readBody(request, PLAN_MAX);
      if (!buf) {
        set.status = 413;
        return { error: "the plan image must be at most 15 MB" };
      }
      const mime = sniffImage(buf);
      if (!mime || !PLAN_TYPES.has(mime)) {
        set.status = 415;
        return { error: "PNG, JPEG, WebP or SVG (a PDF is converted in the browser)" };
      }
      const w = Math.round(Number(query.w)),
        h = Math.round(Number(query.h));
      if (!(w > 0 && h > 0 && w < 30000 && h < 30000)) {
        set.status = 400;
        return { error: "w and h (the image size in pixels) are required" };
      }
      const sha = createHash("sha256").update(buf).digest("hex");
      // A new image drops the previous original (it no longer matches).
      const values = { image: buf, imageMime: mime, width: w, height: h, sha, bytes: buf.length, source: null, sourceMime: null, sourceName: null, updatedBy: ctx.a.userId, updatedAt: new Date() };
      await db.insert(plans).values({ organizationId: ctx.a.orgId, assetId: params.id, ...values }).onConflictDoUpdate({ target: plans.assetId, set: values });
      return { ok: true, url: planUrl(ctx.a.orgSlug, params.id, sha) };
    },
    { params, query: t.Object({ w: t.String(), h: t.String() }), parse: "none" },
  )
  .put(
    "/api/orgs/:org/places/plans/:id/source",
    async ({ request, set, params, query }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const cur = await onePlace(ctx.a.orgId, params.id);
      if (!cur || !(await canEditPlace(ctx, cur.asset))) {
        set.status = cur ? 403 : 404;
        return { error: cur ? "not allowed" : "not found" };
      }
      const buf = await readBody(request, SOURCE_MAX);
      if (!buf || buf.subarray(0, 5).toString("latin1") !== "%PDF-") {
        set.status = 415;
        return { error: "a PDF of at most 30 MB" };
      }
      const [row] = await db
        .update(plans)
        .set({ source: buf, sourceMime: "application/pdf", sourceName: (query.name ?? "plan.pdf").slice(0, 200), bytes: buf.length })
        .where(and(eq(plans.assetId, params.id), eq(plans.organizationId, ctx.a.orgId)))
        .returning({ id: plans.id });
      if (!row) {
        set.status = 409;
        return { error: "upload the plan image first" };
      }
      return { ok: true };
    },
    { params, query: t.Object({ name: t.Optional(t.String()) }), parse: "none" },
  )
  .get(
    "/api/orgs/:org/places/plans/:id/:file",
    async ({ request, set, params }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      if (params.file !== "image" && params.file !== "source") {
        set.status = 404;
        return { error: "not found" };
      }
      const [meta] = await db.select({ sha: plans.sha, name: plans.sourceName }).from(plans).where(and(eq(plans.assetId, params.id), eq(plans.organizationId, ctx.a.orgId)));
      if (!meta) {
        set.status = 404;
        return { error: "no plan" };
      }
      const etag = `"${meta.sha.slice(0, 32)}${params.file === "source" ? "-src" : ""}"`;
      const base = { etag, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:" };
      if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: base });
      const col = params.file === "image" ? { data: plans.image, mime: plans.imageMime } : { data: plans.source, mime: plans.sourceMime };
      const [row] = await db.select(col).from(plans).where(eq(plans.assetId, params.id));
      if (!row?.data) {
        set.status = 404;
        return { error: "no file" };
      }
      const headers: Record<string, string> = { ...base, "content-type": row.mime ?? "application/octet-stream" };
      if (params.file === "source") headers["content-disposition"] = `attachment; filename="${(meta.name ?? "plan.pdf").replace(/[^\w.\- ]/g, "_")}"`;
      return new Response(new Uint8Array(row.data), { headers });
    },
    { params: t.Object({ org: t.String(), id: t.String({ format: "uuid" }), file: t.String() }) },
  )
  .delete(
    "/api/orgs/:org/places/plans/:id",
    async ({ request, set, params }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const cur = await onePlace(ctx.a.orgId, params.id);
      if (!cur || !(await canEditPlace(ctx, cur.asset))) {
        set.status = cur ? 403 : 404;
        return { error: cur ? "not allowed" : "not found" };
      }
      await db.delete(plans).where(and(eq(plans.assetId, params.id), eq(plans.organizationId, ctx.a.orgId)));
      return { ok: true };
    },
    { params },
  )
  .put(
    "/api/orgs/:org/places/plans/:id/layout",
    async ({ request, set, params, body }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const { a, rights } = ctx;
      const cur = await onePlace(a.orgId, params.id);
      if (!cur || !(await canEditPlace(ctx, cur.asset))) {
        set.status = cur ? 403 : 404;
        return { error: cur ? "only org owners/admins, the leads of the owning team or the building's managers can edit the plan" : "not found" };
      }
      const devIds = body.devices?.map((d) => d.id) ?? [];
      const devRows = devIds.length ? await db.select({ id: devices.id, team: devices.team_id }).from(devices).where(and(eq(devices.organization_id, a.orgId), inArray(devices.id, devIds))) : [];
      if (devRows.length !== new Set(devIds).size || devRows.some((d) => !canMoveDevice(ctx, d.team))) {
        set.status = 403;
        return { error: "unknown device, or one of a team you don't lead" };
      }
      // Rooms must be children of this plan's floor/building.
      const roomIds = body.rooms?.map((r) => r.id) ?? [];
      const roomRows = roomIds.length ? await db.select({ id: assets.id, parent: assets.parent_asset_id, team: assets.team_id }).from(assets).where(and(eq(assets.organization_id, a.orgId), inArray(assets.id, roomIds))) : [];
      const roomOk = await Promise.all(roomRows.map((r) => canEditPlace(ctx, { id: r.id, team_id: r.team })));
      if (roomRows.length !== new Set(roomIds).size || roomRows.some((r, i) => r.parent !== params.id || !roomOk[i])) {
        set.status = 400;
        return { error: "rooms must be inside this floor and editable by you" };
      }
      await db.transaction(async (tx) => {
        for (const d of body.devices ?? []) {
          if ("remove" in d) await tx.delete(placements).where(eq(placements.deviceId, d.id));
          else
            await tx
              .insert(placements)
              .values({ deviceId: d.id, organizationId: a.orgId, planAssetId: params.id, x: d.x, y: d.y })
              .onConflictDoUpdate({ target: placements.deviceId, set: { planAssetId: params.id, x: d.x, y: d.y } });
        }
        for (const r of body.rooms ?? []) {
          await tx
            .insert(placeDetails)
            .values({ assetId: r.id, organizationId: a.orgId, shape: r.shape })
            .onConflictDoUpdate({ target: placeDetails.assetId, set: { shape: r.shape, updatedAt: new Date() } });
        }
      });
      return { ok: true };
    },
    {
      params,
      body: t.Object({
        devices: t.Optional(
          t.Array(t.Union([t.Object({ id: t.String({ format: "uuid" }), x: t.Number({ minimum: 0, maximum: 1 }), y: t.Number({ minimum: 0, maximum: 1 }) }), t.Object({ id: t.String({ format: "uuid" }), remove: t.Literal(true) })]), { maxItems: 500 }),
        ),
        rooms: t.Optional(t.Array(t.Object({ id: t.String({ format: "uuid" }), shape: t.Union([rect, t.Null()]) }), { maxItems: 500 })),
      }),
    },
  )
  // The sensor map's Buildings layer: every building with a position, how many floors/rooms it has
  // and its devices, so the map can show live comfort per building. Needs the maps app; links into
  // the Buildings app only when the caller has it too (canOpen).
  .get("/api/orgs/:org/map/buildings", async ({ request, set, params }) => {
    const ctx = await access(request, set, params.org, ["maps"]);
    if ("error" in ctx) return ctx;
    const rows = await placeRows(ctx.a.orgId);
    const byId = new Map(rows.map((r) => [r.asset.id, r.asset]));
    const buildingOf = (id: string): string | null => {
      for (let cur = byId.get(id), i = 0; cur && i < 10; cur = cur.parent_asset_id ? byId.get(cur.parent_asset_id) : undefined, i++) if (cur.asset_type === "building") return cur.id;
      return null;
    };
    const inside = await insidePlaces(ctx.a.orgId, new Set(rows.map((r) => r.asset.id)));
    const devRows = (inside.size ? await db.select({ id: devices.id, asset: devices.asset_id }).from(devices).where(and(eq(devices.organization_id, ctx.a.orgId), inArray(devices.asset_id, [...inside.keys()]))) : []).map((d) => ({ ...d, asset: d.asset ? (inside.get(d.asset)?.place ?? d.asset) : null }));
    const canOpen = !isDenied(await resolveAccess(request, ["places"], { orgParam: "org" }, { org: params.org }));
    // D119: through an organization link, personal types (occupancy, people) only when the owner included them
    const personal = hiddenTypes(ctx.a.link);
    const latest = await latestValues(ctx.a.orgSlug, devRows.map((d) => d.id), PLACE_SENSOR_TYPES.filter((ty) => !personal?.has(ty)), new Date());
    const summary = (ids: string[]) => {
      const out: Record<string, number> = {};
      for (const m of PLACE_METRICS) {
        const xs = ids.map((id) => deviceMetric(m, Object.fromEntries([...(latest.get(id) ?? new Map()).entries()].map(([k, x]) => [k, x.v])))).filter((v): v is number => v !== undefined);
        const v = rollup(m.agg, xs);
        if (v !== undefined) out[m.key] = v;
      }
      return out;
    };
    // a building's pin: its coordinates, else the middle of its outline
    const pinOf = (b: typeof assets.$inferSelect) => {
      if (b.asset_coords) return b.asset_coords as { latitude: number; longitude: number };
      const ring = (b.boundary as GeoPolygon | null)?.coordinates?.[0];
      if (!ring || ring.length < 4) return null;
      const [lng, lat] = interiorPoint(ring);
      return { latitude: lat, longitude: lng };
    };
    return rows
      .filter((r) => r.asset.asset_type === "building" && pinOf(r.asset))
      .map(({ asset: b }) => ({
        id: b.id,
        name: b.asset_name,
        coords: pinOf(b)!,
        floors: rows.filter((r) => r.asset.asset_type === "floor" && r.asset.parent_asset_id === b.id).length,
        rooms: rows.filter((r) => (r.asset.asset_type === "room" || r.asset.asset_type === "zone") && buildingOf(r.asset.id) === b.id).length,
        devices: devRows.filter((d) => d.asset && buildingOf(d.asset) === b.id).length,
        values: summary(devRows.filter((d) => d.asset && buildingOf(d.asset) === b.id).map((d) => d.id)),
        canOpen,
      }));
  })
  // D94: the outlines of sites, buildings and outdoor areas (a soccer field, a crop field, a parking lot) for the map.
  .get("/api/orgs/:org/map/outlines", async ({ request, set, params }) => {
    const ctx = await access(request, set, params.org, ["maps"]);
    if ("error" in ctx) return ctx;
    const rows = await db
      .select({ asset: assets, details: placeDetails })
      .from(assets)
      .leftJoin(placeDetails, eq(placeDetails.assetId, assets.id))
      .where(and(eq(assets.organization_id, ctx.a.orgId), eq(assets.category, "place"), inArray(assets.asset_type, [...MAPPED_PLACE_KINDS])));
    return rows
      .filter((r) => r.asset.boundary)
      .map(({ asset: a, details: x }) => ({ id: a.id, name: a.asset_name, kind: a.asset_type as PlaceKind, use: x?.use ?? null, boundary: a.boundary as GeoPolygon }));
  });
