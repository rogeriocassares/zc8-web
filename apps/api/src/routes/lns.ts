// LoRaWAN network server API (DECISIONS.md D30).
// Management -- org owners/admins (src/access/org-admin.ts):
//   GET    /api/orgs/:org/lns                                connections (never the API key) + counts
//   POST   /api/orgs/:org/lns/servers                        ChirpStack { name, apiUrl, apiKey, tenantId? } (checked against ChirpStack)
//                                                            ThingPark  { provider: "thingpark", name, edition, apiUrl?, clientId, apiKey (client secret) } (D53; sign-in checked)
//   PATCH  /api/orgs/:org/lns/servers/:id                    { name?, apiUrl?, apiKey?, tenantId?, clientId? }
//   POST   /api/orgs/:org/lns/servers/:id/probe              ThingPark: what each API endpoint answers (verification, read-only)
//   GET    /api/orgs/:org/lns/servers/:id/thingpark/catalog?q=   device profiles (search), connections, base-station models, RF regions
//   POST   /api/orgs/:org/lns/servers/:id/thingpark/devices      create an OTAA device in ThingPark (+ register in zc8)
//   POST   /api/orgs/:org/lns/servers/:id/thingpark/gateways     create a base station in ThingPark (+ register in zc8)
// Configured from Administration > Integrations > Network servers (each card also shows its mirror);
// devices and gateways are created from Devices > New device, which calls the create endpoints here (D55).
//   DELETE /api/orgs/:org/lns/servers/:id
//   GET    /api/orgs/:org/lns/servers/:id/tenants            tenants this API key sees + the connected one
//   POST   /api/orgs/:org/lns/servers/:id/sync?force=1       pull applications, profiles, devices, gateways now
//                                                            (409 when it would empty most of the mirror; force confirms)
//   GET    /api/orgs/:org/lns/servers/:id/catalog            applications + device profiles (mirror)
//   GET    /api/orgs/:org/lns/servers/:id/devices            ChirpStack devices, with their zc8 registration
//   POST   /api/orgs/:org/lns/servers/:id/applications       create in ChirpStack
//   POST   /api/orgs/:org/lns/servers/:id/device-profiles    create in ChirpStack
//   POST   /api/orgs/:org/lns/servers/:id/devices            create in ChirpStack (+ OTAA key, + register in zc8)
//   POST   /api/orgs/:org/lns/devices/:id/register           create the zc8 registry device (+ catalog sensors) and link
//   POST   /api/orgs/:org/lns/devices/:id/link               { registryDeviceId | null }
//   POST   /api/orgs/:org/lns/applications/:id/register      register every not-yet-registered device of one
//                                                            mirrored application as one model (serial = its name)
//   GET    /api/orgs/:org/lns/servers/:id/gateways           ChirpStack gateways (mirror) + zc8 registration + devices heard (24 h)
//   POST   /api/orgs/:org/lns/servers/:id/gateways           create in ChirpStack (+ register in zc8)          (D37)
//   POST   /api/orgs/:org/lns/gateways/:id/register          create the zc8 registry gateway and link
//   POST   /api/orgs/:org/lns/gateways/:id/link              { registryDeviceId | null }
//   GET    /api/orgs/:org/lns/gateways/:id/metrics?range=    packets rx/tx (live from ChirpStack): 24h | 7d | 30d
//   GET    /api/orgs/:org/lns/servers/:id/events            MQTT event settings (never the password)
//   PUT    /api/orgs/:org/lns/servers/:id/events            { mqttUrl, mqttUsername?, mqttPassword?, mqttTopic?, forwardUplinks? }
// Device commands, jobs, settings and schedules: src/routes/device-commands.ts.
import { natsMqttUrl } from "../lns/mqtt-url";
import { Elysia, t } from "elysia";
import { registerDevice as registerOne, registerFailure, type RegisteredVia } from "../devices/register";
import { and, asc, count, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db/client";
import { deviceModels, devices, sensors } from "../db/schema";
import { lnsApplications, lnsDeviceProfiles, lnsDevices, lnsGateways, lnsServers } from "../db/lns/schema";
import { requireOrgAdmin } from "../access/org-admin";
import { decryptSecret, encryptSecret } from "../lib/secrets";
import { ChirpStack, ChirpStackError } from "../lns/chirpstack";
import { MirrorGuardError, clientFor, syncServer, thingParkFor } from "../lns/sync";
import { keyStatus, loadKeys, saveKeys, type DeviceKeys } from "../lns/keys";
import { THINGPARK_COMMUNITY, ThingPark, ThingParkError } from "../lns/thingpark";
import { certificateStatus, ensureCertificates } from "../lns/certs";
import { oneOf } from "../lib/one-of";

type Set = { status?: number | string };
const fail = (set: Set, status: number, error: string) => {
  set.status = status;
  return { error };
};
const csError = (set: Set, err: unknown) => {
  if (err instanceof ChirpStackError) return fail(set, err.code === 16 || err.code === 7 ? 403 : err.code === 12 ? 400 : 502, err.code === 12 ? err.message : `ChirpStack: ${err.message}`);
  if (err instanceof ThingParkError) return fail(set, err.status === 401 ? 400 : err.status, `ThingPark: ${err.message}`);
  throw err;
};
// Never the API key or MQTT password -- only whether one is set.
const view = (s: typeof lnsServers.$inferSelect) => {
  const { apiKeyEnc: _secret, mqttPasswordEnc, mqttTokenSha256, ...rest } = s;
  return { ...rest, hasMqttPassword: !!mqttPasswordEnc, hasNatsMqtt: !!mqttTokenSha256 };
};
const hex = (uuid: string) => uuid.replaceAll("-", "");
// NATS's MQTT listener as network servers reach it (D53): NATS_MQTT_URL (production, e.g.
// mqtts://nats.example.edu.br:8883), else the public host on 1883 (local stacks).

const natsTopics = (orgId: string, serverId: string) => {
  const base = `lns/${hex(orgId)}/${hex(serverId)}`;
  return { uplinkTopic: `${base}/up/{DevEUI}`, downlinkTopic: `${base}/down/+` };
};
const DEV_EUI = t.String({ pattern: "^[0-9a-fA-F]{16}$" });
const KEY128 = t.String({ pattern: "^[0-9a-fA-F]{32}$" });
const GATEWAY_ID = t.String({ pattern: "^[0-9a-fA-F]{16}$" });
const GATEWAY_REG = t.Object({
  model: t.String(),
  serial: t.Optional(t.String({ maxLength: 100 })),
  mac: t.Optional(t.String({ pattern: "^([0-9a-fA-F]{2}[:-]?){5}[0-9a-fA-F]{2}$" })),
  assetId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])),
  teamId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])),
});

async function server(orgId: string, id: string) {
  const [s] = await db.select().from(lnsServers).where(and(eq(lnsServers.id, id), eq(lnsServers.organizationId, orgId)));
  return s;
}

// The keys a create / move sends: the body's, else the ones zc8 keeps for the device.
const ABP_BODY = { devAddr: t.Optional(t.String({ pattern: "^[0-9a-fA-F]{8}$" })), nwkSKey: t.Optional(KEY128), appSKey: t.Optional(KEY128) };
function keysFromBody(b: { activation?: "otaa" | "abp"; appKey?: string; appEui?: string; joinEui?: string; devAddr?: string; nwkSKey?: string; appSKey?: string }): DeviceKeys | null {
  if ((b.activation ?? "otaa") === "abp") return b.devAddr && b.nwkSKey && b.appSKey ? { activation: "abp", devAddr: b.devAddr, nwkSKey: b.nwkSKey, appSKey: b.appSKey } : null;
  return b.appKey ? { activation: "otaa", appKey: b.appKey, joinEui: b.joinEui ?? b.appEui ?? null } : null;
}
// The device profile for a LoRaWAN version and activation on this network server: the default set for that combination
// (Integrations › Network servers), else ThingPark's single default.
// Default device profiles are keyed "{version}:{activation}" (class A) and "{version}:{activation}:c" (class C): a
// network server's profile decides the device's class (ChirpStack: supportsClassC; ThingPark: its class A / class C
// profiles), so one profile can't serve both.
function defaultProfile(s: typeof lnsServers.$inferSelect, version: string | undefined, activation: "otaa" | "abp", cls?: "A" | "C") {
  const hit = s.defaultProfiles?.[`${version ?? "1.0.3"}:${activation}${cls === "C" ? ":c" : ""}`];
  if (hit) return hit;
  if (cls !== "C" && s.provider === "thingpark" && s.tpDefaultProfileId) return { id: s.tpDefaultProfileId, name: s.tpDefaultProfileName ?? s.tpDefaultProfileId };
  return null;
}
const LORAWAN_VERSION = t.Optional(oneOf(["1.0.0", "1.0.3", "1.0.4"]));
const LORAWAN_CLASS = t.Optional(oneOf(["A", "C"]));

// A zc8 registry device for a LoRaWAN DevEUI, with the model's catalog sensors.
async function registerDevice(orgId: string, userId: string, b: { devEui: string; model: string; serial?: string; assetId?: string | null; teamId?: string | null }, via: RegisteredVia = "lorawan") {
  // D88: the one way in; a gateway model belongs to the Gateways list
  const [model] = await db.select({ kind: deviceModels.kind }).from(deviceModels).where(eq(deviceModels.code, b.model));
  if (model?.kind === "gateway") throw new Error(`${b.model} is a gateway model: register it from the Gateways list`);
  try {
    return await registerOne(db, { orgId, model: b.model, via, createdBy: userId, devEui: b.devEui, serial: b.serial, assetId: b.assetId, teamId: b.teamId });
  } catch (err) {
    throw new Error(registerFailure(err)?.error ?? (err as Error).message);
  }
}

