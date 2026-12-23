// Device/asset/sensor/bus registry — CRUD on top of the Postgres tables in src/db/schema.ts,
// replacing parse-mqtt-to-influxdb3's sensors.json/devices.json/assets.json/device_channels.json
// as the source of truth (see scripts/import-registry.ts for the one-time bootstrap from those
// files).
//
// Access (src/access/guard.ts): every route, reads included, needs either a user session whose
// active org has the "registry" app -- every query then narrowed to that org (inOrg below), and
// creates forced into it -- or the service token (internal callers)
//, which sees and writes every org. Cross-org references (a device on another
// org's asset, a sensor on another org's device, ...) are impossible regardless: composite
// (organization_id, *_id) foreign keys in src/db/schema.ts reject them at the database.
//
// Request and response bodies are snake_case throughout (asset_name, device_id, ...), matching
// this project's own documented convention for JSON bodies (see README.md's "Naming convention")
// and the schema's own column-matching TS property names — there's no camelCase/snake_case
// translation layer anywhere in this file.
//
// Endpoints return the raw stored rows, not computed/joined values (e.g. a sensor's *effective*
// asset — `sensor.asset_id ?? device.asset_id` — is a concern for whoever consumes this data for
// filtering/display, not something baked into the registry's own CRUD surface).

import { hiddenTypes } from "../links/links";
import { inventoryCodes, setDeviceInventory } from "../inventory/device-link";
import { registerDevice, registerFailure } from "../devices/register";
import { normalizePlaceCode, placeFailure, placeParentProblem, registerEquipment, registerSupplyPoint } from "../places/register";
import { removeDevice } from "../devices/remove";
import { attributeDevice, attributeMeter, builtInUtilities } from "../measure/attribute";
import { deviceSupplyRefusal, isReaderDevice, meterSupplyRefusal, supplyParentRefusal } from "../measure/supply-fit";
import { locateAsset, locateDevice } from "../places/locate";
import { Elysia, t } from "elysia";
import { eq, and, desc, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "../db/client";
import { assets, assetPlacements, deviceInstallations, devices, sensors, deviceBuses, modbusChannels, deviceModels, deviceVendors, deviceModelSensors, deviceModelInputs, deviceModelOutputs, deviceOutputLinks, meterConfigs, meterModels, sensorTypes, supplyLinks, supplyServes, PLACE_KINDS, VISIBILITIES, type PlaceKind } from "../db/schema";
import { MODBUS_MODELS, categoryOfType, hasModbus, isAircraftModel, measureOfType, utilityOfEquipmentType } from "@zc8/types";
import { organization, user } from "../db/auth/schema";
import { isDenied, legacyDataOrg, resolveAccess, type Access } from "../access/guard";
import { canEditTeamRow, teamRights, type TeamRights } from "../access/team-rights";
import { projects } from "../db/projects/schema";
import { chain, managerRows, manages } from "../places/access";
import { placements as planPlacements } from "../db/buildings/schema";
import { lnsDevices, lnsGateways } from "../db/lns/schema";
import { lastStatesOf } from "../live/last";
import { queryLatest } from "./timeseries";
import { oneOf } from "../lib/one-of";
import { readerConflict } from "../measure/meter-reader";

const ASSET_SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DEVICE_TYPES = ["lorawan", "ip"] as const;

// Postgres error codes: 23505 = unique_violation, 23503 = foreign_key_violation. Both are
// expected, user-correctable input errors (a duplicate slug, a reference to an id that doesn't
// exist) — worth a clean 4xx instead of a raw 500 with a driver-specific error message.
//
// Drizzle wraps the real driver error in a DrizzleQueryError; Bun's native SQL client (see
// src/db/client.ts) then nests the actual Postgres error under `.cause`, with the SQLSTATE at
// `.cause.errno` — *not* `.cause.code`, which instead holds a generic Bun-specific string
// ("ERR_POSTGRES_SERVER_ERROR") that's the same for every server-side Postgres error regardless
// of which constraint failed. Confirmed by triggering a real unique-violation and logging the
// full error shape rather than guessing.
function pgErrorCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null || !("cause" in err)) return undefined;
  const cause = (err as { cause?: unknown }).cause;
  if (typeof cause !== "object" || cause === null || !("errno" in cause)) return undefined;
  return (cause as { errno?: string }).errno;
}

// read: the three lists (devices, assets, sensors) also serve the Live app's feed (D59) -- names
// for what streams by -- and Inventory's Tasks (D110: what each OpenProject task concerns); every write still needs the
// Devices app.
// D100: installing a device has one route for every app, so the apps that install devices (Inventory: a device's item;
// Places: a place's devices) reach it and the place tree it reads; who may move what is checked in the route.
const INSTALL_APPS = ["devices", "inventory", "places"] as const;
async function registryAccess(request: Request, set: { status?: number | string }, read: boolean | "install" = false): Promise<Access | { error: string }> {
  const access = await resolveAccess(request, read === "install" ? [...INSTALL_APPS] : read ? ["devices", "live", "inventory"] : ["devices"]);
  if (isDenied(access)) {
    set.status = access.status;
    return { error: access.error };
  }
  return access;
}

// D101/D129: a supply point is renamed, re-coded or deleted where it is listed -- Places' What's here, Energy / Water ›
// Supply -- so those apps' users reach these two routes for supply points only (team rights still apply).
async function supplyAccess(request: Request, set: { status?: number | string }, assetId: string): Promise<Access | { error: string }> {
  const full = await resolveAccess(request, ["devices"]);
  if (!isDenied(full)) return full;
  const any = await registryAccess(request, set, "install");
  if ("error" in any) return any;
  const [a] = await db.select({ category: assets.category }).from(assets).where(and(eq(assets.id, assetId), inOrg(assets.organization_id, any)));
  if (a?.category !== "supply") return (set.status = 403), { error: "edit places in Places and equipment in Inventory" };
  set.status = 200;
  return any;
}

// Narrows a query to the caller's org; undefined (no extra predicate) for the service token.
// drizzle's and() drops undefined operands, so and(eq(id), inOrg(...)) is always safe.
function inOrg(column: Parameters<typeof eq>[0], access: Access): SQL | undefined {
  return access.kind === "user" ? eq(column, access.orgId) : undefined;
}

// Org for a new row: a user's own active org, never one named in the body; the service token may
// name one, else LEGACY_DATA_ORG (resolveOrgId).
// Channels inherit their org from bus -> device; scope by the caller's devices' buses.
function channelInOrg(access: Access): SQL | undefined {
  if (access.kind !== "user") return undefined;
  return inArray(
    modbusChannels.device_bus_id,
    db
      .select({ id: deviceBuses.id })
      .from(deviceBuses)
      .innerJoin(devices, eq(devices.id, deviceBuses.device_id))
      .where(eq(devices.organization_id, access.orgId)),
  );
}

// Devices restricted to a team (visibility "team", D43) are hidden from everyone but that team's
// members and org owners/admins; service callers (the Go loaders) see everything.
async function deviceVisible(access: Access): Promise<SQL | undefined> {
  if (access.kind !== "user") return undefined;
  const r = await teamRights(access);
  if (r.orgAdmin) return undefined;
  return r.member.size ? or(ne(devices.visibility, "team"), inArray(devices.team_id, [...r.member])) : ne(devices.visibility, "team");
}

// Who may set a device's team / visibility (D43): any member creates org devices; only a team's
// members may give it to that team or restrict it to it; moving it from a team takes that team's
// lead (or an org owner/admin), and taking an org device into a team takes an org owner/admin.
function teamChangeError(r: TeamRights, current: { team_id: string | null; visibility: string } | null, next: { team_id?: string | null; visibility?: string }): string | null {
  if (r.orgAdmin || r.service) return null;
  const team = next.team_id !== undefined ? next.team_id : (current?.team_id ?? null);
  if (next.team_id !== undefined && next.team_id !== (current?.team_id ?? null)) {
    if (next.team_id && !r.member.has(next.team_id)) return "you can only give a device to a team you belong to";
    if (current && (current.team_id ? !r.lead.has(current.team_id) : true)) return "only org owners/admins and the owning team's leads can move a device between teams";
  }
  if ((next.visibility ?? current?.visibility) === "team" && !team) return "a device restricted to a team needs a team";
  if (next.visibility !== undefined && next.visibility !== current?.visibility && team && !r.member.has(team)) return "only the device's team can change who sees it";
  return null;
}

const orgForCreate = async (access: Access, explicit: string | null | undefined) =>
  access.kind === "user" ? access.orgId : resolveOrgId(explicit);

const idParam = t.Object({ id: t.String() });

// Tenancy for this legacy token-authenticated surface (no session, so no "current org"): a write
// may name its organization_id explicitly; otherwise it lands in LEGACY_DATA_ORG (an org
// slug, "imt" for the single-tenant registry this replaced). Neither -> 400, never a guess.
// Sensors never take one: they inherit their device's org.
async function resolveOrgId(explicit: string | null | undefined): Promise<string | null> {
  if (explicit) return explicit;
  const slug = legacyDataOrg();
  if (!slug) return null;
  const [org] = await db.select({ id: organization.id }).from(organization).where(eq(organization.slug, slug));
  return org?.id ?? null;
}

const NO_ORG = { error: "organization_id is required (or set LEGACY_DATA_ORG on the API)" };

