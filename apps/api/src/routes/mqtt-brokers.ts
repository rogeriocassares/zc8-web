// D112: an organization's existing MQTT broker as an input (Administration > Integrations > MQTT brokers). services/input/lns
// subscribes to each enabled broker's topic and hands a registered KS-3000 Wi-Fi's messages to the same path as a meter on
// NATS's MQTT listener; relay_commands sends the meter's queued commands back out on that broker.
//
//   GET    /api/orgs/:org/mqtt-brokers          list (never the password)
//   POST   /api/orgs/:org/mqtt-brokers          { name, url, username?, password?, topic?, relayCommands?, enabled? }
//   PATCH  /api/orgs/:org/mqtt-brokers/:id      same fields; password "" clears it, absent keeps it
//   DELETE /api/orgs/:org/mqtt-brokers/:id
import { Elysia, t } from "elysia";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../db/client";
import { mqttBrokers } from "../db/lns/schema";
import { requireOrgAdmin } from "../access/org-admin";
import { encryptSecret } from "../lib/secrets";

const URL_PATTERN = "^(mqtts?|tcp|ssl|wss?)://[^\\s]+$";
// The device id comes from the topic: one "+" level (device/+/telemetry). No "#": every message must name its device.
export const validBrokerTopic = (topic: string) => {
  const levels = topic.split("/");
  return topic.length <= 200 && levels.filter((l) => l === "+").length === 1 && !topic.includes("#") && levels.every((l) => l.length > 0 && (l === "+" || !l.includes("+")));
};

const view = (b: typeof mqttBrokers.$inferSelect) => ({
  id: b.id,
  name: b.name,
  url: b.url,
  username: b.username,
  hasPassword: !!b.passwordEnc,
  topic: b.topic,
  relayCommands: b.relayCommands,
  enabled: b.enabled,
  connectedAt: b.connectedAt,
  connError: b.connError,
  lastMessageAt: b.lastMessageAt,
  createdAt: b.createdAt,
});

const fields = {
  name: t.String({ minLength: 1, maxLength: 120 }),
  url: t.String({ pattern: URL_PATTERN, maxLength: 300 }),
  username: t.Optional(t.Nullable(t.String({ maxLength: 200 }))),
  password: t.Optional(t.String({ maxLength: 500 })),
  topic: t.Optional(t.String({ minLength: 3, maxLength: 200 })),
  relayCommands: t.Optional(t.Boolean()),
  enabled: t.Optional(t.Boolean()),
};

export const mqttBrokerRoutes = new Elysia()
  .get("/api/orgs/:org/mqtt-brokers", async ({ request, set, params }) => {
    const ctx = await requireOrgAdmin(request, set, params.org);
    if ("error" in ctx) return ctx;
    const rows = await db.select().from(mqttBrokers).where(eq(mqttBrokers.organizationId, ctx.org.id)).orderBy(asc(mqttBrokers.name));
    return { brokers: rows.map(view) };
  })
  .post(
    "/api/orgs/:org/mqtt-brokers",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const topic = body.topic?.trim() || "device/+/telemetry";
      if (!validBrokerTopic(topic)) return (set.status = 400), { error: "the topic needs exactly one + level (the device id), and no #" };
      const [row] = await db
        .insert(mqttBrokers)
        .values({
          organizationId: ctx.org.id,
          name: body.name.trim(),
          url: body.url.trim(),
          username: body.username?.trim() || null,
          passwordEnc: body.password ? encryptSecret(body.password) : null,
          topic,
          relayCommands: body.relayCommands ?? false,
          enabled: body.enabled ?? true,
        })
        .returning();
      return view(row!);
    },
    { body: t.Object(fields), detail: { summary: "Add an MQTT broker as an input (D112)", tags: ["integrations"] } },
  )
  .patch(
    "/api/orgs/:org/mqtt-brokers/:id",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const topic = body.topic?.trim();
      if (topic !== undefined && !validBrokerTopic(topic)) return (set.status = 400), { error: "the topic needs exactly one + level (the device id), and no #" };
      const [row] = await db
        .update(mqttBrokers)
        .set({
          ...(body.name !== undefined ? { name: body.name.trim() } : {}),
          ...(body.url !== undefined ? { url: body.url.trim() } : {}),
          ...(body.username !== undefined ? { username: body.username?.trim() || null } : {}),
          ...(body.password !== undefined ? { passwordEnc: body.password ? encryptSecret(body.password) : null } : {}),
          ...(topic !== undefined ? { topic } : {}),
          ...(body.relayCommands !== undefined ? { relayCommands: body.relayCommands } : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(mqttBrokers.id, params.id), eq(mqttBrokers.organizationId, ctx.org.id)))
        .returning();
      if (!row) return (set.status = 404), { error: "broker not found" };
      return view(row);
    },
    { body: t.Partial(t.Object(fields)), detail: { summary: "Change an MQTT broker input (D112)", tags: ["integrations"] } },
  )
  .delete("/api/orgs/:org/mqtt-brokers/:id", async ({ request, set, params }) => {
    const ctx = await requireOrgAdmin(request, set, params.org);
    if ("error" in ctx) return ctx;
    const [row] = await db.delete(mqttBrokers).where(and(eq(mqttBrokers.id, params.id), eq(mqttBrokers.organizationId, ctx.org.id))).returning({ id: mqttBrokers.id });
    if (!row) return (set.status = 404), { error: "broker not found" };
    return { ok: true };
  });