// Every device of one mirrored application that isn't in the registry yet, as one model: the
// network-server name becomes the serial, so "SmartLight_12" stays recognizable in zc8. Devices that
// fail (plan limit, a DevEUI already registered elsewhere) are reported, the rest still registered.
export async function registerApplication(orgId: string, userId: string, applicationId: string, b: { model: string; assetId?: string | null; teamId?: string | null }) {
  const rows = await db
    .select({ id: lnsDevices.id, devEui: lnsDevices.devEui, name: lnsDevices.name })
    .from(lnsDevices)
    .where(and(eq(lnsDevices.applicationId, applicationId), eq(lnsDevices.organizationId, orgId), isNull(lnsDevices.registryDeviceId)))
    .orderBy(asc(lnsDevices.name));
  let registered = 0;
  const failed: { name: string; error: string }[] = [];
  for (const r of rows) {
    try {
      const reg = await registerDevice(orgId, userId, { devEui: r.devEui, model: b.model, serial: r.name, assetId: b.assetId, teamId: b.teamId }, "network-server-import");
      await db.update(lnsDevices).set({ registryDeviceId: reg.id }).where(eq(lnsDevices.id, r.id));
      registered++;
    } catch (err) {
      failed.push({ name: r.name, error: (err as Error).message });
      if (/limit/i.test((err as Error).message)) break; // the plan is full: the rest would fail the same way
    }
  }
  return { registered, failed, pending: rows.length - registered };
}

// A gateway in the registry (D37): kind "gateway", identified by its Gateway ID; the model must be a
// gateway model of the catalog. No sensors: its health comes from ChirpStack (metrics, state).
async function registerGateway(orgId: string, userId: string, b: { gatewayId: string; model: string; serial?: string; mac?: string; assetId?: string | null; teamId?: string | null }) {
  // D88: the one way in (the model must be a gateway model: registerOne checks the Gateway ID against it)
  const [model] = await db.select({ kind: deviceModels.kind }).from(deviceModels).where(eq(deviceModels.code, b.model));
  if (model && model.kind !== "gateway") throw new Error(`${b.model} isn't a gateway model`);
  try {
    return await registerOne(db, { orgId, model: b.model, via: "lorawan", createdBy: userId, gatewayId: b.gatewayId, mac: b.mac, serial: b.serial, assetId: b.assetId, teamId: b.teamId });
  } catch (err) {
    throw new Error(registerFailure(err)?.error ?? (err as Error).message);
  }
}

// lns.devices and public.devices would both be exposed as "devices" in one query.
const reg = alias(devices, "reg");

const orgP = t.Object({ org: t.String() });
const idP = t.Object({ org: t.String(), id: t.String({ format: "uuid" }) });

// default profiles merged with a change: a null entry removes that "version:activation"
type DefaultProfile = { id: string; name: string };
function mergeDefaults(cur: Record<string, DefaultProfile> | null | undefined, change: Record<string, DefaultProfile | null>) {
  const out: Record<string, DefaultProfile> = { ...(cur ?? {}) };
  for (const [k, v] of Object.entries(change)) {
    if (v) out[k] = v;
    else delete out[k];
  }
  return out;
}