// Coordinates reuse this project's own existing convention: packages/go-parse's AT101 asset
// tracker decoder already writes sensor_type "latitude"/"longitude" (record.go) — full words,
// not Google Maps JS SDK's internal lat/lng shorthand or GIS's abbreviated "lon". altitude
// follows the same full-word style for consistency. Stored in assets.asset_coords (jsonb,
// previously unused/undefined shape) rather than new columns — no migration needed.
const coordsSchema = t.Object({
  latitude: t.Number(),
  longitude: t.Number(),
  altitude: t.Optional(t.Nullable(t.Number())),
});

// 23503 = foreign_key_violation on DELETE means other rows still reference this one — a
// real, user-correctable state (detach/delete the dependents first), not a 500.
function deleteFkError(entity: string, dependents: string): { error: string } {
  return { error: `cannot delete this ${entity}: ${dependents} still reference it` };
}

// Asset edits (DECISIONS.md D35): org owners/admins and the service token edit any asset; a team
// lead edits the assets owned by their team (assets.team_id); everyone else only reads. Moving an
// asset between owners needs the right on both sides.
// D86: installation rows with the asset's current name (or the name it had) and who did it.
async function installationRows(where: SQL) {
  const by = sql<string | null>`(select ${user.name} from ${user} where ${user.id} = ${deviceInstallations.installed_by})`;
  const rb = sql<string | null>`(select ${user.name} from ${user} where ${user.id} = ${deviceInstallations.removed_by})`;
  return db
    .select({
      id: deviceInstallations.id,
      device_id: deviceInstallations.device_id,
      device_model: devices.device_model,
      serial_number: devices.serial_number,
      dev_eui: devices.dev_eui,
      asset_id: deviceInstallations.asset_id,
      asset_name: sql<string | null>`coalesce(${assets.asset_name}, ${deviceInstallations.asset_name})`,
      installed_at: deviceInstallations.installed_at,
      removed_at: deviceInstallations.removed_at,
      installed_by: by,
      removed_by: rb,
      note: deviceInstallations.note,
      removal_note: deviceInstallations.removal_note,
    })
    .from(deviceInstallations)
    .innerJoin(devices, eq(devices.id, deviceInstallations.device_id))
    .leftJoin(assets, eq(assets.id, deviceInstallations.asset_id))
    .where(where)
    .orderBy(sql`${deviceInstallations.installed_at} desc`, sql`${deviceInstallations.id} desc`);
}

const NOT_YOURS = { error: "only org owners/admins and the owning team's leads can edit this asset" };
async function assetOwner(id: string, access: Access) {
  const [row] = await db.select({ team_id: assets.team_id }).from(assets).where(and(eq(assets.id, id), inOrg(assets.organization_id, access)));
  return row;
}

// Which LoRaWAN network server each device / gateway is on (the D30/D53 mirror's link), so the
// Devices app can filter by it: provider = chirpstackv4 | thingpark, name = the server's own (an org may have several of
// one kind), null = none.
async function withNetworkServer<T extends { id: string }>(rows: T[]) {
  type Link = { id: string; provider: string; name: string };
  const links = rows.length
    ? ((await db
        .execute(
          sql`select x.registry_device_id as id, s.id as server_id, s.provider, s.name from (
                select registry_device_id, server_id, last_seen_at from lns.devices where registry_device_id is not null
                union all select registry_device_id, server_id, last_seen_at from lns.gateways where registry_device_id is not null) x
              join lns.servers s on s.id = x.server_id
              order by x.last_seen_at desc nulls last`,
        )
        .catch(() => [])) as unknown as { id: string; server_id: string; provider: string; name: string }[])
    : [];
  // On two servers (a gateway, or a device before D133's link fix): the one that heard from it last.
  const by = new Map<string, Link>();
  for (const l of links) if (!by.has(l.id)) by.set(l.id, { id: l.server_id, provider: l.provider, name: l.name });
  return rows.map((r) => ({ ...r, network_server: by.get(r.id) ?? null }));
}

// D152: what an output may switch -- an energy supply point (a circuit, a panel: a circuit enabler, a capacitor bank) or
// a valve / pump (equipment)
const SWITCHED_EQUIPMENT = new Set(["valve", "solenoid_valve", "pump"]);
function switchTarget(a: { category: string | null; type: string | null; utility: string | null }) {
  if (a.category === "supply") return (a.utility ?? utilityOfEquipmentType(a.type)) === "energy";
  return a.category === "equipment" && SWITCHED_EQUIPMENT.has(a.type ?? "");
}

export const registry = new Elysia()
  // ── assets ──────────────────────────────────────────────────────────────────────────────
  .get("/api/registry/v0.1/assets", async ({ request, set }) => {
    const access = (await registryAccess(request, set, true)) as Access | { error: string };
    if ("error" in access) {
      // D100: the installation panel's place tree, for Inventory / Places users without Devices
      const again = await registryAccess(request, set, "install");
      if ("error" in again) return again;
      set.status = 200;
      return db.select().from(assets).where(inOrg(assets.organization_id, again));
    }
    if ("error" in access) return access;
    return db.select().from(assets).where(inOrg(assets.organization_id, access));
  })
  // What the caller may edit, for the Assets table: every team of the org (owner picker) and the
  // ones this user leads.
  .get("/api/registry/v0.1/assets/rights", async ({ request, set }) => {
    const access = await registryAccess(request, set);
    if ("error" in access) return access;
    const r = await teamRights(access);
    const teams = access.kind === "user" ? await db.select({ id: projects.id, slug: projects.slug, name: projects.displayName }).from(projects).where(eq(projects.organizationId, access.orgId)) : [];
    return { orgAdmin: r.orgAdmin, lead: [...r.lead], teams: teams.map((t) => ({ id: t.id, slug: t.slug, name: t.name.pt ?? t.name.en ?? t.slug })) };
  })
  .get(
    "/api/registry/v0.1/assets/:id",
    async ({ params, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      const [row] = await db.select().from(assets).where(and(eq(assets.id, params.id), inOrg(assets.organization_id, access)));
      if (!row) {
        set.status = 404;
        return { error: "asset not found" };
      }
      return row;
    },
    { params: idParam }
  )
  .post(
    "/api/registry/v0.1/assets",
    async ({ body, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      if (!ASSET_SLUG_PATTERN.test(body.asset_slug)) {
        set.status = 400;
        return { error: "asset_slug must be lowercase letters, digits, and hyphens only (e.g. 'pump-station-3')" };
      }
      const organization_id = await orgForCreate(access, body.organization_id);
      if (!organization_id) {
        set.status = 400;
        return NO_ORG;
      }
      if (!canEditTeamRow(await teamRights(access), body.team_id)) {
        set.status = 403;
        return { error: "only org owners/admins create org assets; team leads create their team's assets" };
      }
      // D93: this API registers equipment only (registerEquipment: its Inventory item comes with it); places are
      // created in Places.
      try {
        const row = await db.transaction((tx) =>
          registerEquipment(tx, {
            orgId: organization_id,
            teamId: body.team_id ?? null,
            name: body.asset_name,
            type: body.asset_type ?? null,
            slug: body.asset_slug,
            coords: body.asset_coords ?? null,
            parentId: body.parent_asset_id ?? null,
            via: "registry",
            createdBy: "userId" in access ? (access.userId as string) : null,
          }),
        );
        set.status = 201;
        return row;
      } catch (err) {
        const f = placeFailure(err);
        if (f && pgErrorCode(err) !== "23505" && pgErrorCode(err) !== "23503") {
          set.status = f.status;
          return { error: f.error };
        }
        if (pgErrorCode(err) === "23505") {
          set.status = 409;
          return { error: `asset_slug "${body.asset_slug}" already exists` };
        }
        if (pgErrorCode(err) === "23503") {
          set.status = 400;
          return { error: "parent_asset_id or team_id does not reference an existing asset/team of this org" };
        }
        throw err;
      }
    },
    {
      body: t.Object({
        organization_id: t.Optional(t.Nullable(t.String())),
        team_id: t.Optional(t.Nullable(t.String({ format: "uuid" }))),
        asset_name: t.String(),
        asset_slug: t.String(),
        asset_type: t.Optional(t.Nullable(t.String())),
        asset_coords: t.Optional(t.Nullable(coordsSchema)),
        parent_asset_id: t.Optional(t.Nullable(t.String())),
      }),
    }
  )
  .patch(
    "/api/registry/v0.1/assets/:id",
    async ({ params, body, request, set }) => {
      const access = await supplyAccess(request, set, params.id);
      if ("error" in access) return access;
      if (body.asset_slug !== undefined && !ASSET_SLUG_PATTERN.test(body.asset_slug)) {
        set.status = 400;
        return { error: "asset_slug must be lowercase letters, digits, and hyphens only" };
      }
      const current = await assetOwner(params.id, access);
      if (!current) {
        set.status = 404;
        return { error: "asset not found" };
      }
      const rights = await teamRights(access);
      if (!canEditTeamRow(rights, current.team_id) || (body.team_id !== undefined && !canEditTeamRow(rights, body.team_id))) {
        set.status = 403;
        return NOT_YOURS;
      }
      // D133: a supply point's type decides what it measures; becoming a condition (a reservoir's level) -- refused while
      // others are fed by it, otherwise it serves nothing; D135: its own fed-by link stays (it hangs on the chain)
      const measure = body.asset_type !== undefined ? measureOfType(body.asset_type) : null;
      // D150: a meter moved here (parent_asset_id) stands only at a supply point of its utility; a pipe size only on a
      // water / gas supply point
      if (body.parent_asset_id !== undefined || body.pipe_dn !== undefined) {
        const [me] = await db.select({ category: assets.category, utility: assets.utility, type: assets.asset_type, orgId: assets.organization_id }).from(assets).where(and(eq(assets.id, params.id), inOrg(assets.organization_id, access)));
        // D155: a supply point always stands in a place
        if (me?.category === "supply" && body.parent_asset_id !== undefined) {
          const no = await supplyParentRefusal(db, me.orgId, body.parent_asset_id);
          if (no) return (set.status = 409), no;
        }
        if (me?.category === "meter" && body.parent_asset_id) {
          const no = await meterSupplyRefusal(db, me.orgId, params.id, body.parent_asset_id);
          if (no) return (set.status = 409), no;
        }
        const u = me?.utility ?? utilityOfEquipmentType(body.asset_type ?? me?.type);
        if (body.pipe_dn != null && (me?.category !== "supply" || u === "energy")) return (set.status = 400), { error: "a pipe size is given on water and gas supply points only" };
      }
      if (measure === "condition") {
        const [fed] = await db.select({ id: supplyLinks.id }).from(supplyLinks).where(and(eq(supplyLinks.fed_by, params.id), isNull(supplyLinks.valid_to))).limit(1);
        if (fed) return (set.status = 409), { error: "supply points are fed by this one: move them before making it a condition (a level)" };
      }
      try {
        const [row] = await db.transaction(async (tx) => {
          if (measure === "condition") {
            await tx.delete(supplyServes).where(eq(supplyServes.supply_id, params.id));
          }
          return tx
            .update(assets)
            .set({ ...body, ...(body.code !== undefined ? { code: normalizePlaceCode(body.code) } : {}), ...(measure ? { measure: measure === "condition" ? "condition" : null } : {}), updated_at: new Date() })
            .where(and(eq(assets.id, params.id), inOrg(assets.organization_id, access)))
            .returning();
        });
        if (!row) {
          set.status = 404;
          return { error: "asset not found" };
        }
        return row;
      } catch (err) {
        if (pgErrorCode(err) === "23505") {
          set.status = 409;
          return { error: `asset_slug "${body.asset_slug}" already exists` };
        }
        if (pgErrorCode(err) === "23503") {
          set.status = 400;
          return { error: "parent_asset_id or team_id does not reference an existing asset/team of this org" };
        }
        throw err;
      }
    },
    {
      params: idParam,
      body: t.Object({
        asset_name: t.Optional(t.String()),
        asset_slug: t.Optional(t.String()),
        asset_type: t.Optional(t.Nullable(t.String({ maxLength: 60 }))),
        team_id: t.Optional(t.Nullable(t.String({ format: "uuid" }))),
        asset_coords: t.Optional(t.Nullable(coordsSchema)),
        parent_asset_id: t.Optional(t.Nullable(t.String())),
        // D129: a supply point's code ("QGBT-A"), formatted like a place's; null clears it
        code: t.Optional(t.Nullable(t.String({ maxLength: 40 }))),
        // D150: a water / gas supply point's pipe, nominal diameter DN in mm; null clears it
        pipe_dn: t.Optional(t.Nullable(t.Integer({ minimum: 6, maximum: 3000 }))),
      }),
    }
  )
  .delete(
    "/api/registry/v0.1/assets/:id",
    async ({ params, request, set }) => {
      const access = await supplyAccess(request, set, params.id);
      if ("error" in access) return access;
      const current = await assetOwner(params.id, access);
      if (!current) {
        set.status = 404;
        return { error: "asset not found" };
      }
      if (!canEditTeamRow(await teamRights(access), current.team_id)) {
        set.status = 403;
        return NOT_YOURS;
      }
      try {
        const [row] = await db.delete(assets).where(and(eq(assets.id, params.id), inOrg(assets.organization_id, access))).returning({ id: assets.id });
        if (!row) {
          set.status = 404;
          return { error: "asset not found" };
        }
        return row;
      } catch (err) {
        if (pgErrorCode(err) === "23503") {
          set.status = 409;
          return deleteFkError("asset", "devices, sensors, or child assets");
        }
        throw err;
      }
    },
    { params: idParam }
  )

  // ── devices ─────────────────────────────────────────────────────────────────────────────
  // The device catalog for the New device form: vendor -> model, and what the model decides --
  // connectivity (device_type), kind (end device / gateway), aircraft (Drones app), built-in sensors.
  .get("/api/registry/v0.1/device-models", async ({ request, set }) => {
    const access = await registryAccess(request, set);
    if ("error" in access) return access;
    const [models, sensorRows, supplyTypes, inputRows, outputRows] = await Promise.all([
      db
        .select({ id: deviceModels.id, code: deviceModels.code, name: deviceModels.name, description: deviceModels.description, device_type: deviceModels.device_type, kind: deviceModels.kind, video: deviceModels.video, equipment_type: deviceModels.equipment_type, vendor_code: deviceVendors.code, vendor: deviceVendors.name })
        .from(deviceModels)
        .innerJoin(deviceVendors, eq(deviceVendors.id, deviceModels.vendor_id)),
      db.select({ model: deviceModelSensors.device_model_id, sensor_type: deviceModelSensors.sensor_type }).from(deviceModelSensors),
      db.select({ code: sensorTypes.code, utility: sensorTypes.supply_utility }).from(sensorTypes).where(inArray(sensorTypes.supply_utility, ["energy", "water", "gas"])),
      db.select({ model: deviceModelInputs.model_code, input: deviceModelInputs.input, kind: deviceModelInputs.kind, types: deviceModelInputs.sensor_types, note: deviceModelInputs.note }).from(deviceModelInputs),
      db.select({ model: deviceModelOutputs.model_code, output: deviceModelOutputs.output, kind: deviceModelOutputs.kind, note: deviceModelOutputs.note }).from(deviceModelOutputs),
    ]);
    const utilityOfType = new Map(supplyTypes.map((r) => [r.code, r.utility]));
    return models
      .map(({ id, ...m }) => {
        const sensorList = sensorRows.filter((s) => s.model === id).map((s) => s.sensor_type);
        const inputs = inputRows.filter((i) => i.model === m.code).map(({ model: _, ...i }) => i);
        // D150: what it measures by itself (built-in supply sensors, not an input's) and its type's: a device that is a meter
        const own = new Set<string>(sensorList.filter((st) => !inputs.some((i) => i.types.includes(st))).map((st) => utilityOfType.get(st)).filter((u): u is string => !!u));
        const typed = utilityOfEquipmentType(m.equipment_type);
        if (typed) own.add(typed);
        const outputs = outputRows.filter((o) => o.model === m.code).map(({ model: _, ...o }) => o);
        return { ...m, aircraft: isAircraftModel(m.code), sensors: sensorList, utilities: [...own], inputs, outputs };
      })
      .sort((a, b) => a.vendor.localeCompare(b.vendor) || a.name.localeCompare(b.name));
  })
  .get("/api/registry/v0.1/devices", async ({ request, set }) => {
    const access = await registryAccess(request, set, true);
    if ("error" in access) return access;
    const rows = await db.select().from(devices).where(and(inOrg(devices.organization_id, access), await deviceVisible(access)));
    // D81: each device's inventory number (its inventory item), when it has one
    const codes = await inventoryCodes(access.kind === "user" ? access.orgId : null, rows.map((r) => r.id));
    // D137: what its catalog model is (an energy meter, a hydrometer, a Modbus gateway...): the supply editor offers meters only
    const models = rows.length ? await db.select({ code: deviceModels.code, type: deviceModels.equipment_type }).from(deviceModels).where(inArray(deviceModels.code, [...new Set(rows.map((r) => r.device_model))])) : [];
    const typeOf = new Map(models.map((m) => [m.code, m.type]));
    // D150: the utilities it measures by itself (built-in supply sensors: not through an input, not a meter's) and its
    // model's -- a supply point offers only meters of its own utility
    const ids = rows.map((r) => r.id);
    const own = ids.length
      ? await db
          .selectDistinct({ id: sensors.device_id, utility: sensorTypes.supply_utility })
          .from(sensors)
          .innerJoin(sensorTypes, eq(sensorTypes.code, sensors.sensor_type))
          .innerJoin(devices, eq(devices.id, sensors.device_id))
          .leftJoin(modbusChannels, eq(modbusChannels.sensor_id, sensors.id))
          .where(
            and(
              inArray(sensors.device_id, ids),
              inArray(sensorTypes.supply_utility, ["energy", "water", "gas"]),
              isNull(sensors.input),
              isNull(sensors.meter_id),
              isNull(modbusChannels.meter_asset_id),
              sql`not exists (select 1 from public.device_model_inputs i where i.model_code = ${devices.device_model} and ${sensors.sensor_type} = any(i.sensor_types))`,
            ),
          )
      : [];
    const utilitiesOf = new Map<string, Set<string>>();
    for (const r of rows) {
      const u = utilityOfEquipmentType(typeOf.get(r.device_model));
      if (u) utilitiesOf.set(r.id, new Set([u]));
    }
    for (const o of own) if (o.utility) (utilitiesOf.get(o.id) ?? utilitiesOf.set(o.id, new Set()).get(o.id)!).add(o.utility);
    // D100: its item's id too -- Devices links to it; the number is changed in Inventory once given
    return withNetworkServer(rows.map((r) => ({ ...r, equipment_type: typeOf.get(r.device_model) ?? null, utilities: [...(utilitiesOf.get(r.id) ?? [])], inventory_code: codes.get(r.id)?.code ?? null, inventory_item_id: codes.get(r.id)?.itemId ?? null })));
  })
  // Last activity of every device the caller sees, and the newest value of each of its sensor types
  // (the Devices app's "Last activity" / "Last value" columns). Sources, freshest wins:
  //   nats    KV LAST, which the parser keeps for every decoded message (src/live/last.ts)
  //   influx  the newest stored reading of the last 7 days, for devices not on NATS yet or whose LAST
  //           entry is over 10 minutes old (D5)
  //   lns     the network server's last uplink/status (a LoRaWAN device heard but not decoded)
  .get("/api/registry/v0.1/activity", async ({ request, set }) => {
    const access = await registryAccess(request, set, true);
    if ("error" in access) return access;
    if (access.kind !== "user") return { devices: {}, values: {} };
    const rows = await db.select({ id: devices.id }).from(devices).where(and(inOrg(devices.organization_id, access), await deviceVisible(access)));
    const ids = rows.map((r) => r.id);
    type Seen = { t: number; source: "nats" | "influx" | "lns" };
    const seen: Record<string, Seen> = {};
    const values: Record<string, Record<string, { v: number; t: number }>> = {};
    const bump = (d: string, t: number, source: Seen["source"]) => {
      if (Number.isFinite(t) && (!seen[d] || seen[d]!.t < t)) seen[d] = { t, source };
    };
    const put = (d: string, type: string, v: number, t: number) => {
      const m = (values[d] ??= {});
      if (!m[type] || m[type]!.t < t) m[type] = { v, t };
    };
    const now = Date.now();
    const nats = await lastStatesOf(access.orgSlug, ids);
    for (const [d, st] of nats ?? []) {
      bump(d, st.t, "nats");
      for (const [type, x] of st.values) put(d, type, x.v, x.t);
    }
    // Devices not in LAST, or whose LAST entry is stale (the NATS path can lag the legacy MQTT one, D5):
    // also read their newest stored reading; the fresher of the two wins.
    const rest = ids.filter((d) => !nats?.has(d) || now - nats.get(d)!.t > 10 * 60_000);
    const [influx, radio] = await Promise.all([
      rest.length ? queryLatest(access.orgSlug, { deviceIds: rest, start: now - 7 * 86_400_000, end: now + 60_000 }).catch((err) => (console.warn("[registry] latest from InfluxDB failed:", (err as Error).message), [])) : [],
      ids.length
        ? Promise.all([
            db.select({ d: lnsDevices.registryDeviceId, t: lnsDevices.lastSeenAt }).from(lnsDevices).where(inArray(lnsDevices.registryDeviceId, ids)),
            db.select({ d: lnsGateways.registryDeviceId, t: lnsGateways.lastSeenAt }).from(lnsGateways).where(inArray(lnsGateways.registryDeviceId, ids)),
          ]).then(([a, b]) => [...a, ...b])
        : [],
    ]);
    for (const r of influx) {
      put(r.deviceId, r.sensorType, r.v, r.t);
      bump(r.deviceId, r.t, "influx");
    }
    for (const r of radio) if (r.d && r.t) bump(r.d, r.t.getTime(), "lns");
    return { devices: seen, values };
  })
  .get(
    "/api/registry/v0.1/devices/:id",
    async ({ params, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      const [row] = await db.select().from(devices).where(and(eq(devices.id, params.id), inOrg(devices.organization_id, access), await deviceVisible(access)));
      if (!row) {
        set.status = 404;
        return { error: "device not found" };
      }
      return row;
    },
    { params: idParam }
  )
  .post(
    "/api/registry/v0.1/devices",
    async ({ body, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      if (!DEVICE_TYPES.includes(body.device_type as (typeof DEVICE_TYPES)[number])) {
        set.status = 400;
        return { error: `device_type must be one of: ${DEVICE_TYPES.join(", ")}` };
      }
      const organization_id = await orgForCreate(access, body.organization_id);
      if (!organization_id) {
        set.status = 400;
        return NO_ORG;
      }
      const denied = teamChangeError(await teamRights(access), null, { team_id: body.team_id ?? null, visibility: body.visibility ?? "org" });
      if (denied) {
        set.status = 403;
        return { error: denied };
      }
      // D88: the one way in (catalog models only; the model decides type and kind; the plan limit)
      try {
        const row = await registerDevice(db, {
          orgId: organization_id,
          model: body.device_model,
          via: access.kind === "user" ? "devices" : "api",
          createdBy: access.kind === "user" ? access.userId : null,
          serial: body.serial_number,
          devEui: body.dev_eui,
          mac: body.mac_address,
          teamId: body.team_id,
          visibility: body.visibility,
          assetId: body.asset_id,
          catalogSensors: false, // the Devices form adds the sensors it ticked
        });
        set.status = 201;
        return row;
      } catch (err) {
        const f = registerFailure(err);
        if (!f) throw err;
        set.status = f.status;
        return { error: f.error };
      }
    },
    {
      body: t.Object({
        organization_id: t.Optional(t.Nullable(t.String())),
        team_id: t.Optional(t.Nullable(t.String())),
        visibility: t.Optional(oneOf(VISIBILITIES)),
        device_model: t.String(),
        device_type: t.String(),
        serial_number: t.Optional(t.Nullable(t.String())),
        dev_eui: t.Optional(t.Nullable(t.String())),
        mac_address: t.Optional(t.Nullable(t.String())),
        asset_id: t.Optional(t.Nullable(t.String())),
      }),
    }
  )
  // D81: a device's inventory number -- the org's own number for that physical unit (typed or scanned from
  // the asset system's barcode). Links the inventory item that has it, or creates it; null unlinks.
  .put(
    "/api/registry/v0.1/devices/:id/inventory",
    async ({ params, body, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      if (access.kind !== "user") {
        set.status = 403;
        return { error: "users only" };
      }
      const [d] = await db
        .select({ team_id: devices.team_id })
        .from(devices)
        .where(and(eq(devices.id, params.id), inOrg(devices.organization_id, access), await deviceVisible(access)));
      if (!d) {
        set.status = 404;
        return { error: "device not found" };
      }
      if (!canEditTeamRow(await teamRights(access), d.team_id)) {
        set.status = 403;
        return NOT_YOURS;
      }
      const r = await setDeviceInventory(access.orgId, params.id, body.code, access.userId);
      if ("error" in r) {
        set.status = r.status;
        return { error: r.error };
      }
      return r;
    },
    { params: idParam, body: t.Object({ code: t.Nullable(t.String({ maxLength: 80 })) }) },
  )
  // D86: installation history. A device's installations (newest first) and an asset's (what measured it, when).
  .get(
    "/api/registry/v0.1/devices/:id/installations",
    async ({ params, request, set }) => {
      const access = await registryAccess(request, set, "install");
      if ("error" in access) return access;
      const [d] = await db.select({ id: devices.id }).from(devices).where(and(eq(devices.id, params.id), inOrg(devices.organization_id, access), await deviceVisible(access)));
      if (!d) {
        set.status = 404;
        return { error: "device not found" };
      }
      return installationRows(eq(deviceInstallations.device_id, d.id));
    },
    { params: idParam, detail: { summary: "A device's installation history (D86)", tags: ["registry"] } },
  )
  .get(
    "/api/registry/v0.1/assets/:id/installations",
    async ({ params, request, set }) => {
      const access = await registryAccess(request, set, "install");
      if ("error" in access) return access;
      const [a] = await db.select({ id: assets.id }).from(assets).where(and(eq(assets.id, params.id), inOrg(assets.organization_id, access)));
      if (!a) {
        set.status = 404;
        return { error: "asset not found" };
      }
      // devices restricted to another team stay hidden here too
      const visible = await deviceVisible(access);
      const ids = (await db.select({ id: devices.id }).from(devices).where(and(inOrg(devices.organization_id, access), visible))).map((r) => r.id);
      if (!ids.length) return [];
      return installationRows(and(eq(deviceInstallations.asset_id, a.id), inArray(deviceInstallations.device_id, ids))!);
    },
    { params: idParam, detail: { summary: "The devices an asset has had, and when (D86)", tags: ["registry"] } },
  )
  // Install, move or remove: asset_id = where it goes now (null = removed, back to stock). The database
  // closes the open installation and opens the next one (trigger on devices.asset_id); this route only adds
  // who and why. Same rights as editing the device.
  .put(
    "/api/registry/v0.1/devices/:id/installation",
    async ({ params, body, request, set }) => {
      const access = await registryAccess(request, set, "install");
      if ("error" in access) return access;
      if (access.kind !== "user") {
        set.status = 403;
        return { error: "users only" };
      }
      const [d] = await db
        .select({ id: devices.id, team_id: devices.team_id, asset_id: devices.asset_id })
        .from(devices)
        .where(and(eq(devices.id, params.id), inOrg(devices.organization_id, access), await deviceVisible(access)));
      if (!d) {
        set.status = 404;
        return { error: "device not found" };
      }
      const rights = await teamRights(access);
      if (!canEditTeamRow(rights, d.team_id)) {
        // D100: Places' manager teams (D42) place the org's devices (and their own teams') in the buildings
        // they manage -- both where it is now and where it goes must be inside one of them
        const mgr = await managerRows(access.orgId, rights.member);
        let allowed = (d.team_id === null || rights.member.has(d.team_id)) && mgr.some((m) => m.role === "admin");
        if (allowed) {
          const parentOf = new Map((await db.select({ id: assets.id, p: assets.parent_asset_id }).from(assets).where(eq(assets.organization_id, access.orgId))).map((r) => [r.id, r.p]));
          const r = { orgAdmin: false, mgr };
          for (const at of [d.asset_id, body.asset_id ?? null]) if (at && !manages(r, chain(parentOf, at), "admin")) allowed = false;
          if (!d.asset_id && !body.asset_id) allowed = false;
        }
        if (!allowed) {
          set.status = 403;
          return { error: "only org owners/admins, the device's team leads or the managers of the building can install it" };
        }
      }
      let mobileTarget = false;
      let target: { id: string; category: string | null; team_id: string | null } | null = null;
      if (body.asset_id) {
        const [a] = await db.select({ id: assets.id, mobile: assets.mobile, category: assets.category, team_id: assets.team_id }).from(assets).where(and(eq(assets.id, body.asset_id), eq(assets.organization_id, access.orgId)));
        if (!a) {
          set.status = 400;
          return { error: "place, supply point, vehicle or equipment not found in this organization" };
        }
        mobileTarget = a.mobile;
        target = a;
      }
      // D129 option B: supply is measured at supply points. A device that measures energy / water / gas by itself goes to
      // one -- `supply` makes it in the chosen place (or in the chosen supply point: a circuit in a panel) first -- never
      // straight into a room or a floor.
      if (body.supply && target?.category !== "place" && target?.category !== "supply") return (set.status = 400), { error: "a new supply point needs asset_id: the place (or supply point) it is in" };
      if (body.supply?.type && categoryOfType(body.supply.type) !== "supply") return (set.status = 400), { error: `${body.supply.type} is not a supply point type (a panel, a circuit, a tank, a water entrance...)` };
      if (target?.category === "place" && !body.supply) {
        const u = await builtInUtilities(db, access.orgId, d.id);
        if (u.length) return (set.status = 409), { error: `this device measures ${u.join(" and ")}: install it at a supply point (a panel, a tank, a water entrance) -- create one in this place`, code: "needs_supply_point", utilities: u };
      }
      // D150: a supply point takes meters of its utility; a meter reader goes to its meter (Inventory), not here
      if (target?.category === "supply" && !body.supply) {
        const no = await deviceSupplyRefusal(db, access.orgId, d.id, target.id);
        if (no) return (set.status = 409), no;
      }
      if (body.supply && (await isReaderDevice(db, access.orgId, d.id))) return (set.status = 409), { error: "this device reads meters: create the supply point, put its meter there and attach the device to the meter in Inventory", code: "reader_reads_meters" };
      if (!body.supply && (body.asset_id ?? null) === d.asset_id) return { ok: true, unchanged: true };
      try {
        await db.transaction(async (tx) => {
          let assetId = body.asset_id ?? null;
          if (body.supply && target) {
            const sp = await registerSupplyPoint(tx, { orgId: access.orgId, teamId: target.team_id, name: body.supply.name, type: body.supply.type ?? null, code: body.supply.code ?? null, parentId: target.id, createdBy: access.userId });
            assetId = sp.id;
          }
          await tx.execute(sql`select set_config('zc8.install_by', ${access.userId}, true), set_config('zc8.install_note', ${body.note?.trim() || ""}, true)`);
          await tx.update(devices).set({ asset_id: assetId, updated_at: new Date() }).where(eq(devices.id, d.id));
          // its pin on a floor plan stays only while it is still on that plan (the plan's place or inside it)
          await tx.delete(planPlacements).where(
            and(
              eq(planPlacements.deviceId, d.id),
              assetId ? sql`not (${planPlacements.planAssetId} = ${assetId}::uuid or ${planPlacements.planAssetId} = any(coalesce((select ancestors from public.assets where id = ${assetId}::uuid), '{}'::uuid[])))` : undefined,
            ),
          );
          // D93: a tracker on a mobile asset (a vehicle) reports the vehicle's position: class vehicle (2-year retention),
          // unless the device already says otherwise
          if (mobileTarget) await tx.update(devices).set({ data_class: "vehicle" }).where(and(eq(devices.id, d.id), isNull(devices.data_class)));
          // D128/D129: its supply sensors to the supply point it is at (or its meters' supply points)
          await attributeDevice(tx, access.orgId, d.id);
        });
      } catch (e) {
        const f = placeFailure(e);
        if (!f) throw e;
        return (set.status = f.status), { error: f.error };
      }
      return { ok: true };
    },
    {
      params: idParam,
      body: t.Object({
        asset_id: t.Nullable(t.String({ format: "uuid" })),
        note: t.Optional(t.String({ maxLength: 500 })),
        // D129 option B: a new supply point in the chosen place or supply point (asset_id), the device installed at it
        supply: t.Optional(t.Object({ name: t.String({ minLength: 1, maxLength: 120 }), type: t.Optional(t.Nullable(t.String({ maxLength: 60 }))), code: t.Optional(t.Nullable(t.String({ maxLength: 40 }))) })),
      }),
      detail: { summary: "Install, move or remove a device (D86)", tags: ["registry"] },
    },
  )
  // D128: what each of a device's sensors measures -- its type's supply (utility, role), the input it comes through,
  // the meter wired to it and the supply point it is attributed to (D129) -- plus the model's inputs.
  .get(
    "/api/registry/v0.1/devices/:id/measures",
    async ({ params, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      const [d] = await db.select({ id: devices.id, model: devices.device_model, orgId: devices.organization_id }).from(devices).where(and(eq(devices.id, params.id), inOrg(devices.organization_id, access), await deviceVisible(access)));
      if (!d) return (set.status = 404), { error: "device not found" };
      const rows = await db
        .select({ id: sensors.id, type: sensors.sensor_type, name: sensors.sensor_name, index: sensors.device_index, input: sensors.input, meterId: sensors.meter_id, supplyId: sensors.asset_id, utility: sensorTypes.supply_utility, role: sensorTypes.supply_role, modbusMeter: modbusChannels.meter_asset_id })
        .from(sensors)
        .innerJoin(sensorTypes, eq(sensorTypes.code, sensors.sensor_type))
        .leftJoin(modbusChannels, eq(modbusChannels.sensor_id, sensors.id))
        .where(eq(sensors.device_id, d.id))
        .orderBy(sensors.sensor_type, sensors.device_index);
      const inputs = await db.select({ input: deviceModelInputs.input, kind: deviceModelInputs.kind, types: deviceModelInputs.sensor_types, note: deviceModelInputs.note }).from(deviceModelInputs).where(eq(deviceModelInputs.model_code, d.model));
      const ids = [...new Set(rows.flatMap((r) => [r.supplyId, r.meterId ?? r.modbusMeter]).filter((x): x is string => !!x))];
      const nodes = ids.length ? await db.select({ id: assets.id, name: assets.asset_name, type: assets.asset_type, category: assets.category, utility: assets.utility, ancestors: assets.ancestors }).from(assets).where(and(eq(assets.organization_id, d.orgId), inArray(assets.id, ids))) : [];
      const up = [...new Set(nodes.flatMap((n) => n.ancestors))];
      const names = new Map((up.length ? await db.select({ id: assets.id, name: assets.asset_name, code: assets.code }).from(assets).where(inArray(assets.id, up)) : []).map((r) => [r.id, r.code ? `${r.code} · ${r.name}` : r.name]));
      const byId = new Map(nodes.map((n) => [n.id, { id: n.id, name: n.name, type: n.type, category: n.category, utility: n.utility, path: [...n.ancestors.map((a) => names.get(a) ?? ""), n.name].filter(Boolean).join(" › ") }]));
      const inputOf = (type: string, input: string | null, modbus: boolean) => input ?? inputs.find((i) => i.types.includes(type))?.input ?? (modbus ? (inputs.find((i) => i.kind === "rs485")?.input ?? "rs485") : null);
      return {
        inputs,
        sensors: rows.map((r) => ({
          id: r.id,
          type: r.type,
          name: r.name,
          index: r.index,
          input: inputOf(r.type, r.input, r.modbusMeter !== null),
          supply: r.utility ? { utility: r.utility, role: r.role } : null,
          meter: byId.get(r.meterId ?? r.modbusMeter ?? "") ?? null,
          supplyPoint: byId.get(r.supplyId ?? "") ?? null,
        })),
      };
    },
    { params: idParam, detail: { summary: "What a device's sensors measure, and where (D128)", tags: ["registry"] } },
  )
  // D128: wire the sensors of one of the device's inputs to a meter (null = nothing wired), then re-attribute.
  .put(
    "/api/registry/v0.1/devices/:id/inputs/:input",
    async ({ params, body, request, set }) => {
      const access = await registryAccess(request, set, "install");
      if ("error" in access) return access;
      if (access.kind !== "user") return (set.status = 403), { error: "users only" };
      const [d] = await db.select({ id: devices.id, team_id: devices.team_id, model: devices.device_model }).from(devices).where(and(eq(devices.id, params.id), inOrg(devices.organization_id, access), await deviceVisible(access)));
      if (!d) return (set.status = 404), { error: "device not found" };
      if (!canEditTeamRow(await teamRights(access), d.team_id)) return (set.status = 403), { error: "only org owners/admins and the device's team leads wire its inputs" };
      const [inp] = await db.select({ types: deviceModelInputs.sensor_types, kind: deviceModelInputs.kind }).from(deviceModelInputs).where(and(eq(deviceModelInputs.model_code, d.model), eq(deviceModelInputs.input, params.input)));
      if (!inp) return (set.status = 400), { error: "this model has no such input" };
      if (inp.kind === "rs485") return (set.status = 400), { error: "RS-485 meters are added with their profile (Add meter)" };
      if (body.meter_id) {
        const [m] = await db.select({ c: assets.category }).from(assets).where(and(eq(assets.id, body.meter_id), eq(assets.organization_id, access.orgId)));
        if (m?.c !== "meter") return (set.status = 400), { error: "meter_id must be a meter" };
        // D152: a pulse input counts a pulse meter -- a hydrometer, a gas meter, an energy meter's kWh pulse output -- never
        // an RS-485 meter (that one is a UC100's)
        if (inp.kind === "pulse") {
          const [mm] = await db.select({ iface: meterModels.interface }).from(meterConfigs).innerJoin(meterModels, eq(meterModels.code, meterConfigs.model_code)).where(eq(meterConfigs.meter_id, body.meter_id));
          if (mm && mm.iface !== "pulse") return (set.status = 400), { error: `this meter is read over ${mm.iface}, not by pulses`, code: "not_a_pulse_meter" };
        }
        const busy = await readerConflict(db, body.meter_id, d.id);
        if (busy) return (set.status = 409), { error: busy };
      }
      return db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('zc8.install_by', ${access.userId}, true), set_config('zc8.install_note', ${body.note?.trim() || "wired"}, true)`);
        const wired = await tx
          .update(sensors)
          .set({ meter_id: body.meter_id, input: params.input, updated_at: new Date() })
          .where(and(eq(sensors.device_id, d.id), or(eq(sensors.input, params.input), and(isNull(sensors.input), inArray(sensors.sensor_type, inp.types.length ? inp.types : ["-"])))))
          .returning({ id: sensors.id });
        const r = await attributeDevice(tx, access.orgId, d.id);
        return { ok: true, sensors: wired.length, attributed: r.attributed };
      });
    },
    {
      params: t.Object({ id: t.String({ format: "uuid" }), input: t.String({ maxLength: 40 }) }),
      body: t.Object({ meter_id: t.Nullable(t.String({ format: "uuid" })), note: t.Optional(t.String({ maxLength: 500 })) }),
      detail: { summary: "Wire a device input to a meter (D128)", tags: ["registry"] },
    },
  )
  // D152: what a device's outputs switch -- the model's outputs (device_model_outputs: a relay and its command) and, per
  // output, the thing it switches: an energy supply point (a circuit, a capacitor bank: a circuit enabler) or a valve /
  // pump (equipment; its utility is the supply point it stands at). One switch per thing.
  .get(
    "/api/registry/v0.1/devices/:id/outputs",
    async ({ params, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      const [d] = await db.select({ id: devices.id, model: devices.device_model, orgId: devices.organization_id }).from(devices).where(and(eq(devices.id, params.id), inOrg(devices.organization_id, access), await deviceVisible(access)));
      if (!d) return (set.status = 404), { error: "device not found" };
      const outs = await db.select().from(deviceModelOutputs).where(eq(deviceModelOutputs.model_code, d.model));
      const links = await db.select({ output: deviceOutputLinks.output, target: deviceOutputLinks.target_id }).from(deviceOutputLinks).where(eq(deviceOutputLinks.device_id, d.id));
      const ids = links.map((l) => l.target);
      const targets = ids.length ? await db.select({ id: assets.id, name: assets.asset_name, code: assets.code, category: assets.category, type: assets.asset_type, utility: assets.utility }).from(assets).where(inArray(assets.id, ids)) : [];
      return outs.map((o) => {
        const l = links.find((x) => x.output === o.output);
        return { output: o.output, kind: o.kind, command: o.command, note: o.note, target: targets.find((x) => x.id === l?.target) ?? null };
      });
    },
    { params: idParam, detail: { summary: "A device's outputs and what each switches (D152)", tags: ["registry"] } },
  )
  .put(
    "/api/registry/v0.1/devices/:id/outputs/:output",
    async ({ params, body, request, set }) => {
      const access = await registryAccess(request, set, "install");
      if ("error" in access) return access;
      if (access.kind !== "user") return (set.status = 403), { error: "users only" };
      const [d] = await db.select({ id: devices.id, team_id: devices.team_id, model: devices.device_model }).from(devices).where(and(eq(devices.id, params.id), inOrg(devices.organization_id, access), await deviceVisible(access)));
      if (!d) return (set.status = 404), { error: "device not found" };
      if (!canEditTeamRow(await teamRights(access), d.team_id)) return (set.status = 403), { error: "only org owners/admins and the device's team leads wire its outputs" };
      const [o] = await db.select().from(deviceModelOutputs).where(and(eq(deviceModelOutputs.model_code, d.model), eq(deviceModelOutputs.output, params.output)));
      if (!o) return (set.status = 400), { error: "this model has no such output" };
      if (body.target_id) {
        const [a] = await db.select({ id: assets.id, category: assets.category, type: assets.asset_type, utility: assets.utility, parent: assets.parent_asset_id }).from(assets).where(and(eq(assets.id, body.target_id), eq(assets.organization_id, access.orgId)));
        if (!a) return (set.status = 400), { error: "target not found in this organization" };
        const switchable = switchTarget(a);
        if (!switchable) return (set.status = 400), { error: "an output switches an energy supply point (a circuit, a capacitor bank) or a valve / pump" };
        const [taken] = await db.select({ device: deviceOutputLinks.device_id, output: deviceOutputLinks.output }).from(deviceOutputLinks).where(eq(deviceOutputLinks.target_id, a.id));
        if (taken && !(taken.device === d.id && taken.output === params.output)) return (set.status = 409), { error: "another output already switches it: one switch per thing -- unwire that one first", code: "already_switched" };
      }
      await db.transaction(async (tx) => {
        await tx.delete(deviceOutputLinks).where(and(eq(deviceOutputLinks.device_id, d.id), eq(deviceOutputLinks.output, params.output)));
        if (body.target_id) await tx.insert(deviceOutputLinks).values({ organization_id: access.orgId, device_id: d.id, output: params.output, target_id: body.target_id, set_by: access.userId });
      });
      return { ok: true };
    },
    {
      params: t.Object({ id: t.String({ format: "uuid" }), output: t.String({ maxLength: 40 }) }),
      body: t.Object({ target_id: t.Nullable(t.String({ format: "uuid" })) }),
      detail: { summary: "Wire a device output to what it switches (D152)", tags: ["registry"] },
    },
  )
  // What switches this thing (a circuit, a valve): the devices' outputs wired to it, each with its command
  .get(
    "/api/registry/v0.1/assets/:id/switches",
    async ({ params, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      return db
        .select({ deviceId: devices.id, model: devices.device_model, label: sql<string>`coalesce(${devices.serial_number}, ${devices.dev_eui}, left(${devices.id}::text, 8))`, output: deviceOutputLinks.output, command: deviceModelOutputs.command, note: deviceModelOutputs.note })
        .from(deviceOutputLinks)
        .innerJoin(devices, eq(devices.id, deviceOutputLinks.device_id))
        .innerJoin(deviceModelOutputs, and(eq(deviceModelOutputs.model_code, devices.device_model), eq(deviceModelOutputs.output, deviceOutputLinks.output)))
        .where(and(eq(deviceOutputLinks.target_id, params.id), inOrg(deviceOutputLinks.organization_id, access)));
    },
    { params: idParam, detail: { summary: "The device outputs that switch an asset (D152)", tags: ["registry"] } },
  )
  // D93: where a device or an asset is -- followed, never typed: device -> asset -> place tree (+ GPS for mobile assets).
  .get(
    "/api/registry/v0.1/devices/:id/location",
    async ({ params, request, set }) => {
      const access = await registryAccess(request, set, true);
      if ("error" in access) return access;
      if (access.kind !== "user") return (set.status = 403), { error: "users only" };
      const [d] = await db.select({ id: devices.id }).from(devices).where(and(eq(devices.id, params.id), inOrg(devices.organization_id, access), await deviceVisible(access)));
      if (!d) return (set.status = 404), { error: "device not found" };
      return locateDevice(access.orgId, access.orgSlug, d.id);
    },
    { params: idParam, detail: { summary: "Where a device is: its asset, place path, GPS (D93)", tags: ["registry"] } },
  )
  .get(
    "/api/registry/v0.1/assets/:id/location",
    async ({ params, request, set }) => {
      const access = await registryAccess(request, set, true);
      if ("error" in access) return access;
      if (access.kind !== "user") return (set.status = 403), { error: "users only" };
      const loc = await locateAsset(access.orgId, access.orgSlug, params.id);
      if (!loc) return (set.status = 404), { error: "asset not found" };
      return loc;
    },
    { params: idParam, detail: { summary: "Where an asset is: place path, GPS for mobile assets (D93)", tags: ["registry"] } },
  )
  .get(
    "/api/registry/v0.1/assets/:id/placements",
    async ({ params, request, set }) => {
      const access = await registryAccess(request, set, true);
      if ("error" in access) return access;
      const [a] = await db.select({ id: assets.id }).from(assets).where(and(eq(assets.id, params.id), inOrg(assets.organization_id, access)));
      if (!a) return (set.status = 404), { error: "asset not found" };
      const by = sql<string | null>`(select ${user.name} from ${user} where ${user.id} = ${assetPlacements.placed_by})`;
      return db
        .select({ id: assetPlacements.id, place_id: assetPlacements.place_id, place_name: assetPlacements.place_name, placed_at: assetPlacements.placed_at, removed_at: assetPlacements.removed_at, placed_by: by, note: assetPlacements.note, removal_note: assetPlacements.removal_note })
        .from(assetPlacements)
        .where(eq(assetPlacements.asset_id, a.id))
        .orderBy(desc(assetPlacements.placed_at));
    },
    { params: idParam, detail: { summary: "Where an equipment asset has stood, and when (D93)", tags: ["registry"] } },
  )
  // Move equipment, a meter, a vehicle or a supply point (the database closes the open placement and opens the next;
  // this route adds who and why).
  .put(
    "/api/registry/v0.1/assets/:id/placement",
    async ({ params, body, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      if (access.kind !== "user") return (set.status = 403), { error: "users only" };
      const [a] = await db.select({ id: assets.id, category: assets.category, team_id: assets.team_id, parent: assets.parent_asset_id }).from(assets).where(and(eq(assets.id, params.id), eq(assets.organization_id, access.orgId)));
      if (!a) return (set.status = 404), { error: "asset not found" };
      if (!["equipment", "supply", "meter", "vehicle"].includes(a.category ?? "")) return (set.status = 400), { error: "only supply points, meters, vehicles and equipment move here; places are arranged in Places" };
      if (!canEditTeamRow(await teamRights(access), a.team_id)) return (set.status = 403), { error: "only org owners/admins and the asset's team leads can move it" };
      if ((body.parent_id ?? null) === a.parent) return { ok: true, unchanged: true };
      // D155: a supply point always stands in a place
      if (a.category === "supply") {
        const no = await supplyParentRefusal(db, access.orgId, body.parent_id);
        if (no) return (set.status = 409), no;
      }
      // D150: a meter stands only at a supply point of its utility
      if (a.category === "meter" && body.parent_id) {
        const no = await meterSupplyRefusal(db, access.orgId, a.id, body.parent_id);
        if (no) return (set.status = 409), no;
      }
      try {
        await db.transaction(async (tx) => {
          await tx.execute(sql`select set_config('zc8.place_by', ${access.userId}, true), set_config('zc8.place_note', ${body.note?.trim() || ""}, true)`);
          await tx.update(assets).set({ parent_asset_id: body.parent_id ?? null, updated_at: new Date() }).where(eq(assets.id, a.id));
          // D128: what a meter's wired sensors (and the devices at its supply point) measure follows it
          if (a.category === "meter") await attributeMeter(tx, access.orgId, a.id);
        });
      } catch (e) {
        const f = placeFailure(e);
        if (!f) throw e;
        return (set.status = f.status), { error: f.error };
      }
      return { ok: true };
    },
    { params: idParam, body: t.Object({ parent_id: t.Nullable(t.String({ format: "uuid" })), note: t.Optional(t.String({ maxLength: 500 })) }), detail: { summary: "Move equipment, a meter, a vehicle or a supply point (D93, D129)", tags: ["registry"] } },
  )
  // Classify an asset made before D93 (category null): a place (kind), a supply point (in a place), a meter, a vehicle or
  // equipment (type, mobile). Org owners/admins.
  .patch(
    "/api/registry/v0.1/assets/:id/classify",
    async ({ params, body, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      if (access.kind !== "user") return (set.status = 403), { error: "users only" };
      if (!(await teamRights(access)).orgAdmin) return (set.status = 403), { error: "only org owners/admins classify assets" };
      const [a] = await db.select().from(assets).where(and(eq(assets.id, params.id), eq(assets.organization_id, access.orgId)));
      if (!a) return (set.status = 404), { error: "asset not found" };
      if (a.category !== null) return (set.status = 409), { error: `already a ${a.category}` };
      let type = body.type?.trim().toLowerCase().replace(/\s+/g, "_") || null;
      if (body.category === "place") {
        if (!type || !(PLACE_KINDS as readonly string[]).includes(type)) return (set.status = 400), { error: `a place needs its kind: ${PLACE_KINDS.join(", ")}` };
        const [p] = a.parent_asset_id ? await db.select({ category: assets.category, type: assets.asset_type }).from(assets).where(eq(assets.id, a.parent_asset_id)) : [null];
        const bad = placeParentProblem(type as PlaceKind, p ?? null);
        if (bad) return (set.status = 400), { error: bad };
      } else if (type && (PLACE_KINDS as readonly string[]).includes(type)) return (set.status = 400), { error: `"${type}" is a place kind` };
      if (body.category === "supply" && !a.parent_asset_id) return (set.status = 400), { error: "a supply point is in a place: move it there first" };
      try {
        await db.transaction(async (tx) => {
          await tx.execute(sql`select set_config('zc8.place_by', ${access.userId}, true), set_config('zc8.place_note', 'classified', true)`);
          await tx
            .update(assets)
            .set({ category: body.category, asset_type: type ?? a.asset_type, mobile: body.category === "vehicle" || (body.category === "equipment" && !!body.mobile), ...(body.name ? { asset_name: body.name.trim() } : {}), updated_at: new Date() })
            .where(eq(assets.id, a.id));
        });
      } catch (e) {
        const f = placeFailure(e);
        if (!f) throw e;
        return (set.status = f.status), { error: f.error };
      }
      return { ok: true };
    },
    {
      params: idParam,
      body: t.Object({ category: oneOf(["place", "supply", "meter", "vehicle", "equipment"]), type: t.Optional(t.String({ maxLength: 60 })), mobile: t.Optional(t.Boolean()), name: t.Optional(t.String({ minLength: 1, maxLength: 120 })) }),
      detail: { summary: "Classify an asset as a place, a supply point, a meter, a vehicle or equipment (D93/D129)", tags: ["registry"] },
    },
  )
  // A device's own fields. Where it is installed is PUT .../installation (D100), never this.
  .patch(
    "/api/registry/v0.1/devices/:id",
    async ({ params, body, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      if (body.device_type !== undefined && !DEVICE_TYPES.includes(body.device_type as (typeof DEVICE_TYPES)[number])) {
        set.status = 400;
        return { error: `device_type must be one of: ${DEVICE_TYPES.join(", ")}` };
      }
      const [current] = await db
        .select({ team_id: devices.team_id, visibility: devices.visibility, asset_id: devices.asset_id })
        .from(devices)
        .where(and(eq(devices.id, params.id), inOrg(devices.organization_id, access), await deviceVisible(access)));
      if (!current) {
        set.status = 404;
        return { error: "device not found" };
      }
      if (body.team_id !== undefined || body.visibility !== undefined) {
        const denied = teamChangeError(await teamRights(access), current, { team_id: body.team_id, visibility: body.visibility });
        if (denied) {
          set.status = 403;
          return { error: denied };
        }
      }
      // D100: where a device is installed changes in one place only -- PUT .../devices/:id/installation (who, why,
      // supply point, floor-plan pin). Sending the current asset_id back is harmless.
      if (body.asset_id !== undefined && (body.asset_id ?? null) !== current.asset_id) {
        set.status = 400;
        return { error: "install, move or remove a device with PUT /api/registry/v0.1/devices/:id/installation" };
      }
      delete (body as { asset_id?: unknown }).asset_id;
      try {
        const [row] = await db
          .update(devices)
          .set({ ...body, updated_at: new Date() })
          .where(and(eq(devices.id, params.id), inOrg(devices.organization_id, access)))
          .returning();
        if (!row) {
          set.status = 404;
          return { error: "device not found" };
        }
        return row;
      } catch (err) {
        if (pgErrorCode(err) === "23503") {
          set.status = 400;
          return { error: "asset_id does not reference an existing asset" };
        }
        throw err;
      }
    },
    {
      params: idParam,
      body: t.Object({
        team_id: t.Optional(t.Nullable(t.String())),
        visibility: t.Optional(oneOf(VISIBILITIES)),
        device_model: t.Optional(t.String()),
        device_type: t.Optional(t.String()),
        serial_number: t.Optional(t.Nullable(t.String())),
        dev_eui: t.Optional(t.Nullable(t.String())),
        mac_address: t.Optional(t.Nullable(t.String())),
        allow: t.Optional(t.Boolean()),
        asset_id: t.Optional(t.Nullable(t.String())),
      }),
    }
  )
  // Cascades to this device's sensors and device_buses (and so modbus_channels) —
  // schema.ts's ON DELETE CASCADE, confirmed deliberately acceptable: these are config
  // rows, not historical telemetry, and InfluxDB3 itself is untouched either way.
  .delete(
    "/api/registry/v0.1/devices/:id",
    async ({ params, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      if (access.kind !== "user") {
        // the service token: a plain registry delete (no network server, no item -- internal callers only)
        const [row] = await db.delete(devices).where(and(eq(devices.id, params.id), inOrg(devices.organization_id, access))).returning({ id: devices.id });
        if (!row) return (set.status = 404), { error: "device not found" };
        return row;
      }
      // D143: the device, its network-server copies and its Inventory item go together
      const r = await removeDevice(access.orgId, params.id);
      if (!r.ok) return (set.status = r.status), { error: r.error };
      return { id: params.id, removed: r.removed };
    },
    { params: idParam }
  )

  // ── sensors ─────────────────────────────────────────────────────────────────────────────
  .get("/api/registry/v0.1/sensors", async ({ request, set }) => {
    const access = await registryAccess(request, set, true);
    if ("error" in access) return access;
    const visible = await deviceVisible(access);
    // D119: through an organization link, personal sensor types only when the owner included them
    const personal = access.kind === "user" ? hiddenTypes(access.link) : null;
    const keep = <T extends { sensor_type: string }>(list: T[]) => (personal ? list.filter((s) => !personal.has(s.sensor_type)) : list);
    if (!visible) return db.select().from(sensors).where(inOrg(sensors.organization_id, access)).then(keep);
    // Sensors of devices restricted to other teams stay hidden with their devices (D43).
    return db
      .select({ s: sensors })
      .from(sensors)
      .innerJoin(devices, eq(devices.id, sensors.device_id))
      .where(and(inOrg(sensors.organization_id, access), visible))
      .then((rows) => keep(rows.map((r) => r.s)));
  })
  .get(
    "/api/registry/v0.1/sensors/:id",
    async ({ params, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      const [row] = await db.select().from(sensors).where(and(eq(sensors.id, params.id), inOrg(sensors.organization_id, access)));
      if (!row) {
        set.status = 404;
        return { error: "sensor not found" };
      }
      return row;
    },
    { params: idParam }
  )
  .post(
    "/api/registry/v0.1/sensors",
    async ({ body, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      const [device] = await db
        .select({ organization_id: devices.organization_id })
        .from(devices)
        .where(and(eq(devices.id, body.device_id), inOrg(devices.organization_id, access)));
      if (!device) {
        set.status = 400;
        return { error: "device_id does not reference an existing device" };
      }
      try {
        const [row] = await db
          .insert(sensors)
          .values({ ...body, organization_id: device.organization_id })
          .returning();
        set.status = 201;
        return row;
      } catch (err) {
        if (pgErrorCode(err) === "23503") {
          set.status = 400;
          return { error: "device_id, asset_id or sensor_type does not reference an existing row (sensor_type must be one of the decoder vocabulary: public.sensor_types)" };
        }
        throw err;
      }
    },
    {
      body: t.Object({
        sensor_type: t.String(),
        device_id: t.String(),
        device_index: t.Optional(t.Nullable(t.Number())),
        sensor_name: t.Optional(t.Nullable(t.String())),
        // Mirrors devices.allow (registry flag; services/parser doesn't read it). Defaults true at the DB level if omitted.
        allow: t.Optional(t.Boolean()),
        // Override only — leave unset to inherit the sensor's device's own asset. See
        // src/db/schema.ts's comment on sensors.asset_id for the bus-listening-device rationale.
        asset_id: t.Optional(t.Nullable(t.String())),
      }),
    }
  )
  .patch(
    "/api/registry/v0.1/sensors/:id",
    async ({ params, body, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      try {
        const [row] = await db
          .update(sensors)
          // Switched on/off by hand: no longer zc8's automatic state (D62).
          .set({ ...body, ...(body.allow !== undefined ? { inactive_reason: null } : {}), updated_at: new Date() })
          .where(and(eq(sensors.id, params.id), inOrg(sensors.organization_id, access)))
          .returning();
        if (!row) {
          set.status = 404;
          return { error: "sensor not found" };
        }
        return row;
      } catch (err) {
        if (pgErrorCode(err) === "23503") {
          set.status = 400;
          return { error: "device_id, asset_id or sensor_type does not reference an existing row (sensor_type must be one of the decoder vocabulary: public.sensor_types)" };
        }
        throw err;
      }
    },
    {
      params: idParam,
      body: t.Object({
        sensor_type: t.Optional(t.String()),
        device_id: t.Optional(t.String()),
        device_index: t.Optional(t.Nullable(t.Number())),
        sensor_name: t.Optional(t.Nullable(t.String())),
        allow: t.Optional(t.Boolean()),
        // Explicit null clears the override (back to inheriting the device's asset) — distinct
        // from omitting the field entirely, which leaves whatever was already set untouched.
        asset_id: t.Optional(t.Nullable(t.String())),
      }),
    }
  )
  // Cascades to this sensor's modbus_channel mapping, if any — same reasoning as the
  // device DELETE above.
  .delete(
    "/api/registry/v0.1/sensors/:id",
    async ({ params, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      const [row] = await db.delete(sensors).where(and(eq(sensors.id, params.id), inOrg(sensors.organization_id, access))).returning({ id: sensors.id });
      if (!row) {
        set.status = 404;
        return { error: "sensor not found" };
      }
      return row;
    },
    { params: idParam }
  )

  // ── modbus channels ─────────────────────────────────────────────────────────────────────
  // Flat, joined view — callers think in terms of "device X, channel Y, slave Z", not the
  // device_buses indirection underneath (see src/db/schema.ts for why that table exists).
  .get("/api/registry/v0.1/modbus-channels", async ({ request, set }) => {
    const access = await registryAccess(request, set);
    if ("error" in access) return access;
    return db
      .select({
        id: modbusChannels.id,
        device_id: deviceBuses.device_id,
        bus_type: deviceBuses.bus_type,
        sensor_id: modbusChannels.sensor_id,
        modbus_channel: modbusChannels.modbus_channel,
        modbus_slave_id: modbusChannels.modbus_slave_id,
      })
      .from(modbusChannels)
      .innerJoin(deviceBuses, eq(modbusChannels.device_bus_id, deviceBuses.id))
      .innerJoin(devices, eq(devices.id, deviceBuses.device_id))
      .where(inOrg(devices.organization_id, access));
  })
  .post(
    "/api/registry/v0.1/modbus-channels",
    async ({ body, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      const bus_type = body.bus_type ?? "modbus_rs485";
      // Channels/buses have no organization_id of their own -- they inherit the device's. Both
      // ends must be in the caller's org, and the sensor must actually belong to that device.
      const [sensor] = await db
        .select({ id: sensors.id, model: devices.device_model })
        .from(sensors)
        .innerJoin(devices, eq(devices.id, sensors.device_id))
        .where(and(eq(sensors.id, body.sensor_id), eq(sensors.device_id, body.device_id), inOrg(devices.organization_id, access)));
      if (!sensor) {
        set.status = 400;
        return { error: "sensor_id does not reference an existing sensor on device_id" };
      }
      if (!hasModbus(sensor.model)) {
        set.status = 400;
        return { error: `${sensor.model} has no Modbus port (only ${MODBUS_MODELS.join(", ")})` };
      }
      try {
        // Reuse this device's existing bus of the same type if one exists — a device can have
        // more than one bus (e.g. RS485 + RS232), but not two rows for the *same* bus.
        let [bus] = await db
          .select({ id: deviceBuses.id })
          .from(deviceBuses)
          .where(and(eq(deviceBuses.device_id, body.device_id), eq(deviceBuses.bus_type, bus_type)));
        if (!bus) {
          [bus] = await db.insert(deviceBuses).values({ device_id: body.device_id, bus_type }).returning({ id: deviceBuses.id });
        }
        const [row] = await db
          .insert(modbusChannels)
          .values({
            device_bus_id: bus.id,
            sensor_id: body.sensor_id,
            modbus_channel: body.modbus_channel,
            modbus_slave_id: body.modbus_slave_id,
          })
          .returning();
        set.status = 201;
        return row;
      } catch (err) {
        if (pgErrorCode(err) === "23505") {
          set.status = 409;
          return { error: "this sensor already has a channel mapping, or this channel/slave combination is already used on this bus" };
        }
        if (pgErrorCode(err) === "23503") {
          set.status = 400;
          return { error: "device_id or sensor_id does not reference an existing row" };
        }
        throw err;
      }
    },
    {
      body: t.Object({
        device_id: t.String(),
        bus_type: t.Optional(t.String()),
        sensor_id: t.String(),
        modbus_channel: t.Number(),
        modbus_slave_id: t.Number(),
      }),
    }
  )
  .patch(
    "/api/registry/v0.1/modbus-channels/:id",
    async ({ params, body, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      try {
        const [row] = await db
          .update(modbusChannels)
          .set({ ...body, updated_at: new Date() })
          .where(and(eq(modbusChannels.id, params.id), channelInOrg(access)))
          .returning();
        if (!row) {
          set.status = 404;
          return { error: "modbus channel not found" };
        }
        return row;
      } catch (err) {
        if (pgErrorCode(err) === "23505") {
          set.status = 409;
          return { error: "this channel/slave combination is already used on this bus" };
        }
        throw err;
      }
    },
    {
      params: idParam,
      body: t.Object({
        modbus_channel: t.Optional(t.Number()),
        modbus_slave_id: t.Optional(t.Number()),
      }),
    }
  )
  .delete(
    "/api/registry/v0.1/modbus-channels/:id",
    async ({ params, request, set }) => {
      const access = await registryAccess(request, set);
      if ("error" in access) return access;
      const [row] = await db
        .delete(modbusChannels)
        .where(and(eq(modbusChannels.id, params.id), channelInOrg(access)))
        .returning({ id: modbusChannels.id });
      if (!row) {
        set.status = 404;
        return { error: "modbus channel not found" };
      }
      return row;
    },
    { params: idParam }
  );