export const lnsRoutes = new Elysia()
  .get(
    "/api/orgs/:org/lns",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const servers = await db.select().from(lnsServers).where(eq(lnsServers.organizationId, ctx.org.id)).orderBy(asc(lnsServers.createdAt));
      const counts = await db
        .select({ serverId: lnsDevices.serverId, n: count(), linked: count(lnsDevices.registryDeviceId) })
        .from(lnsDevices)
        .where(eq(lnsDevices.organizationId, ctx.org.id))
        .groupBy(lnsDevices.serverId);
      return servers.map((s) => ({ ...view(s), devices: counts.find((c) => c.serverId === s.id)?.n ?? 0, registered: counts.find((c) => c.serverId === s.id)?.linked ?? 0 }));
    },
    { params: orgP, detail: { summary: "LoRaWAN network servers", tags: ["lns"] } },
  )
  .post(
    "/api/orgs/:org/lns/servers",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      if (body.provider === "thingpark") {
        if (!body.clientId) return fail(set, 400, "the service account's client id is required");
        const edition = body.edition ?? "community";
        const apiUrl = (edition === "community" ? body.apiUrl || THINGPARK_COMMUNITY : body.apiUrl ?? "").replace(/\/$/, "");
        if (!/^https:\/\//.test(apiUrl)) return fail(set, 400, "the ThingPark Enterprise address (https://...) is required");
        try {
          await new ThingPark(apiUrl, body.clientId, body.apiKey).token();
        } catch (err) {
          return csError(set, err);
        }
        const [row] = await db
          .insert(lnsServers)
          .values({ organizationId: ctx.org.id, name: body.name, provider: "thingpark", edition, apiUrl, clientId: body.clientId, apiKeyEnc: encryptSecret(body.apiKey), mqttUrl: null })
          .returning();
        set.status = 201;
        return { server: view(row!), tenants: [] };
      }
      if (!body.apiUrl) return fail(set, 400, "the ChirpStack API address is required");
      let tenants: { id: string; name: string }[];
      try {
        tenants = await new ChirpStack(body.apiUrl, body.apiKey).listTenants();
      } catch (err) {
        return csError(set, err);
      }
      const tenantId = body.tenantId ?? (tenants.length === 1 ? tenants[0]!.id : null);
      if (body.tenantId && !tenants.some((x) => x.id === body.tenantId)) return fail(set, 400, "that tenant isn't visible with this API key");
      const [row] = await db.insert(lnsServers).values({ organizationId: ctx.org.id, name: body.name, apiUrl: body.apiUrl.replace(/\/$/, ""), apiKeyEnc: encryptSecret(body.apiKey), tenantId }).returning();
      set.status = 201;
      return { server: view(row!), tenants };
    },
    {
      params: orgP,
      body: t.Object({
        provider: t.Optional(oneOf(["chirpstackv4", "thingpark"] as const)),
        name: t.String({ minLength: 1, maxLength: 80 }),
        apiUrl: t.Optional(t.String({ pattern: "^https?://" })),
        // ChirpStack API key, or the ThingPark service account's client secret
        apiKey: t.String({ minLength: 8, maxLength: 2000 }),
        tenantId: t.Optional(t.String()),
        clientId: t.Optional(t.String({ minLength: 1, maxLength: 200 })),
        edition: t.Optional(oneOf(["community", "enterprise"] as const)),
      }),
      detail: { summary: "Connect a network server (ChirpStack or ThingPark)", tags: ["lns"] },
    },
  )
  .patch(
    "/api/orgs/:org/lns/servers/:id",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s) return fail(set, 404, "server not found");
      if (body.defaultProfiles && Object.keys(body.defaultProfiles).some((k) => !/^1\.0\.[34]:(otaa|abp)$/.test(k))) return fail(set, 400, "default profiles are per LoRaWAN 1.0.3 / 1.0.4 and OTAA / ABP (\"1.0.3:otaa\")");
      const { apiKey, tpDefaultProfileId: _p, tpDefaultProfileName: _pn, tpDefaultConnectionId: _c, tpDefaultConnectionName: _cn, defaultProfiles, ...rest } = body;
      if (s.provider === "thingpark") {
        // New credentials are checked by signing in with them before they are stored.
        if (apiKey || body.clientId || body.apiUrl) {
          try {
            await new ThingPark(body.apiUrl ?? s.apiUrl, body.clientId ?? s.clientId ?? "", apiKey ?? decryptSecret(s.apiKeyEnc)).token();
          } catch (err) {
            return csError(set, err);
          }
        }
        const [row] = await db
          .update(lnsServers)
          .set({
            ...(body.name ? { name: body.name } : {}),
            ...(body.apiUrl ? { apiUrl: body.apiUrl.replace(/\/$/, "") } : {}),
            ...(body.clientId ? { clientId: body.clientId } : {}),
            ...(apiKey ? { apiKeyEnc: encryptSecret(apiKey) } : {}),
            // the defaults for devices created from zc8 (null clears)
            ...(body.tpDefaultProfileId !== undefined ? { tpDefaultProfileId: body.tpDefaultProfileId, tpDefaultProfileName: body.tpDefaultProfileName ?? null } : {}),
            ...(body.tpDefaultConnectionId !== undefined ? { tpDefaultConnectionId: body.tpDefaultConnectionId, tpDefaultConnectionName: body.tpDefaultConnectionName ?? null } : {}),
            ...(body.defaultProfiles !== undefined ? { defaultProfiles: mergeDefaults(s.defaultProfiles, body.defaultProfiles) } : {}),
          })
          .where(eq(lnsServers.id, s.id))
          .returning();
        return view(row!);
      }
      const tenantChanged = !!body.tenantId && body.tenantId !== s.tenantId;
      if (tenantChanged) {
        try {
          const visible = await new ChirpStack(body.apiUrl ?? s.apiUrl, apiKey ?? decryptSecret(s.apiKeyEnc)).listTenants();
          if (!visible.some((x) => x.id === body.tenantId)) return fail(set, 400, "that tenant isn't visible with this API key");
        } catch (err) {
          return csError(set, err);
        }
      }
      const [row] = await db
        .update(lnsServers)
        .set({ ...rest, ...(apiKey ? { apiKeyEnc: encryptSecret(apiKey) } : {}), ...(defaultProfiles !== undefined ? { defaultProfiles: mergeDefaults(s.defaultProfiles, defaultProfiles) } : {}) })
        .where(eq(lnsServers.id, s.id))
        .returning();
      // Another tenant: re-mirror now, so the create forms only offer that tenant's applications
      // and device profiles. Only zc8's mirror rows change -- nothing is deleted in ChirpStack.
      if (tenantChanged) await syncServer(row!).catch(() => {});
      return view(row!);
    },
    {
      params: idP,
      body: t.Object({
        name: t.Optional(t.String({ minLength: 1, maxLength: 80 })),
        apiUrl: t.Optional(t.String({ pattern: "^https?://" })),
        apiKey: t.Optional(t.String({ minLength: 8, maxLength: 2000 })),
        tenantId: t.Optional(t.String()),
        clientId: t.Optional(t.String({ minLength: 1, maxLength: 200 })),
        tpDefaultProfileId: t.Optional(t.Union([t.String({ minLength: 1, maxLength: 200 }), t.Null()])),
        tpDefaultProfileName: t.Optional(t.Union([t.String({ maxLength: 200 }), t.Null()])),
        tpDefaultConnectionId: t.Optional(t.Union([t.String({ minLength: 1, maxLength: 200 }), t.Null()])),
        tpDefaultConnectionName: t.Optional(t.Union([t.String({ maxLength: 200 }), t.Null()])),
        // the default device profile per "version:activation" ("1.0.3:otaa"...): {id: external id, name}
        // null clears that one
        defaultProfiles: t.Optional(t.Record(t.String({ pattern: "^1\\.0\\.[034]:(otaa|abp)(:c)?$" }), t.Nullable(t.Object({ id: t.String({ minLength: 1, maxLength: 200 }), name: t.String({ maxLength: 200 }) })))),
      }),
      detail: { summary: "Update a network-server connection", tags: ["lns"] },
    },
  )
  .delete(
    "/api/orgs/:org/lns/servers/:id",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [row] = await db.delete(lnsServers).where(and(eq(lnsServers.id, params.id), eq(lnsServers.organizationId, ctx.org.id))).returning({ id: lnsServers.id });
      return row ? { ok: true } : fail(set, 404, "server not found");
    },
    { params: idP, detail: { summary: "Disconnect a ChirpStack server (ChirpStack itself is untouched)", tags: ["lns"] } },
  )
  .post(
    "/api/orgs/:org/lns/servers/:id/sync",
    async ({ request, set, params, query }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s) return fail(set, 404, "server not found");
      try {
        return await syncServer(s, { force: query.force === "1" });
      } catch (err) {
        if (err instanceof MirrorGuardError) return fail(set, 409, err.message);
        return err instanceof ChirpStackError || err instanceof ThingParkError ? csError(set, err) : fail(set, 400, (err as Error).message);
      }
    },
    { params: idP, query: t.Object({ force: t.Optional(t.String()) }), detail: { summary: "Sync from ChirpStack now", tags: ["lns"] } },
  )
  .get(
    "/api/orgs/:org/lns/servers/:id/tenants",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s) return fail(set, 404, "server not found");
      if (s.provider !== "chirpstackv4") return { current: null, tenants: [] };
      try {
        return { current: s.tenantId, tenants: await clientFor(s).listTenants() };
      } catch (err) {
        return csError(set, err);
      }
    },
    { params: idP, detail: { summary: "ChirpStack tenants this connection's API key sees", tags: ["lns"] } },
  )
  .get(
    "/api/orgs/:org/lns/servers/:id/mqtt",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s) return fail(set, 404, "server not found");
      return { url: natsMqttUrl(), username: `zc8-${hex(s.id).slice(-8)}`, ...natsTopics(ctx.org.id, s.id), issued: !!s.mqttTokenSha256, issuedAt: s.mqttTokenCreatedAt };
    },
    { params: idP, detail: { summary: "NATS MQTT settings for a network server (no secret)", tags: ["lns"] } },
  )
  .post(
    "/api/orgs/:org/lns/servers/:id/mqtt",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s) return fail(set, 404, "server not found");
      if (s.provider !== "thingpark") return fail(set, 400, "NATS MQTT credentials are for ThingPark connections");
      // zl1_{server}_{secret}: shown once; only the SHA-256 of the secret is kept. Replacing it
      // revokes the old one (services/nats-auth caches identities for 60 s; sessions last <= 1 h).
      const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
      await db
        .update(lnsServers)
        .set({ mqttTokenSha256: new Bun.CryptoHasher("sha256").update(secret).digest("hex"), mqttTokenCreatedAt: new Date() })
        .where(eq(lnsServers.id, s.id));
      set.status = 201;
      return { url: natsMqttUrl(), username: `zc8-${hex(s.id).slice(-8)}`, password: `zl1_${hex(s.id)}_${secret}`, ...natsTopics(ctx.org.id, s.id) };
    },
    { params: idP, detail: { summary: "Generate (or replace) a ThingPark connection's NATS MQTT password -- shown once", tags: ["lns"] } },
  )
  .delete(
    "/api/orgs/:org/lns/servers/:id/mqtt",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s) return fail(set, 404, "server not found");
      await db.update(lnsServers).set({ mqttTokenSha256: null, mqttTokenCreatedAt: null }).where(eq(lnsServers.id, s.id));
      return { ok: true };
    },
    { params: idP, detail: { summary: "Revoke a network server's NATS MQTT password", tags: ["lns"] } },
  )
  .get(
    "/api/orgs/:org/lns/servers/:id/certificates",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s) return fail(set, 404, "server not found");
      return { mode: s.mqttAuth, applications: await certificateStatus(s.id) };
    },
    { params: idP, detail: { summary: "Per-application MQTT certificate status (never the key)", tags: ["lns"] } },
  )
  .post(
    "/api/orgs/:org/lns/servers/:id/certificates",
    async ({ request, set, params, query }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s) return fail(set, 404, "server not found");
      if (s.mqttAuth !== "certificates") return fail(set, 400, "switch the connection to per-application certificates first");
      return ensureCertificates(s, { force: query.renew === "1" });
    },
    { params: idP, query: t.Object({ renew: t.Optional(t.String()) }), detail: { summary: "Issue missing certificates now (?renew=1: renew all)", tags: ["lns"] } },
  )
  .post(
    "/api/orgs/:org/lns/servers/:id/probe",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s) return fail(set, 404, "server not found");
      if (s.provider !== "thingpark") return fail(set, 400, "probe is for ThingPark connections");
      return thingParkFor(s).probe();
    },
    { params: idP, detail: { summary: "What each ThingPark API endpoint answers for this account (read-only)", tags: ["lns"] } },
  )
  .get(
    "/api/orgs/:org/lns/servers/:id/catalog",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [apps, profiles] = await Promise.all([
        db
          .select({ id: lnsApplications.id, externalId: lnsApplications.externalId, name: lnsApplications.name, description: lnsApplications.description })
          .from(lnsApplications)
          .where(eq(lnsApplications.serverId, params.id))
          .orderBy(asc(lnsApplications.name)),
        db.select().from(lnsDeviceProfiles).where(eq(lnsDeviceProfiles.serverId, params.id)).orderBy(asc(lnsDeviceProfiles.name)),
      ]);
      return { applications: apps, deviceProfiles: profiles };
    },
    { params: idP, detail: { summary: "Mirrored applications and device profiles", tags: ["lns"] } },
  )
  .get(
    "/api/orgs/:org/lns/servers/:id/devices",
    async ({ request, set, params, query }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const where = [eq(lnsDevices.serverId, params.id)];
      if (query.application) where.push(eq(lnsDevices.applicationId, query.application));
      if (query.registered === "true") where.push(isNotNull(lnsDevices.registryDeviceId));
      if (query.registered === "false") where.push(isNull(lnsDevices.registryDeviceId));
      return db
        .select({
          id: lnsDevices.id,
          devEui: lnsDevices.devEui,
          name: lnsDevices.name,
          description: lnsDevices.description,
          lastSeenAt: lnsDevices.lastSeenAt,
          application: lnsApplications.name,
          applicationId: lnsDevices.applicationId,
          deviceProfile: lnsDeviceProfiles.name,
          registryDeviceId: lnsDevices.registryDeviceId,
          model: reg.device_model,
        })
        .from(lnsDevices)
        .innerJoin(lnsApplications, eq(lnsApplications.id, lnsDevices.applicationId))
        .leftJoin(lnsDeviceProfiles, eq(lnsDeviceProfiles.id, lnsDevices.deviceProfileId))
        .leftJoin(reg, eq(reg.id, lnsDevices.registryDeviceId))
        .where(and(...where))
        .orderBy(asc(lnsApplications.name), asc(lnsDevices.name));
    },
    {
      params: idP,
      query: t.Object({ application: t.Optional(t.String({ format: "uuid" })), registered: t.Optional(t.String()) }),
      detail: { summary: "ChirpStack devices and their zc8 registration", tags: ["lns"] },
    },
  )
  .post(
    "/api/orgs/:org/lns/servers/:id/applications",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s?.tenantId) return fail(set, 404, "server not found or without tenant");
      try {
        const externalId = await clientFor(s).createApplication(s.tenantId, body.name, body.description ?? "");
        const [row] = await db.insert(lnsApplications).values({ organizationId: ctx.org.id, serverId: s.id, externalId, name: body.name, description: body.description ?? null }).returning();
        set.status = 201;
        return row;
      } catch (err) {
        return csError(set, err);
      }
    },
    { params: idP, body: t.Object({ name: t.String({ minLength: 1, maxLength: 100 }), description: t.Optional(t.String({ maxLength: 500 })) }), detail: { summary: "Create a ChirpStack application", tags: ["lns"] } },
  )
  .post(
    "/api/orgs/:org/lns/servers/:id/device-profiles",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s?.tenantId) return fail(set, 404, "server not found or without tenant");
      try {
        const externalId = await clientFor(s).createDeviceProfile(s.tenantId, body);
        const [row] = await db
          .insert(lnsDeviceProfiles)
          .values({ organizationId: ctx.org.id, serverId: s.id, externalId, name: body.name, region: body.region, macVersion: body.macVersion, regParamsRevision: body.regParamsRevision, supportsOtaa: body.supportsOtaa })
          .returning();
        set.status = 201;
        return row;
      } catch (err) {
        return csError(set, err);
      }
    },
    {
      params: idP,
      body: t.Object({
        name: t.String({ minLength: 1, maxLength: 100 }),
        region: t.String({ pattern: "^[A-Z0-9_]+$" }),
        macVersion: t.String({ pattern: "^LORAWAN_[0-9_]+$" }),
        regParamsRevision: t.String({ pattern: "^[A-Z0-9_]+$" }),
        supportsOtaa: t.Boolean(),
        supportsClassC: t.Optional(t.Boolean()),
        uplinkInterval: t.Integer({ minimum: 60, maximum: 86400 }),
      }),
      detail: { summary: "Create a ChirpStack device profile", tags: ["lns"] },
    },
  )
  .post(
    "/api/orgs/:org/lns/servers/:id/devices",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s) return fail(set, 404, "server not found");
      const activation = body.activation ?? "otaa";
      const keys = keysFromBody(body);
      if (activation === "abp" && !keys) return fail(set, 400, "ABP needs the DevAddr, NwkSKey and AppSKey");
      const [app] = await db.select().from(lnsApplications).where(and(eq(lnsApplications.id, body.applicationId), eq(lnsApplications.serverId, s.id)));
      // the form's profile, else the default for this LoRaWAN version + activation
      const dflt = body.deviceProfileId ? null : defaultProfile(s, body.lorawanVersion, activation, body.lorawanClass);
      const [prof] = body.deviceProfileId
        ? await db.select().from(lnsDeviceProfiles).where(and(eq(lnsDeviceProfiles.id, body.deviceProfileId), eq(lnsDeviceProfiles.serverId, s.id)))
        : dflt
          ? await db.select().from(lnsDeviceProfiles).where(and(eq(lnsDeviceProfiles.externalId, dflt.id), eq(lnsDeviceProfiles.serverId, s.id)))
          : [];
      if (!app || !prof) return fail(set, 400, prof ? "unknown application" : "pick a device profile, or set the default one for this LoRaWAN version and activation (Integrations › Network servers)");
      const devEui = body.devEui.toLowerCase();
      try {
        const cs = clientFor(s);
        await cs.createDevice({ devEui, name: body.name, description: body.description ?? "", applicationId: app.externalId, deviceProfileId: prof.externalId, appKey: keys?.activation === "otaa" ? keys.appKey.toLowerCase() : undefined, joinEui: keys?.activation === "otaa" ? keys.joinEui : (body.joinEui ?? null) });
        if (keys?.activation === "abp") await cs.activateDevice({ devEui, devAddr: keys.devAddr.toLowerCase(), nwkSKey: keys.nwkSKey.toLowerCase(), appSKey: keys.appSKey.toLowerCase() });
      } catch (err) {
        return csError(set, err);
      }
      let registryDeviceId: string | null = null;
      if (body.register) {
        try {
          registryDeviceId = (await registerDevice(ctx.org.id, ctx.userId, { devEui, ...body.register })).id;
        } catch (err) {
          // Created in ChirpStack already; report the registry problem without undoing it.
          set.status = 207;
          const [row] = await db
            .insert(lnsDevices)
            .values({ organizationId: ctx.org.id, serverId: s.id, applicationId: app.id, deviceProfileId: prof.id, devEui, name: body.name, description: body.description ?? null })
            .onConflictDoUpdate({ target: [lnsDevices.serverId, lnsDevices.devEui], set: { applicationId: app.id, deviceProfileId: prof.id, name: body.name, description: body.description ?? null } })
            .returning();
          return { device: row, warning: `created in ChirpStack, but not registered in zc8: ${(err as Error).message}` };
        }
      }
      const [row] = await db
        .insert(lnsDevices)
        .values({ organizationId: ctx.org.id, serverId: s.id, applicationId: app.id, deviceProfileId: prof.id, devEui, name: body.name, description: body.description ?? null, registryDeviceId })
        // D142: the mirror may already have it -- the sync (MQTT / periodic) can mirror the new device in the seconds after
        // ChirpStack creates it, or an earlier attempt left it: update that row, never a 500 for a device ChirpStack has
        .onConflictDoUpdate({
          target: [lnsDevices.serverId, lnsDevices.devEui],
          set: { applicationId: app.id, deviceProfileId: prof.id, name: body.name, description: body.description ?? null, ...(registryDeviceId ? { registryDeviceId } : {}) },
        })
        .returning();
      // zc8 keeps the keys, so a later move to another network server needs nothing typed again
      if (registryDeviceId && keys) await saveKeys(db, ctx.org.id, registryDeviceId, keys, ctx.userId);
      set.status = 201;
      return { device: row };
    },
    {
      params: idP,
      body: t.Object({
        devEui: DEV_EUI,
        name: t.String({ minLength: 1, maxLength: 100 }),
        description: t.Optional(t.String({ maxLength: 500 })),
        applicationId: t.String({ format: "uuid" }),
        deviceProfileId: t.Optional(t.String({ format: "uuid" })),
        lorawanVersion: LORAWAN_VERSION,
        lorawanClass: LORAWAN_CLASS,
        activation: t.Optional(oneOf(["otaa", "abp"])),
        appKey: t.Optional(KEY128),
        joinEui: t.Optional(DEV_EUI),
        ...ABP_BODY,
        register: t.Optional(t.Object({ model: t.String(), serial: t.Optional(t.String()), assetId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])), teamId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])) })),
      }),
      detail: { summary: "Create a device in ChirpStack, OTAA or ABP (and register it in zc8; its keys kept, encrypted)", tags: ["lns"] },
    },
  )
  // ── ThingPark provisioning (D53 step 5) ──
  .get(
    "/api/orgs/:org/lns/servers/:id/thingpark/catalog",
    async ({ request, set, params, query }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (s?.provider !== "thingpark") return fail(set, 404, "ThingPark connection not found");
      const tp = thingParkFor(s);
      try {
        const q = (query.q ?? "").trim().toLowerCase();
        const [profiles, connections, bsModels, rfRegions] = await Promise.all([
          tp.deviceProfiles(),
          tp.connections().catch(() => []),
          tp.baseStationModels().catch(() => []),
          tp.rfRegions().catch(() => []),
        ]);
        const words = q.split(/\s+/).filter(Boolean);
        const found = words.length ? profiles.filter((p) => words.every((w) => `${p.id} ${p.name}`.toLowerCase().includes(w))) : [];
        return { profiles: found.slice(0, 60), profilesTotal: profiles.length, connections, bsModels, rfRegions };
      } catch (err) {
        return csError(set, err);
      }
    },
    { params: idP, query: t.Object({ q: t.Optional(t.String({ maxLength: 100 })) }), detail: { summary: "ThingPark catalog for creating devices and base stations", tags: ["lns"] } },
  )
  // Generic device profiles for this account, ranked for its region: a generic profile only describes the radio
  // (LoRaWAN version, regional parameters, class) -- payloads are decoded in zc8 -- so one fits every device of that
  // region / version / class. The region and version come from the profiles its devices already use (e.g.
  // msight_ws101_au915-22dBm_1.0.3a_A -> au915, 1.0.3); the IDs only from the account's catalog, never typed.
  .get(
    "/api/orgs/:org/lns/servers/:id/thingpark/generic-profiles",
    async ({ request, set, params, query }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (s?.provider !== "thingpark") return fail(set, 404, "ThingPark connection not found");
      const used = await db.select({ id: lnsDeviceProfiles.externalId }).from(lnsDeviceProfiles).where(eq(lnsDeviceProfiles.serverId, s.id));
      const regions = [...new Set(used.flatMap((u) => u.id.toLowerCase().match(/(eu868|us915|au915|as923|la915|kr920|in865|ru864|cn470)/g) ?? []))];
      const versions = [...new Set(used.flatMap((u) => u.id.match(/1\.0\.[0-4]|1\.1/g) ?? []))];
      const region = (query.region ?? regions[0] ?? "").toLowerCase();
      const cls = (query.class ?? "A").toUpperCase();
      let all;
      try {
        all = await thingParkFor(s).deviceProfiles();
      } catch (err) {
        return csError(set, err);
      }
      const generic = all.filter((p) => /generic/i.test(`${p.id} ${p.name}`));
      const score = (p: { id: string; name: string }) => {
        const t = `${p.id} ${p.name}`.toLowerCase();
        return (region && t.includes(region) ? 4 : 0) + (versions.some((v) => t.includes(v)) ? 2 : 0) + (new RegExp(`generic${cls.toLowerCase()}|class ?${cls.toLowerCase()}\\b|_${cls.toLowerCase()}\\b`).test(t) ? 1 : 0);
      };
      // every generic profile, the account's region / versions / class first (the web filters by version, region, text)
      const ranked = generic.map((p) => ({ ...p, score: score(p) })).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
      return { region: region || null, versions, class: cls, profiles: ranked.slice(0, 400), genericTotal: generic.length };
    },
    {
      params: idP,
      query: t.Object({ region: t.Optional(t.String({ maxLength: 12 })), class: t.Optional(oneOf(["A", "B", "C"])) }),
      detail: { summary: "ThingPark generic device profiles for this account's region (pick one as the default)", tags: ["lns"] },
    },
  )
  .post(
    "/api/orgs/:org/lns/servers/:id/thingpark/devices",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (s?.provider !== "thingpark") return fail(set, 404, "ThingPark connection not found");
      const devEui = body.devEui.toLowerCase();
      // ABP through ThingPark's API: its device-create JSON for ABP keys isn't verified yet (only the portal form is
      // documented), so it isn't sent -- create ABP devices on ChirpStack, or OTAA here
      if (body.activation === "abp") return fail(set, 400, "ABP devices can't be created on ThingPark from zc8 yet (its API fields for ABP keys aren't verified): use OTAA, or ChirpStack");
      // the form's profile / connection, else the default for this LoRaWAN version (Integrations › Network servers)
      const dflt = defaultProfile(s, body.lorawanVersion, "otaa", body.lorawanClass);
      const profileId = body.profileId || dflt?.id;
      const profileName = body.profileId ? body.profileName : dflt?.name;
      const connectionIds = body.connectionIds?.length ? body.connectionIds : s.tpDefaultConnectionId ? [s.tpDefaultConnectionId] : undefined;
      if (!profileId) return fail(set, 400, "pick a device profile, or set this ThingPark connection's default one (Integrations › Network servers)");
      try {
        await thingParkFor(s).createDevice({ devEui, name: body.name, profileId, appKey: body.appKey, appEui: body.appEui, connectionIds });
      } catch (err) {
        return csError(set, err);
      }
      const [app] = await db
        .insert(lnsApplications)
        .values({ organizationId: ctx.org.id, serverId: s.id, externalId: "thingpark", name: s.name })
        .onConflictDoUpdate({ target: [lnsApplications.serverId, lnsApplications.externalId], set: { name: s.name } })
        .returning({ id: lnsApplications.id });
      const [prof] = await db
        .insert(lnsDeviceProfiles)
        .values({ organizationId: ctx.org.id, serverId: s.id, externalId: profileId, name: profileName ?? profileId })
        .onConflictDoUpdate({ target: [lnsDeviceProfiles.serverId, lnsDeviceProfiles.externalId], set: { syncedAt: new Date() } })
        .returning({ id: lnsDeviceProfiles.id });
      let registryDeviceId: string | null = null;
      let warning: string | undefined;
      if (body.register) {
        try {
          registryDeviceId = (await registerDevice(ctx.org.id, ctx.userId, { devEui, ...body.register })).id;
        } catch (err) {
          warning = `created in ThingPark, but not registered in zc8: ${(err as Error).message}`;
        }
      }
      const [row] = await db
        .insert(lnsDevices)
        .values({ organizationId: ctx.org.id, serverId: s.id, applicationId: app!.id, deviceProfileId: prof!.id, devEui, name: body.name, registryDeviceId })
        .onConflictDoUpdate({ target: [lnsDevices.serverId, lnsDevices.devEui], set: { name: body.name, registryDeviceId } })
        .returning();
      if (registryDeviceId) await saveKeys(db, ctx.org.id, registryDeviceId, { activation: "otaa", appKey: body.appKey, joinEui: body.appEui ?? null }, ctx.userId);
      set.status = warning ? 207 : 201;
      return { device: row, warning };
    },
    {
      params: idP,
      body: t.Object({
        devEui: DEV_EUI,
        name: t.String({ minLength: 1, maxLength: 100 }),
        profileId: t.Optional(t.String({ maxLength: 200 })),
        profileName: t.Optional(t.String({ maxLength: 200 })),
        lorawanVersion: LORAWAN_VERSION,
        lorawanClass: LORAWAN_CLASS,
        activation: t.Optional(oneOf(["otaa", "abp"])),
        appKey: KEY128,
        appEui: t.Optional(DEV_EUI),
        connectionIds: t.Optional(t.Array(t.String({ maxLength: 200 }), { maxItems: 10 })),
        register: t.Optional(t.Object({ model: t.String(), serial: t.Optional(t.String()), assetId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])), teamId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])) })),
      }),
      detail: { summary: "Create an OTAA device in ThingPark (and register it in zc8)", tags: ["lns"] },
    },
  )
  .post(
    "/api/orgs/:org/lns/servers/:id/thingpark/gateways",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (s?.provider !== "thingpark") return fail(set, 404, "ThingPark connection not found");
      const gatewayId = body.gatewayId.toLowerCase();
      // Basics Station gateways: ThingPark identifies them as "0016C0-<gateway EUI>" (what its own UI
      // created for the UG63); other models (Kerlink, ...) carry their own prefix -- then pass lrrUUID.
      const lrrUUID = body.lrrUUID ?? `0016C0-${gatewayId.toUpperCase()}`;
      const tp = thingParkFor(s);
      try {
        await tp.createBaseStation({ lrrUUID, name: body.name, modelId: body.modelId, rfRegionId: body.rfRegionId });
      } catch (err) {
        return csError(set, err);
      }
      let registryDeviceId: string | null = null;
      let warning: string | undefined;
      // Read it back: confirms ThingPark has it under that EUI, with the model and RF region asked
      // for (the create request's RF-region field isn't in ThingPark's tutorial, so check, don't assume).
      const created = (await tp.listBaseStations().catch(() => [])).find((b) => b.gatewayId === gatewayId);
      if (!created) warning = "ThingPark accepted the base station, but it isn't listed yet -- sync in a minute";
      else if (body.rfRegionId && created.rfRegion !== body.rfRegionId)
        warning = `created, but its RF region is ${created.rfRegion ?? "not set"}, not ${body.rfRegionId}: set it in ThingPark (Base stations > ${body.name})`;
      if (body.register) {
        try {
          registryDeviceId = (await registerGateway(ctx.org.id, ctx.userId, { gatewayId, ...body.register })).id;
        } catch (err) {
          warning = [warning, `not registered in zc8: ${(err as Error).message}`].filter(Boolean).join("; ");
        }
      }
      const description = [body.modelId, created?.rfRegion ?? body.rfRegionId, created?.lrrId ? `LRR ${created.lrrId}` : null].filter(Boolean).join(" · ");
      const [row] = await db
        .insert(lnsGateways)
        .values({ organizationId: ctx.org.id, serverId: s.id, gatewayId, name: body.name, description, registryDeviceId })
        .onConflictDoUpdate({ target: [lnsGateways.serverId, lnsGateways.gatewayId], set: { name: body.name, registryDeviceId } })
        .returning();
      set.status = warning ? 207 : 201;
      return { gateway: row, warning };
    },
    {
      params: idP,
      body: t.Object({
        gatewayId: GATEWAY_ID,
        name: t.String({ minLength: 1, maxLength: 100 }),
        modelId: t.String({ minLength: 1, maxLength: 100 }),
        rfRegionId: t.Optional(t.String({ maxLength: 100 })),
        lrrUUID: t.Optional(t.String({ pattern: "^[0-9A-Fa-f]{6}-[0-9A-Fa-f]{6,16}$" })),
        register: t.Optional(GATEWAY_REG),
      }),
      detail: { summary: "Create a base station in ThingPark (and register it in zc8)", tags: ["lns"] },
    },
  )
  .post(
    "/api/orgs/:org/lns/devices/:id/register",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [d] = await db.select().from(lnsDevices).where(and(eq(lnsDevices.id, params.id), eq(lnsDevices.organizationId, ctx.org.id)));
      if (!d) return fail(set, 404, "device not found");
      if (d.registryDeviceId) return fail(set, 409, "already registered");
      try {
        const reg = await registerDevice(ctx.org.id, ctx.userId, { devEui: d.devEui, ...body }, "network-server-import");
        await db.update(lnsDevices).set({ registryDeviceId: reg.id }).where(eq(lnsDevices.id, d.id));
        return { registryDeviceId: reg.id };
      } catch (err) {
        return fail(set, 400, (err as Error).message);
      }
    },
    {
      params: idP,
      body: t.Object({ model: t.String(), serial: t.Optional(t.String()), assetId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])), teamId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])) }),
      detail: { summary: "Register a ChirpStack device in the zc8 registry", tags: ["lns"] },
    },
  )
  .post(
    "/api/orgs/:org/lns/applications/:id/register",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [a] = await db.select({ id: lnsApplications.id }).from(lnsApplications).where(and(eq(lnsApplications.id, params.id), eq(lnsApplications.organizationId, ctx.org.id)));
      if (!a) return fail(set, 404, "application not found");
      return registerApplication(ctx.org.id, ctx.userId, a.id, body);
    },
    {
      params: idP,
      body: t.Object({ model: t.String(), assetId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])), teamId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])) }),
      detail: { summary: "Register every unregistered device of a mirrored application in the zc8 registry", tags: ["lns"] },
    },
  )
  // A registry device's network server: the mirrored device it is linked to (D129-era move: one link at a time).
  .get(
    "/api/orgs/:org/lns/registry-devices/:id",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [d] = await db.select({ id: devices.id, devEui: devices.dev_eui, type: devices.device_type }).from(devices).where(and(eq(devices.id, params.id), eq(devices.organization_id, ctx.org.id)));
      if (!d) return fail(set, 404, "device not found");
      const [link] = await db
        .select({ id: lnsDevices.id, serverId: lnsServers.id, serverName: lnsServers.name, provider: lnsServers.provider, lastSeenAt: lnsDevices.lastSeenAt })
        .from(lnsDevices)
        .innerJoin(lnsServers, eq(lnsServers.id, lnsDevices.serverId))
        .where(and(eq(lnsDevices.organizationId, ctx.org.id), eq(lnsDevices.registryDeviceId, d.id)));
      // the same DevEUI mirrored on other network servers (not linked: zc8 doesn't send through them)
      const elsewhere = d.devEui
        ? await db
            .select({ serverId: lnsServers.id, serverName: lnsServers.name, provider: lnsServers.provider })
            .from(lnsDevices)
            .innerJoin(lnsServers, eq(lnsServers.id, lnsDevices.serverId))
            .where(and(eq(lnsDevices.organizationId, ctx.org.id), eq(lnsDevices.devEui, d.devEui.toLowerCase())))
        : [];
      return { devEui: d.devEui, link: link ?? null, alsoOn: elsewhere.filter((e) => e.serverId !== link?.serverId), keys: await keyStatus(d.id) };
    },
    { params: idP, detail: { summary: "A registry device's network server link", tags: ["lns"] } },
  )
  // The device's keys, kept by zc8 (encrypted) for creating it on another network server: write-only -- the GET above
  // says what is set, never a value.
  .put(
    "/api/orgs/:org/lns/registry-devices/:id/keys",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [d] = await db.select({ id: devices.id }).from(devices).where(and(eq(devices.id, params.id), eq(devices.organization_id, ctx.org.id)));
      if (!d) return fail(set, 404, "device not found");
      const keys = keysFromBody(body);
      if (!keys) return fail(set, 400, body.activation === "abp" ? "ABP: DevAddr, NwkSKey and AppSKey" : "OTAA: the AppKey (and the JoinEUI if it has one)");
      await saveKeys(db, ctx.org.id, d.id, keys, ctx.userId);
      return { ok: true, keys: await keyStatus(d.id) };
    },
    { params: idP, body: t.Object({ activation: oneOf(["otaa", "abp"]), appKey: t.Optional(KEY128), joinEui: t.Optional(DEV_EUI), ...ABP_BODY }), detail: { summary: "Keep a LoRaWAN device's keys (encrypted, write-only)", tags: ["lns"] } },
  )
  // ChirpStack: the standard device profiles for a region -- LoRaWAN 1.0.0 ABP (Regional Parameters A), 1.0.3 (RP 1.0.3
  // rev A) and 1.0.4 (RP002-1.0.3) OTAA and ABP, each once for class A and once for class C (supportsClassC: ChirpStack
  // then treats a 1.0.x device as class C and sends its downlinks at once, so a class A sensor must not use it) -- made
  // when missing (matched by name; a slot already set to one of the tenant's profiles is left alone), mirrored, and set as
  // the defaults for those slots when empty. Nothing existing is changed.
  .post(
    "/api/orgs/:org/lns/servers/:id/standard-profiles",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s) return fail(set, 404, "server not found");
      if (s.provider === "thingpark") return fail(set, 400, "ThingPark device profiles come from its catalog: pick the generic ones as defaults");
      if (!s.tenantId) return fail(set, 400, "pick the ChirpStack tenant first");
      const region = body.region ?? "AU915";
      const combos = [
        { version: "1.0.0", mac: "LORAWAN_1_0_0", rp: "A", activations: ["abp"] as const },
        { version: "1.0.3", mac: "LORAWAN_1_0_3", rp: "A", activations: ["otaa", "abp"] as const },
        { version: "1.0.4", mac: "LORAWAN_1_0_4", rp: "RP002_1_0_3", activations: ["otaa", "abp"] as const },
      ].flatMap((v) =>
        v.activations.flatMap((a) =>
          (["A", "C"] as const).map((cls) => ({ ...v, activation: a, cls, name: `zc8 ${region} LoRaWAN ${v.version} ${a.toUpperCase()} class ${cls}` })),
        ),
      );
      const cs = clientFor(s);
      let existing;
      try {
        existing = await cs.listDeviceProfiles(s.tenantId);
      } catch (err) {
        return csError(set, err);
      }
      const defaults = { ...(s.defaultProfiles ?? {}) };
      const made: string[] = [];
      for (const c of combos) {
        const slot = `${c.version}:${c.activation}${c.cls === "C" ? ":c" : ""}`;
        // a slot already pointing at one of the tenant's profiles keeps it: no zc8 twin of a profile made by hand
        if (defaults[slot] && existing.some((p) => p.id === defaults[slot]!.id) && !existing.some((p) => p.name === c.name)) continue;
        let id = existing.find((p) => p.name === c.name)?.id;
        if (!id) {
          try {
            id = await cs.createDeviceProfile(s.tenantId, { name: c.name, region, macVersion: c.mac, regParamsRevision: c.rp, supportsOtaa: c.activation === "otaa", supportsClassC: c.cls === "C", uplinkInterval: 3600 });
          } catch (err) {
            return csError(set, err);
          }
          made.push(c.name);
        }
        await db
          .insert(lnsDeviceProfiles)
          .values({ organizationId: ctx.org.id, serverId: s.id, externalId: id, name: c.name })
          .onConflictDoUpdate({ target: [lnsDeviceProfiles.serverId, lnsDeviceProfiles.externalId], set: { name: c.name, syncedAt: new Date() } });
        defaults[slot] ??= { id, name: c.name };
      }
      await db.update(lnsServers).set({ defaultProfiles: defaults }).where(eq(lnsServers.id, s.id));
      return { ok: true, created: made, defaults };
    },
    { params: idP, body: t.Object({ region: t.Optional(oneOf(["AU915", "US915", "EU868", "AS923"])) }), detail: { summary: "Create the standard ChirpStack device profiles (1.0.0 ABP, 1.0.3/1.0.4 OTAA/ABP; class A and class C) and set them as defaults", tags: ["lns"] } },
  )
  // ChirpStack: change one of its device profiles (by zc8's mirror row id).
  .patch(
    "/api/orgs/:org/lns/servers/:id/device-profiles/:profileId",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s || s.provider === "thingpark") return fail(set, 404, "ChirpStack server not found");
      const [p] = await db.select().from(lnsDeviceProfiles).where(and(eq(lnsDeviceProfiles.id, params.profileId), eq(lnsDeviceProfiles.serverId, s.id)));
      if (!p) return fail(set, 404, "device profile not found");
      try {
        await clientFor(s).updateDeviceProfile(p.externalId, body);
      } catch (err) {
        return csError(set, err);
      }
      if (body.name) await db.update(lnsDeviceProfiles).set({ name: body.name, syncedAt: new Date() }).where(eq(lnsDeviceProfiles.id, p.id));
      return { ok: true };
    },
    {
      params: t.Object({ org: t.String(), id: t.String({ format: "uuid" }), profileId: t.String({ format: "uuid" }) }),
      body: t.Object({
        name: t.Optional(t.String({ minLength: 1, maxLength: 100 })),
        region: t.Optional(oneOf(["AU915", "US915", "EU868", "AS923"])),
        macVersion: t.Optional(oneOf(["LORAWAN_1_0_0", "LORAWAN_1_0_1", "LORAWAN_1_0_2", "LORAWAN_1_0_3", "LORAWAN_1_0_4", "LORAWAN_1_1_0"])),
        regParamsRevision: t.Optional(oneOf(["A", "B", "RP002_1_0_0", "RP002_1_0_1", "RP002_1_0_2", "RP002_1_0_3", "RP002_1_0_4"])),
        supportsOtaa: t.Optional(t.Boolean()),
        supportsClassC: t.Optional(t.Boolean()),
        uplinkInterval: t.Optional(t.Integer({ minimum: 60, maximum: 604800 })),
      }),
      detail: { summary: "Change a ChirpStack device profile", tags: ["lns"] },
    },
  )
  // ThingPark: create its MQTT connection to zc8 from here (ThingPark X IoT Flow) and make it the default for devices
  // created from zc8. Two targets:
  //  - via "nats" (default): zc8's own NATS MQTT -- a new NATS MQTT password is generated and sent straight to ThingPark
  //    (never shown), with zc8's uplink / downlink topics. Needs zc8's public MQTT address over TLS (nats.mqttUrl).
  //  - via "broker": the broker this connection's MQTT events already read (lns.servers.mqtt_url, the "own broker" form;
  //    services/input/lns subscribes to it): ThingPark publishes there on the same topics, with that broker's login
  //    (none saved = "public"/"public", for an open broker). For an install ThingPark can't reach yet.
  .post(
    "/api/orgs/:org/lns/servers/:id/thingpark/connection",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (s?.provider !== "thingpark") return fail(set, 404, "ThingPark connection not found");
      const viaBroker = body?.via === "broker";
      if (viaBroker && (!s.mqttUrl || !s.mqttTopic || !s.mqttDownlinkTopic)) return fail(set, 400, "save this connection's own MQTT broker (address and topics) first");
      const url = new URL(viaBroker ? s.mqttUrl! : natsMqttUrl());
      if (url.protocol !== "mqtts:" && url.protocol !== "ssl:" && url.protocol !== "tls:")
        return fail(set, 400, viaBroker ? `ThingPark connects over TLS: use an mqtts:// broker address -- now ${url.protocol}//${url.hostname}` : `ThingPark reaches zc8's MQTT over TLS: set a public mqtts:// address in Platform settings (nats.mqttUrl) -- now ${url.protocol}//${url.hostname}`);
      const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
      const topics = natsTopics(ctx.org.id, s.id);
      const name = viaBroker ? `zc8 · ${s.name} · ${url.hostname}` : `zc8 · ${s.name}`;
      const login = viaBroker
        ? { username: s.mqttUsername || "public", password: s.mqttPasswordEnc ? decryptSecret(s.mqttPasswordEnc) : "public" }
        : { username: `zc8-${hex(s.id).slice(-8)}`, password: `zl1_${hex(s.id)}_${secret}` };
      let created: { id: string | null };
      try {
        created = await thingParkFor(s).createMqttConnection({
          name,
          hostName: `${url.hostname}:${url.port || "8883"}`,
          ...login,
          uplinkTopicPattern: viaBroker ? s.mqttTopic!.replace(/\+$/, "{DevEUI}") : topics.uplinkTopic,
          downlinkTopicPattern: (viaBroker ? s.mqttDownlinkTopic! : topics.downlinkTopic).replace(/\+$/, "{DevEUI}"),
          description: viaBroker ? `zc8: uplinks published to ${url.hostname}, read by zc8` : "zc8: uplinks published to zc8's NATS MQTT, downlinks read from it",
        });
      } catch (err) {
        return csError(set, err);
      }
      // NATS: the password now in ThingPark is the one nats-auth accepts (only its hash is kept); the old one stops working
      await db
        .update(lnsServers)
        .set(viaBroker ? { tpConnectionCreatedAt: new Date() } : { mqttTokenSha256: new Bun.CryptoHasher("sha256").update(secret).digest("hex"), mqttTokenCreatedAt: new Date(), tpConnectionCreatedAt: new Date() })
        .where(eq(lnsServers.id, s.id));
      // devices name their connection by the Wireless API's AS id: find the one ThingPark made for it (by name)
      let asId: string | null = null;
      try {
        asId = (await thingParkFor(s).connections()).find((c) => c.name === name)?.id ?? null;
      } catch {
        asId = null;
      }
      if (asId || created.id) await db.update(lnsServers).set({ tpDefaultConnectionId: asId ?? created.id, tpDefaultConnectionName: name }).where(eq(lnsServers.id, s.id));
      set.status = 201;
      return { ok: true, connectionId: created.id, defaultConnectionId: asId ?? created.id, name, matchedAsId: !!asId, via: viaBroker ? "broker" : "nats" };
    },
    {
      params: idP,
      body: t.Optional(t.Object({ via: t.Optional(oneOf(["nats", "broker"] as const)) })),
      detail: { summary: "Create ThingPark's MQTT connection (IoT Flow) to zc8's NATS MQTT (a new password sent only to ThingPark) or to this connection's own broker", tags: ["lns"] },
    },
  )
  // Move a LoRaWAN device to another network server (ChirpStack <-> ThingPark, or between two of one kind) -- or, with
  // copyOnly, re-create it there as a standby copy while zc8 keeps sending through the current one: it is created
  // there with its keys (the ones given here, else the ones zc8 keeps -- D132) -- or found there already -- and zc8's link
  // moves to it: commands and the mirror follow. The OLD network server is never touched: zc8 doesn't delete devices on a
  // network server; remove it there once it has joined the new one (until then both may answer its joins).
  .post(
    "/api/orgs/:org/lns/registry-devices/:id/move",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [d] = await db.select({ id: devices.id, devEui: devices.dev_eui, model: devices.device_model }).from(devices).where(and(eq(devices.id, params.id), eq(devices.organization_id, ctx.org.id)));
      if (!d) return fail(set, 404, "device not found");
      if (!d.devEui) return fail(set, 400, "a LoRaWAN device with a DevEUI moves between network servers");
      const devEui = d.devEui.toLowerCase();
      const target = await server(ctx.org.id, body.serverId);
      if (!target) return fail(set, 404, "network server not found");
      const [current] = await db.select().from(lnsDevices).where(and(eq(lnsDevices.organizationId, ctx.org.id), eq(lnsDevices.registryDeviceId, d.id)));
      if (current?.serverId === target.id) return fail(set, 409, `already on ${target.name}`);
      const [there] = await db.select().from(lnsDevices).where(and(eq(lnsDevices.serverId, target.id), eq(lnsDevices.devEui, devEui)));
      // copy only: a standby device on the other network server; zc8 keeps sending through the current one
      if (body.copyOnly && there) return fail(set, 409, `${target.name} already has this device: Move switches to it`);
      const name = body.name?.trim() || current?.name || `${d.model.toUpperCase()} ${devEui}`;
      let row = there;
      // the keys: the ones given here (kept from now on), else the ones zc8 keeps for the device
      const given = keysFromBody(body);
      const keys = given ?? (await loadKeys(d.id));
      if (!row) {
        if (!keys) return fail(set, 400, "the device's keys are needed to create it on the new network server: give them here once (OTAA: AppKey; ABP: DevAddr, NwkSKey, AppSKey) and zc8 keeps them");
        try {
          if (target.provider === "thingpark") {
            if (keys.activation === "abp") return fail(set, 400, "ABP devices can't be created on ThingPark from zc8 yet (its API fields for ABP keys aren't verified)");
            const dflt = defaultProfile(target, body.lorawanVersion, "otaa", body.lorawanClass);
            const profileId = body.thingpark?.profileId || dflt?.id;
            const profileName = body.thingpark?.profileId ? body.thingpark.profileName : dflt?.name;
            if (!profileId) return fail(set, 400, "pick the ThingPark device profile, or set the default one (Integrations › Network servers)");
            const connectionIds = body.thingpark?.connectionIds?.length ? body.thingpark.connectionIds : target.tpDefaultConnectionId ? [target.tpDefaultConnectionId] : undefined;
            await thingParkFor(target).createDevice({ devEui, name, profileId, appKey: keys.appKey.toLowerCase(), appEui: keys.joinEui?.toLowerCase() || undefined, connectionIds });
            const [app] = await db
              .insert(lnsApplications)
              .values({ organizationId: ctx.org.id, serverId: target.id, externalId: "thingpark", name: target.name })
              .onConflictDoUpdate({ target: [lnsApplications.serverId, lnsApplications.externalId], set: { name: target.name } })
              .returning({ id: lnsApplications.id });
            const [prof] = await db
              .insert(lnsDeviceProfiles)
              .values({ organizationId: ctx.org.id, serverId: target.id, externalId: profileId, name: profileName ?? profileId })
              .onConflictDoUpdate({ target: [lnsDeviceProfiles.serverId, lnsDeviceProfiles.externalId], set: { syncedAt: new Date() } })
              .returning({ id: lnsDeviceProfiles.id });
            [row] = await db.insert(lnsDevices).values({ organizationId: ctx.org.id, serverId: target.id, applicationId: app!.id, deviceProfileId: prof!.id, devEui, name }).onConflictDoUpdate({ target: [lnsDevices.serverId, lnsDevices.devEui], set: { applicationId: app!.id, deviceProfileId: prof!.id, name } }).returning(); // D142: the sync may have mirrored it already
          } else {
            // the application: the one picked, else the server's only one; the profile: the one picked, else the default
            const apps = await db.select().from(lnsApplications).where(eq(lnsApplications.serverId, target.id));
            const app = body.chirpstack?.applicationId ? apps.find((x) => x.id === body.chirpstack!.applicationId) : apps.length === 1 ? apps[0] : undefined;
            const dflt = body.chirpstack?.deviceProfileId ? null : defaultProfile(target, body.lorawanVersion, keys.activation, body.lorawanClass);
            const [prof] = body.chirpstack?.deviceProfileId
              ? await db.select().from(lnsDeviceProfiles).where(and(eq(lnsDeviceProfiles.id, body.chirpstack.deviceProfileId), eq(lnsDeviceProfiles.serverId, target.id)))
              : dflt
                ? await db.select().from(lnsDeviceProfiles).where(and(eq(lnsDeviceProfiles.externalId, dflt.id), eq(lnsDeviceProfiles.serverId, target.id)))
                : [];
            if (!app || !prof) return fail(set, 400, "pick the ChirpStack application and device profile (or set the default profile for this LoRaWAN version and activation)");
            const cs = clientFor(target);
            await cs.createDevice({ devEui, name, description: "", applicationId: app.externalId, deviceProfileId: prof.externalId, appKey: keys.activation === "otaa" ? keys.appKey.toLowerCase() : undefined, joinEui: keys.activation === "otaa" ? keys.joinEui : null });
            if (keys.activation === "abp") await cs.activateDevice({ devEui, devAddr: keys.devAddr.toLowerCase(), nwkSKey: keys.nwkSKey.toLowerCase(), appSKey: keys.appSKey.toLowerCase() });
            [row] = await db.insert(lnsDevices).values({ organizationId: ctx.org.id, serverId: target.id, applicationId: app.id, deviceProfileId: prof.id, devEui, name }).onConflictDoUpdate({ target: [lnsDevices.serverId, lnsDevices.devEui], set: { applicationId: app.id, deviceProfileId: prof.id, name } }).returning(); // D142: the sync may have mirrored it already
          }
        } catch (err) {
          return csError(set, err);
        }
      }
      if (given) await saveKeys(db, ctx.org.id, d.id, given, ctx.userId);
      if (body.copyOnly) return { ok: true, created: true, copyOnly: true, to: { serverId: target.id, name: target.name, provider: target.provider } };
      // zc8's link moves: the new network server's device is this registry device, the old one is no longer linked
      await db.transaction(async (tx) => {
        if (current) await tx.update(lnsDevices).set({ registryDeviceId: null }).where(eq(lnsDevices.id, current.id));
        await tx.update(lnsDevices).set({ registryDeviceId: d.id, ...(current?.downlinkFPort != null ? { downlinkFPort: current.downlinkFPort } : {}) }).where(eq(lnsDevices.id, row!.id));
      });
      return { ok: true, created: !there, from: current ? { serverId: current.serverId } : null, to: { serverId: target.id, name: target.name, provider: target.provider } };
    },
    {
      params: idP,
      body: t.Object({
        serverId: t.String({ format: "uuid" }),
        name: t.Optional(t.String({ maxLength: 100 })),
        // create it there as a standby copy, without moving zc8's link (a later Move to it needs no keys)
        copyOnly: t.Optional(t.Boolean()),
        lorawanVersion: LORAWAN_VERSION,
        lorawanClass: LORAWAN_CLASS,
        activation: t.Optional(oneOf(["otaa", "abp"])),
        appKey: t.Optional(KEY128),
        appEui: t.Optional(DEV_EUI),
        ...ABP_BODY,
        chirpstack: t.Optional(t.Object({ applicationId: t.Optional(t.String({ format: "uuid" })), deviceProfileId: t.Optional(t.String({ format: "uuid" })) })),
        thingpark: t.Optional(t.Object({ profileId: t.Optional(t.String({ maxLength: 200 })), profileName: t.Optional(t.String({ maxLength: 200 })), connectionIds: t.Optional(t.Array(t.String({ maxLength: 200 }), { maxItems: 10 })) })),
      }),
      detail: { summary: "Move a LoRaWAN device to another network server, or copy it there as a standby (created there; the old one untouched)", tags: ["lns"] },
    },
  )
  .post(
    "/api/orgs/:org/lns/devices/:id/link",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      if (body.registryDeviceId) {
        const [r] = await db.select({ id: devices.id }).from(devices).where(and(eq(devices.id, body.registryDeviceId), eq(devices.organization_id, ctx.org.id)));
        if (!r) return fail(set, 400, "unknown registry device");
      }
      const [row] = await db
        .update(lnsDevices)
        .set({ registryDeviceId: body.registryDeviceId })
        .where(and(eq(lnsDevices.id, params.id), eq(lnsDevices.organizationId, ctx.org.id)))
        .returning({ id: lnsDevices.id });
      return row ? { ok: true } : fail(set, 404, "device not found");
    },
    { params: idP, body: t.Object({ registryDeviceId: t.Union([t.String({ format: "uuid" }), t.Null()]) }), detail: { summary: "Link a ChirpStack device to a registry device", tags: ["lns"] } },
  )
  .get(
    "/api/orgs/:org/lns/servers/:id/gateways",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s) return fail(set, 404, "server not found");
      const rows = await db
        .select({ g: lnsGateways, model: reg.device_model, assetId: reg.asset_id, teamId: reg.team_id })
        .from(lnsGateways)
        .leftJoin(reg, eq(reg.id, lnsGateways.registryDeviceId))
        .where(eq(lnsGateways.serverId, s.id))
        .orderBy(asc(lnsGateways.name));
      // Devices each gateway heard in the last 24 h (lns.uplinks.rx, kept by services/input/lns).
      const heard = (await db.execute(sql`
        select lower(r->>'gatewayId') as gateway_id, count(distinct u.lns_device_id)::int as devices,
               avg((r->>'rssi')::float) as rssi, avg((r->>'snr')::float) as snr
        from lns.uplinks u, jsonb_array_elements(u.rx) r
        where u.server_id = ${s.id} and u.received_at > now() - interval '24 hours'
        group by 1`)) as unknown as { gateway_id: string; devices: number; rssi: number | null; snr: number | null }[];
      const byGw = new Map(heard.map((h) => [h.gateway_id, h]));
      return rows.map(({ g, model, assetId, teamId }) => {
        const h = byGw.get(g.gatewayId);
        return { ...g, model, assetId, teamId, heard: { devices: h?.devices ?? 0, rssi: h?.rssi ?? null, snr: h?.snr ?? null } };
      });
    },
    { params: idP, detail: { summary: "ChirpStack gateways with their zc8 registration", tags: ["lns"] } },
  )
  .post(
    "/api/orgs/:org/lns/servers/:id/gateways",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s?.tenantId) return fail(set, 404, "server not found or without tenant");
      const gatewayId = body.gatewayId.toLowerCase();
      try {
        await clientFor(s).createGateway({ tenantId: s.tenantId, gatewayId, name: body.name, description: body.description ?? "", lat: body.lat, lng: body.lng, altitude: body.altitude, statsInterval: body.statsIntervalSec ?? 30 });
      } catch (err) {
        return csError(set, err);
      }
      let registryDeviceId: string | null = null;
      let warning: string | undefined;
      if (body.register) {
        try {
          registryDeviceId = (await registerGateway(ctx.org.id, ctx.userId, { gatewayId, ...body.register })).id;
        } catch (err) {
          warning = `created in ChirpStack, but not registered in zc8: ${(err as Error).message}`;
        }
      }
      const [row] = await db
        .insert(lnsGateways)
        .values({ organizationId: ctx.org.id, serverId: s.id, tenantId: s.tenantId, gatewayId, name: body.name, description: body.description ?? null, lat: body.lat ?? null, lng: body.lng ?? null, altitude: body.altitude ?? null, statsIntervalSec: body.statsIntervalSec ?? 30, registryDeviceId })
        .onConflictDoUpdate({ target: [lnsGateways.serverId, lnsGateways.gatewayId], set: { name: body.name, registryDeviceId } })
        .returning();
      set.status = warning ? 207 : 201;
      return { gateway: row, warning };
    },
    {
      params: idP,
      body: t.Object({
        gatewayId: GATEWAY_ID,
        name: t.String({ minLength: 1, maxLength: 100 }),
        description: t.Optional(t.String({ maxLength: 500 })),
        lat: t.Optional(t.Nullable(t.Number({ minimum: -90, maximum: 90 }))),
        lng: t.Optional(t.Nullable(t.Number({ minimum: -180, maximum: 180 }))),
        altitude: t.Optional(t.Nullable(t.Number())),
        statsIntervalSec: t.Optional(t.Integer({ minimum: 10, maximum: 3600 })),
        register: t.Optional(GATEWAY_REG),
      }),
      detail: { summary: "Create a gateway in ChirpStack (and register it in zc8)", tags: ["lns"] },
    },
  )
  .post(
    "/api/orgs/:org/lns/gateways/:id/register",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [g] = await db.select().from(lnsGateways).where(and(eq(lnsGateways.id, params.id), eq(lnsGateways.organizationId, ctx.org.id)));
      if (!g) return fail(set, 404, "gateway not found");
      if (g.registryDeviceId) return fail(set, 409, "already registered");
      try {
        const d = await registerGateway(ctx.org.id, ctx.userId, { gatewayId: g.gatewayId, ...body });
        await db.update(lnsGateways).set({ registryDeviceId: d.id }).where(eq(lnsGateways.id, g.id));
        return { registryDeviceId: d.id };
      } catch (err) {
        return fail(set, 400, (err as Error).message);
      }
    },
    { params: idP, body: GATEWAY_REG, detail: { summary: "Register a ChirpStack gateway in the zc8 registry", tags: ["lns"] } },
  )
  .post(
    "/api/orgs/:org/lns/gateways/:id/link",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [g] = await db.select().from(lnsGateways).where(and(eq(lnsGateways.id, params.id), eq(lnsGateways.organizationId, ctx.org.id)));
      if (!g) return fail(set, 404, "gateway not found");
      if (body.registryDeviceId) {
        const [d] = await db.select({ id: devices.id, kind: devices.kind }).from(devices).where(and(eq(devices.id, body.registryDeviceId), eq(devices.organization_id, ctx.org.id)));
        if (!d) return fail(set, 400, "unknown device");
        if (d.kind !== "gateway") return fail(set, 400, "that registry device isn't a gateway");
      }
      await db.update(lnsGateways).set({ registryDeviceId: body.registryDeviceId }).where(eq(lnsGateways.id, g.id));
      return { ok: true };
    },
    { params: idP, body: t.Object({ registryDeviceId: t.Nullable(t.String({ format: "uuid" })) }), detail: { summary: "Link a ChirpStack gateway to a registry gateway", tags: ["lns"] } },
  )
  .get(
    "/api/orgs/:org/lns/gateways/:id/metrics",
    async ({ request, set, params, query }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [g] = await db.select().from(lnsGateways).where(and(eq(lnsGateways.id, params.id), eq(lnsGateways.organizationId, ctx.org.id)));
      if (!g) return fail(set, 404, "gateway not found");
      const s = await server(ctx.org.id, g.serverId);
      if (!s) return fail(set, 404, "server not found");
      const range = query.range ?? "24h";
      const hours = range === "30d" ? 720 : range === "7d" ? 168 : 24;
      const end = new Date();
      try {
        return { range, ...(await clientFor(s).gatewayMetrics(g.gatewayId, new Date(end.getTime() - hours * 3600_000), end, hours > 48 ? "DAY" : "HOUR")) };
      } catch (err) {
        return csError(set, err);
      }
    },
    { params: idP, query: t.Object({ range: t.Optional(t.Union([t.Literal("24h"), t.Literal("7d"), t.Literal("30d")])) }), detail: { summary: "A gateway's packet metrics (ChirpStack)", tags: ["lns"] } },
  )
  .put(
    "/api/orgs/:org/lns/servers/:id/events",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const s = await server(ctx.org.id, params.id);
      if (!s) return fail(set, 404, "server not found");
      // ThingPark (D53): its MQTT connection publishes to the org's broker; zc8 subscribes. Default
      // topics: zc8/{org}/thingpark/{connection}/uplink/{DevEUI} and .../downlink/{DevEUI}.
      const tpBase = `zc8/${ctx.org.slug}/thingpark/${s.id.replaceAll("-", "").slice(-8)}`;
      const tpTopic = s.provider === "thingpark" && !body.mqttTopic && s.mqttTopic === "application/+/device/+/event/+" ? `${tpBase}/uplink/+` : undefined;
      const [row] = await db
        .update(lnsServers)
        .set({
          mqttUrl: body.mqttUrl || null,
          mqttUsername: body.mqttUsername || null,
          ...(body.mqttPassword !== undefined ? { mqttPasswordEnc: body.mqttPassword ? encryptSecret(body.mqttPassword) : null } : {}),
          ...(body.mqttTopic ? { mqttTopic: body.mqttTopic } : tpTopic ? { mqttTopic: tpTopic } : {}),
          ...(body.forwardUplinks !== undefined ? { forwardUplinks: body.forwardUplinks } : {}),
          ...(s.provider === "thingpark" ? { mqttDownlinkTopic: body.mqttDownlinkTopic || s.mqttDownlinkTopic || `${tpBase}/downlink/+` } : {}),
          ...(body.mqttAuth && s.provider === "chirpstackv4" ? { mqttAuth: body.mqttAuth } : {}),
        })
        .where(eq(lnsServers.id, s.id))
        .returning();
      // Certificate mode: issue every application's certificate now, so services/input/lns can
      // reconnect with them on its next refresh (and the admin sees failures straight away).
      if (row!.mqttAuth === "certificates" && s.mqttAuth !== "certificates") {
        const r = await ensureCertificates(row!).catch((e: Error) => ({ issued: 0, failed: 1, errors: [e.message] }));
        return { ...view(row!), certificates: r };
      }
      return view(row!);
    },
    {
      params: idP,
      body: t.Object({
        mqttUrl: t.Union([t.String({ pattern: "^(mqtts?|tcp|ssl|wss?)://" }), t.Literal("")]),
        mqttUsername: t.Optional(t.String({ maxLength: 200 })),
        // undefined = keep, "" = clear
        mqttPassword: t.Optional(t.String({ maxLength: 500 })),
        mqttTopic: t.Optional(t.String({ minLength: 3, maxLength: 200 })),
        forwardUplinks: t.Optional(t.Boolean()),
        mqttDownlinkTopic: t.Optional(t.String({ maxLength: 200 })),
        // ChirpStack: one shared login, or a TLS connection per application with zc8-managed certificates (D53)
        mqttAuth: t.Optional(oneOf(["password", "certificates"] as const)),
      }),
      detail: { summary: "MQTT events (ChirpStack integration, or the broker a ThingPark connection publishes to) for services/input/lns", tags: ["lns"] },
    },
  );
