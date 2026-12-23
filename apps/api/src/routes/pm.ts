// Tasks (DECISIONS.md D147): projects and tasks are zc8's, registered on the org's planning tools (OpenProject first;
// src/pm/engine.ts keeps them in step). Owners/admins connect tools and shape the project tree; members (not viewers)
// open, edit and close tasks; everyone in the org reads them.
//
//   owners/admins  GET/POST/PATCH/DELETE /api/orgs/:org/pm/connections[/:id]
//                  POST .../connections/:id/sync | /import | /webhook (a new webhook URL, shown once)
//                  POST/PATCH/DELETE /api/orgs/:org/pm/projects[/:id]
//   members        GET  /api/orgs/:org/pm/projects                       the tree, with counts per status
//                  GET  /api/orgs/:org/pm/tasks?project=&kind=&id=&open=&q=
//                  POST /api/orgs/:org/pm/tasks, PATCH/DELETE .../tasks/:id
//                  GET  /api/orgs/:org/pm/open-counts?kind=device       open tasks per linked thing
//                  GET  /api/orgs/:org/pm/metrics?project=              by status, done per week, closed by events
//   the tool       POST /api/pm/webhook/:connection/:token               "this task changed" (zc8 re-reads it)
import { Elysia, t } from "elysia";
import { and, desc, eq, gte, ilike, inArray, isNotNull, or, sql } from "drizzle-orm";
import { timingSafeEqual } from "node:crypto";
import { db, ownerDb } from "../db/client";
import { LINK_KINDS, TASK_STATUSES, pmConnections, pmProjectRefs, pmProjects, pmTaskEvents, pmTaskLinks, pmTaskRefs, pmTasks, type DoneWhen, type LinkKind, type TaskStatus } from "../db/pm/schema";
import { assets, devices, sensors } from "../db/schema";
import { items } from "../db/inventory/schema";
import { requireOrgAdmin, requireOrgMember } from "../access/org-admin";
import { encryptSecret } from "../lib/secrets";
import { oneOf } from "../lib/one-of";
import { setting } from "../settings/store";
import { applyRemote, importFrom, markAll, markProject, markTask, providerFor, pushSoon, reconcile, setStatus } from "../pm/engine";

type Set = { status?: number | string };
const fail = (set: Set, status: number, error: string) => {
  set.status = status;
  return { error } as const;
};
const orgP = t.Object({ org: t.String() });
const idP = t.Object({ org: t.String(), id: t.String({ format: "uuid" }) });
const cleanUrl = (u: string) => u.trim().replace(/\/+$/, "").replace(/\/api\/v3$/, "");
const sha256 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
const CODE = t.String({ pattern: "^[A-Z0-9]+(-[A-Z0-9]+)*$", maxLength: 40 });
const LINK = t.Object({ kind: oneOf(LINK_KINDS), id: t.String({ format: "uuid" }) });
const DONE_WHEN = t.Union([
  t.Object({ kind: t.Literal("device_reporting"), deviceId: t.String({ format: "uuid" }) }),
  t.Object({ kind: t.Literal("meter_read"), meterId: t.String({ format: "uuid" }) }),
  t.Null(),
]);

const publicConn = (c: typeof pmConnections.$inferSelect, counts?: { tasks: number; pending: number; failed: number }) => ({
  id: c.id,
  name: c.name,
  provider: c.provider,
  baseUrl: c.baseUrl,
  webUrl: c.webUrl,
  enabled: c.enabled,
  statusMap: c.statusMap,
  webhook: !!c.webhookTokenSha256,
  webhookSeenAt: c.webhookSeenAt,
  lastSyncAt: c.lastSyncAt,
  lastError: c.lastError,
  tasks: counts?.tasks ?? 0,
  pending: counts?.pending ?? 0,
  failed: counts?.failed ?? 0,
});

// Which of these links point at this org's things (RLS scopes the reads to the org).
async function validLinks(links: { kind: LinkKind; id: string }[]) {
  const by = (k: LinkKind) => links.filter((l) => l.kind === k).map((l) => l.id);
  const [d, a, s, i] = await Promise.all([
    by("device").length ? db.select({ id: devices.id }).from(devices).where(inArray(devices.id, by("device"))) : [],
    by("asset").length ? db.select({ id: assets.id }).from(assets).where(inArray(assets.id, by("asset"))) : [],
    by("sensor").length ? db.select({ id: sensors.id }).from(sensors).where(inArray(sensors.id, by("sensor"))) : [],
    by("item").length ? db.select({ id: items.id }).from(items).where(inArray(items.id, by("item"))) : [],
  ]);
  const ok = new Set([...d, ...a, ...s, ...i].map((r) => r.id));
  return links.filter((l) => ok.has(l.id));
}

// A project and every project below it.
async function subtree(orgId: string, projectId: string) {
  const all = await db.select({ id: pmProjects.id, parentId: pmProjects.parentId }).from(pmProjects).where(eq(pmProjects.organizationId, orgId));
  const out = new Set([projectId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all)
      if (p.parentId && out.has(p.parentId) && !out.has(p.id)) {
        out.add(p.id);
        grew = true;
      }
  }
  return [...out];
}

const canWrite = (a: { role: string; isPlatformAdmin: boolean }) => a.isPlatformAdmin || a.role !== "viewer";

async function tasksView(rows: (typeof pmTasks.$inferSelect)[]) {
  const ids = rows.map((r) => r.id);
  if (!ids.length) return [];
  const [links, refs, conns, projects] = await Promise.all([
    db.select().from(pmTaskLinks).where(inArray(pmTaskLinks.taskId, ids)),
    db.select().from(pmTaskRefs).where(inArray(pmTaskRefs.taskId, ids)),
    db.select().from(pmConnections),
    db.select({ id: pmProjects.id, name: pmProjects.name, code: pmProjects.code }).from(pmProjects),
  ]);
  const conn = new Map(conns.map((c) => [c.id, c]));
  const proj = new Map(projects.map((p) => [p.id, p]));
  return rows.map(({ organizationId: _o, ...r }) => ({
    ...r,
    project: proj.get(r.projectId) ?? null,
    links: links.filter((l) => l.taskId === r.id).map((l) => ({ kind: l.kind, id: l.entityId })),
    refs: refs
      .filter((x) => x.taskId === r.id)
      .map((x) => {
        const c = conn.get(x.connectionId);
        return { connectionId: x.connectionId, connection: c?.name ?? "?", externalId: x.externalId, url: c && x.externalId ? providerFor(c).url(x.externalId) : null, pending: x.pending, lastError: x.lastError };
      }),
  }));
}

export const pmRoutes = new Elysia()
  // ── connections (owners/admins) ─────────────────────────────────────────────────────────
  .get(
    "/api/orgs/:org/pm/connections",
    async ({ request, set, params }) => {
      const a = await requireOrgMember(request, set, params.org);
      if ("error" in a) return a;
      const rows = await db.select().from(pmConnections).where(eq(pmConnections.organizationId, a.org.id)).orderBy(pmConnections.createdAt);
      const counts = await db
        .select({
          c: pmTaskRefs.connectionId,
          tasks: sql<number>`count(*) filter (where ${pmTaskRefs.externalId} is not null)::int`,
          pending: sql<number>`count(*) filter (where ${pmTaskRefs.pending})::int`,
          failed: sql<number>`count(*) filter (where ${pmTaskRefs.lastError} is not null)::int`,
        })
        .from(pmTaskRefs)
        .where(eq(pmTaskRefs.organizationId, a.org.id))
        .groupBy(pmTaskRefs.connectionId);
      const by = new Map(counts.map((r) => [r.c, r]));
      const canAdmin = a.isPlatformAdmin || a.role === "owner" || a.role === "admin";
      return { canAdmin, canWrite: canWrite(a), connections: rows.map((c) => publicConn(c, by.get(c.id))) };
    },
    { params: orgP, detail: { summary: "Planning tools connected (OpenProject)", tags: ["pm"] } },
  )
  .post(
    "/api/orgs/:org/pm/connections",
    async ({ request, set, params, body }) => {
      const a = await requireOrgAdmin(request, set, params.org);
      if ("error" in a) return a;
      const baseUrl = cleanUrl(body.baseUrl);
      const draft = { baseUrl, apiTokenEnc: encryptSecret(body.apiToken), statusMap: {}, typeId: null } as unknown as typeof pmConnections.$inferSelect;
      let statusMap;
      try {
        const p = providerFor(draft);
        await p.whoAmI();
        statusMap = await p.defaultStatusMap();
      } catch (err) {
        return fail(set, 400, (err as Error).message);
      }
      const [c] = await db.insert(pmConnections).values({ organizationId: a.org.id, name: body.name, baseUrl, apiTokenEnc: draft.apiTokenEnc, statusMap, cursor: new Date().toISOString() }).returning();
      // everything zc8 has goes there (import first when the tool already holds the work)
      await markAll(c!);
      if (!body.importFirst) pushSoon(a.org.id);
      return publicConn(c!);
    },
    {
      params: orgP,
      body: t.Object({
        name: t.String({ minLength: 1, maxLength: 120 }),
        baseUrl: t.String({ pattern: "^https?://", maxLength: 300 }),
        apiToken: t.String({ minLength: 8, maxLength: 400 }),
        importFirst: t.Optional(t.Boolean()),
      }),
      detail: { summary: "Connect a planning tool (token checked, statuses mapped)", tags: ["pm"] },
    },
  )
  .patch(
    "/api/orgs/:org/pm/connections/:id",
    async ({ request, set, params, body }) => {
      const a = await requireOrgAdmin(request, set, params.org);
      if ("error" in a) return a;
      const [c] = await db.select().from(pmConnections).where(and(eq(pmConnections.id, params.id), eq(pmConnections.organizationId, a.org.id)));
      if (!c) return fail(set, 404, "connection not found");
      const baseUrl = body.baseUrl ? cleanUrl(body.baseUrl) : c.baseUrl;
      if (body.apiToken || body.baseUrl) {
        try {
          await providerFor({ ...c, baseUrl, ...(body.apiToken ? { apiTokenEnc: encryptSecret(body.apiToken) } : {}) }).whoAmI();
        } catch (err) {
          return fail(set, 400, (err as Error).message);
        }
      }
      const [u] = await db
        .update(pmConnections)
        .set({
          ...(body.name ? { name: body.name } : {}),
          baseUrl,
          ...(body.apiToken ? { apiTokenEnc: encryptSecret(body.apiToken) } : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          ...(body.statusMap ? { statusMap: { ...c.statusMap, ...body.statusMap } } : {}),
          ...(body.typeId !== undefined ? { typeId: body.typeId } : {}),
          ...(body.webUrl !== undefined ? { webUrl: body.webUrl ? cleanUrl(body.webUrl) : null } : {}),
        })
        .where(eq(pmConnections.id, c.id))
        .returning();
      if (body.enabled) await markAll(u!);
      return publicConn(u!);
    },
    {
      params: idP,
      body: t.Object({
        name: t.Optional(t.String({ minLength: 1, maxLength: 120 })),
        baseUrl: t.Optional(t.String({ pattern: "^https?://", maxLength: 300 })),
        apiToken: t.Optional(t.String({ minLength: 8, maxLength: 400 })),
        enabled: t.Optional(t.Boolean()),
        statusMap: t.Optional(t.Partial(t.Object({ todo: t.Object({ id: t.String(), name: t.String() }), doing: t.Object({ id: t.String(), name: t.String() }), done: t.Object({ id: t.String(), name: t.String() }) }))),
        typeId: t.Optional(t.Nullable(t.String({ pattern: "^[0-9]+$" }))),
        webUrl: t.Optional(t.Nullable(t.String({ pattern: "^(https?://.*)?$", maxLength: 300 }))),
      }),
      detail: { summary: "Change a planning-tool connection", tags: ["pm"] },
    },
  )
  .delete(
    "/api/orgs/:org/pm/connections/:id",
    async ({ request, set, params }) => {
      const a = await requireOrgAdmin(request, set, params.org);
      if ("error" in a) return a;
      // zc8's tasks stay; only the registrations there are forgotten (nothing is deleted in the tool)
      const gone = await db.delete(pmConnections).where(and(eq(pmConnections.id, params.id), eq(pmConnections.organizationId, a.org.id))).returning({ id: pmConnections.id });
      if (!gone.length) return fail(set, 404, "connection not found");
      return { ok: true };
    },
    { params: idP, detail: { summary: "Disconnect (tasks stay in zc8; the tool is untouched)", tags: ["pm"] } },
  )
  .post(
    "/api/orgs/:org/pm/connections/:id/sync",
    async ({ request, set, params }) => {
      const a = await requireOrgAdmin(request, set, params.org);
      if ("error" in a) return a;
      const [c] = await ownerDb.select().from(pmConnections).where(and(eq(pmConnections.id, params.id), eq(pmConnections.organizationId, a.org.id)));
      if (!c) return fail(set, 404, "connection not found");
      try {
        return await reconcile(c);
      } catch (err) {
        return fail(set, 502, (err as Error).message);
      }
    },
    { params: idP, detail: { summary: "Sync now (the tool's changes in, zc8's out)", tags: ["pm"] } },
  )
  .post(
    "/api/orgs/:org/pm/connections/:id/import",
    async ({ request, set, params }) => {
      const a = await requireOrgAdmin(request, set, params.org);
      if ("error" in a) return a;
      const [c] = await ownerDb.select().from(pmConnections).where(and(eq(pmConnections.id, params.id), eq(pmConnections.organizationId, a.org.id)));
      if (!c) return fail(set, 404, "connection not found");
      try {
        const r = await importFrom(c);
        pushSoon(a.org.id);
        return r;
      } catch (err) {
        return fail(set, 502, (err as Error).message);
      }
    },
    { params: idP, detail: { summary: "Import the tool's projects and tasks into zc8 (registered on both sides; skips what is known)", tags: ["pm"] } },
  )
  .post(
    "/api/orgs/:org/pm/connections/:id/webhook",
    async ({ request, set, params }) => {
      const a = await requireOrgAdmin(request, set, params.org);
      if ("error" in a) return a;
      const token = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("hex");
      const done = await db.update(pmConnections).set({ webhookTokenSha256: sha256(token) }).where(and(eq(pmConnections.id, params.id), eq(pmConnections.organizationId, a.org.id))).returning({ id: pmConnections.id });
      if (!done.length) return fail(set, 404, "connection not found");
      const base = (setting("public.url") || "http://localhost").replace(/\/+$/, "");
      return { url: `${base}/api/pm/webhook/${params.id}/${token}`, path: `/api/pm/webhook/${params.id}/${token}` };
    },
    { params: idP, detail: { summary: "A new webhook URL for the tool (shown once; the old one stops working)", tags: ["pm"] } },
  )
  // ── the tool's webhook (no session: the URL's token) ─────────────────────────────────────
  .post(
    "/api/pm/webhook/:id/:token",
    async ({ set, params, body }) => {
      const [c] = await ownerDb.select().from(pmConnections).where(eq(pmConnections.id, params.id));
      const want = c?.webhookTokenSha256 ? Buffer.from(c.webhookTokenSha256, "hex") : null;
      const got = Buffer.from(sha256(params.token), "hex");
      if (!c || !want || want.length !== got.length || !timingSafeEqual(want, got)) return fail(set, 404, "not found");
      await ownerDb.update(pmConnections).set({ webhookSeenAt: new Date() }).where(eq(pmConnections.id, c.id));
      if (!c.enabled) return { ok: true, ignored: "disabled" };
      // only the id is taken from the body: the task is re-read from the tool
      const wp = (body as { work_package?: { id?: unknown } } | null)?.work_package;
      const id = wp && (typeof wp.id === "number" || typeof wp.id === "string") ? String(wp.id) : null;
      if (!id || !/^[0-9]+$/.test(id)) return { ok: true, ignored: "no work package" };
      try {
        const r = await providerFor(c).task(id);
        if (r) await applyRemote(c, r, "tool");
        pushSoon(c.organizationId);
        return { ok: true };
      } catch (err) {
        return fail(set, 502, (err as Error).message);
      }
    },
    { params: t.Object({ id: t.String({ format: "uuid" }), token: t.String({ pattern: "^[0-9a-f]{48}$" }) }), body: t.Unknown(), detail: { summary: "A planning tool's change notification", tags: ["pm"] } },
  )

  // ── projects ───────────────────────────────────────────────────────────────────────────
  .get(
    "/api/orgs/:org/pm/projects",
    async ({ request, set, params }) => {
      const a = await requireOrgMember(request, set, params.org);
      if ("error" in a) return a;
      const [rows, counts, refs] = await Promise.all([
        db.select().from(pmProjects).where(eq(pmProjects.organizationId, a.org.id)).orderBy(pmProjects.sort, pmProjects.name),
        db.select({ p: pmTasks.projectId, s: pmTasks.status, n: sql<number>`count(*)::int` }).from(pmTasks).where(eq(pmTasks.organizationId, a.org.id)).groupBy(pmTasks.projectId, pmTasks.status),
        db.select().from(pmProjectRefs).where(eq(pmProjectRefs.organizationId, a.org.id)),
      ]);
      return {
        projects: rows.map(({ organizationId: _o, ...p }) => ({
          ...p,
          counts: Object.fromEntries(TASK_STATUSES.map((s) => [s, counts.find((c) => c.p === p.id && c.s === s)?.n ?? 0])) as Record<TaskStatus, number>,
          refs: refs.filter((r) => r.projectId === p.id).map((r) => ({ connectionId: r.connectionId, externalId: r.externalId, key: r.externalKey, pending: r.pending, lastError: r.lastError })),
        })),
      };
    },
    { params: orgP, detail: { summary: "Projects (a tree), with task counts per status", tags: ["pm"] } },
  )
  .post(
    "/api/orgs/:org/pm/projects",
    async ({ request, set, params, body }) => {
      const a = await requireOrgAdmin(request, set, params.org);
      if ("error" in a) return a;
      if (body.parentId && !(await db.select({ id: pmProjects.id }).from(pmProjects).where(and(eq(pmProjects.id, body.parentId), eq(pmProjects.organizationId, a.org.id)))).length) return fail(set, 400, "parent project not found");
      try {
        const [p] = await db.insert(pmProjects).values({ organizationId: a.org.id, name: body.name.trim(), code: body.code ?? null, description: body.description ?? null, parentId: body.parentId ?? null }).returning();
        await markProject(p!.id);
        pushSoon(a.org.id);
        return p;
      } catch (err) {
        if (String((err as Error).message).includes("pm_projects_org_code")) return fail(set, 409, "that code is taken");
        throw err;
      }
    },
    { params: orgP, body: t.Object({ name: t.String({ minLength: 1, maxLength: 200 }), code: t.Optional(CODE), description: t.Optional(t.String({ maxLength: 5000 })), parentId: t.Optional(t.String({ format: "uuid" })) }), detail: { summary: "New project", tags: ["pm"] } },
  )
  .patch(
    "/api/orgs/:org/pm/projects/:id",
    async ({ request, set, params, body }) => {
      const a = await requireOrgAdmin(request, set, params.org);
      if ("error" in a) return a;
      if (body.parentId && (await subtree(a.org.id, params.id)).includes(body.parentId)) return fail(set, 400, "a project can't sit under itself");
      const [p] = await db
        .update(pmProjects)
        .set({
          ...(body.name ? { name: body.name.trim() } : {}),
          ...(body.code !== undefined ? { code: body.code } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.parentId !== undefined ? { parentId: body.parentId } : {}),
          ...(body.archived !== undefined ? { archived: body.archived } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(pmProjects.id, params.id), eq(pmProjects.organizationId, a.org.id)))
        .returning();
      if (!p) return fail(set, 404, "project not found");
      return p;
    },
    {
      params: idP,
      body: t.Object({ name: t.Optional(t.String({ minLength: 1, maxLength: 200 })), code: t.Optional(t.Nullable(CODE)), description: t.Optional(t.Nullable(t.String({ maxLength: 5000 }))), parentId: t.Optional(t.Nullable(t.String({ format: "uuid" }))), archived: t.Optional(t.Boolean()) }),
      detail: { summary: "Change a project (zc8 only: the tool's project keeps its name)", tags: ["pm"] },
    },
  )
  .delete(
    "/api/orgs/:org/pm/projects/:id",
    async ({ request, set, params }) => {
      const a = await requireOrgAdmin(request, set, params.org);
      if ("error" in a) return a;
      const [busy] = await db.select({ n: sql<number>`count(*)::int` }).from(pmTasks).where(eq(pmTasks.projectId, params.id));
      const [kids] = await db.select({ n: sql<number>`count(*)::int` }).from(pmProjects).where(eq(pmProjects.parentId, params.id));
      if (busy!.n || kids!.n) return fail(set, 409, "only an empty project (no tasks, no projects under it) can be deleted -- archive it instead");
      const gone = await db.delete(pmProjects).where(and(eq(pmProjects.id, params.id), eq(pmProjects.organizationId, a.org.id))).returning({ id: pmProjects.id });
      if (!gone.length) return fail(set, 404, "project not found");
      return { ok: true };
    },
    { params: idP, detail: { summary: "Delete an empty project (in zc8; the tool's stays)", tags: ["pm"] } },
  )

  // ── tasks ──────────────────────────────────────────────────────────────────────────────
  .get(
    "/api/orgs/:org/pm/tasks",
    async ({ request, set, params, query }) => {
      const a = await requireOrgMember(request, set, params.org);
      if ("error" in a) return a;
      const open = query.open ?? "1";
      const where = [
        open === "1" ? sql`${pmTasks.status} <> 'done'` : open === "0" ? eq(pmTasks.status, "done") : undefined,
        query.status ? eq(pmTasks.status, query.status as TaskStatus) : undefined,
        query.project ? inArray(pmTasks.projectId, await subtree(a.org.id, query.project)) : undefined,
        eq(pmTasks.organizationId, a.org.id),
        query.q ? or(ilike(pmTasks.subject, `%${query.q}%`), ilike(pmTasks.assignee, `%${query.q}%`)) : undefined,
        query.kind && query.id
          ? inArray(pmTasks.id, db.select({ id: pmTaskLinks.taskId }).from(pmTaskLinks).where(and(eq(pmTaskLinks.kind, query.kind as LinkKind), eq(pmTaskLinks.entityId, query.id.toLowerCase()))))
          : undefined,
        query.task ? eq(pmTasks.id, query.task) : undefined,
      ];
      const rows = await db
        .select()
        .from(pmTasks)
        .where(and(...where))
        .orderBy(desc(pmTasks.statusAt))
        .limit(Math.min(Number(query.limit ?? 500) || 500, 2000));
      return { tasks: await tasksView(rows) };
    },
    {
      params: orgP,
      query: t.Object({
        project: t.Optional(t.String({ format: "uuid" })),
        task: t.Optional(t.String({ format: "uuid" })),
        kind: t.Optional(oneOf(LINK_KINDS)),
        id: t.Optional(t.String({ format: "uuid" })),
        open: t.Optional(t.String({ pattern: "^(1|0|all)$" })),
        status: t.Optional(oneOf(TASK_STATUSES)),
        q: t.Optional(t.String({ maxLength: 120 })),
        limit: t.Optional(t.String({ pattern: "^[0-9]{1,4}$" })),
      }),
      detail: { summary: "Tasks (open by default)", tags: ["pm"] },
    },
  )
  .post(
    "/api/orgs/:org/pm/tasks",
    async ({ request, set, params, body }) => {
      const a = await requireOrgMember(request, set, params.org);
      if ("error" in a) return a;
      if (!canWrite(a)) return fail(set, 403, "viewers can't change tasks");
      if (!(await db.select({ id: pmProjects.id }).from(pmProjects).where(and(eq(pmProjects.id, body.projectId), eq(pmProjects.organizationId, a.org.id)))).length) return fail(set, 400, "project not found");
      const links = await validLinks((body.links ?? []).map((l) => ({ kind: l.kind as LinkKind, id: l.id.toLowerCase() })));
      if ((body.links ?? []).length !== links.length) return fail(set, 400, "a linked device/place/sensor/item is not this organization's");
      const status = (body.status ?? "todo") as TaskStatus;
      const [task] = await db
        .insert(pmTasks)
        .values({ organizationId: a.org.id, projectId: body.projectId, subject: body.subject.trim(), description: body.description?.trim() || null, status, doneWhen: (body.doneWhen ?? null) as DoneWhen | null, createdBy: a.userId, closedAt: status === "done" ? new Date() : null })
        .returning();
      await db.insert(pmTaskEvents).values({ taskId: task!.id, organizationId: a.org.id, source: "zc8", byUser: a.userId, toStatus: status });
      if (links.length) await db.insert(pmTaskLinks).values(links.map((l) => ({ taskId: task!.id, organizationId: a.org.id, kind: l.kind, entityId: l.id })));
      await markTask(task!.id);
      pushSoon(a.org.id);
      return (await tasksView([task!]))[0];
    },
    {
      params: orgP,
      body: t.Object({
        projectId: t.String({ format: "uuid" }),
        subject: t.String({ minLength: 1, maxLength: 255 }),
        description: t.Optional(t.String({ maxLength: 10_000 })),
        status: t.Optional(oneOf(TASK_STATUSES)),
        links: t.Optional(t.Array(LINK, { maxItems: 50 })),
        doneWhen: t.Optional(DONE_WHEN),
      }),
      detail: { summary: "New task (then registered on the connected tools)", tags: ["pm"] },
    },
  )
  .patch(
    "/api/orgs/:org/pm/tasks/:id",
    async ({ request, set, params, body }) => {
      const a = await requireOrgMember(request, set, params.org);
      if ("error" in a) return a;
      if (!canWrite(a)) return fail(set, 403, "viewers can't change tasks");
      const [task] = await db.select().from(pmTasks).where(and(eq(pmTasks.id, params.id), eq(pmTasks.organizationId, a.org.id)));
      if (!task) return fail(set, 404, "task not found");
      if (body.projectId && !(await db.select({ id: pmProjects.id }).from(pmProjects).where(and(eq(pmProjects.id, body.projectId), eq(pmProjects.organizationId, a.org.id)))).length) return fail(set, 400, "project not found");
      const now = new Date();
      const content = {
        ...(body.subject !== undefined ? { subject: body.subject.trim() } : {}),
        ...(body.description !== undefined ? { description: body.description?.trim() || null } : {}),
        ...(body.projectId ? { projectId: body.projectId } : {}),
      };
      if (Object.keys(content).length) await db.update(pmTasks).set({ ...content, updatedAt: now }).where(eq(pmTasks.id, task.id));
      if (body.doneWhen !== undefined) await db.update(pmTasks).set({ doneWhen: body.doneWhen as DoneWhen | null }).where(eq(pmTasks.id, task.id));
      if (body.status) await setStatus(task, body.status as TaskStatus, { source: "zc8", userId: a.userId, at: now });
      if (body.links) {
        const links = await validLinks(body.links.map((l) => ({ kind: l.kind as LinkKind, id: l.id.toLowerCase() })));
        if (links.length !== body.links.length) return fail(set, 400, "a linked device/place/sensor/item is not this organization's");
        await db.delete(pmTaskLinks).where(eq(pmTaskLinks.taskId, task.id));
        if (links.length) await db.insert(pmTaskLinks).values(links.map((l) => ({ taskId: task.id, organizationId: a.org.id, kind: l.kind, entityId: l.id })));
        await db.update(pmTasks).set({ updatedAt: now }).where(eq(pmTasks.id, task.id));
      }
      await markTask(task.id);
      pushSoon(a.org.id);
      const [fresh] = await db.select().from(pmTasks).where(eq(pmTasks.id, task.id));
      return (await tasksView([fresh!]))[0];
    },
    {
      params: idP,
      body: t.Object({
        subject: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
        description: t.Optional(t.Nullable(t.String({ maxLength: 10_000 }))),
        status: t.Optional(oneOf(TASK_STATUSES)),
        projectId: t.Optional(t.String({ format: "uuid" })),
        links: t.Optional(t.Array(LINK, { maxItems: 50 })),
        doneWhen: t.Optional(DONE_WHEN),
      }),
      detail: { summary: "Change a task (pushed to the connected tools)", tags: ["pm"] },
    },
  )
  .delete(
    "/api/orgs/:org/pm/tasks/:id",
    async ({ request, set, params }) => {
      const a = await requireOrgMember(request, set, params.org);
      if ("error" in a) return a;
      if (!canWrite(a)) return fail(set, 403, "viewers can't change tasks");
      const [task] = await db.select().from(pmTasks).where(and(eq(pmTasks.id, params.id), eq(pmTasks.organizationId, a.org.id)));
      if (!task) return fail(set, 404, "task not found");
      // registered on both sides: deleted on both (the tools first -- a tool that fails keeps the task here too)
      const refs = await db.select().from(pmTaskRefs).where(and(eq(pmTaskRefs.taskId, task.id), isNotNull(pmTaskRefs.externalId)));
      const conns = await db.select().from(pmConnections).where(eq(pmConnections.organizationId, a.org.id));
      for (const r of refs) {
        const c = conns.find((x) => x.id === r.connectionId);
        if (!c) continue;
        try {
          await providerFor(c).deleteTask(r.externalId!);
        } catch (err) {
          return fail(set, 502, `${c.name}: ${(err as Error).message}`);
        }
      }
      await db.delete(pmTasks).where(eq(pmTasks.id, task.id));
      return { ok: true };
    },
    { params: idP, detail: { summary: "Delete a task (here and in the connected tools)", tags: ["pm"] } },
  )
  .get(
    "/api/orgs/:org/pm/open-counts",
    async ({ request, set, params, query }) => {
      const a = await requireOrgMember(request, set, params.org);
      if ("error" in a) return a;
      const rows = await db
        .select({ id: pmTaskLinks.entityId, n: sql<number>`count(*)::int` })
        .from(pmTaskLinks)
        .innerJoin(pmTasks, eq(pmTasks.id, pmTaskLinks.taskId))
        .where(and(eq(pmTaskLinks.organizationId, a.org.id), eq(pmTaskLinks.kind, query.kind as LinkKind), sql`${pmTasks.status} <> 'done'`))
        .groupBy(pmTaskLinks.entityId);
      return { counts: Object.fromEntries(rows.map((r) => [r.id, r.n])) };
    },
    { params: orgP, query: t.Object({ kind: oneOf(LINK_KINDS) }), detail: { summary: "Open tasks per linked thing", tags: ["pm"] } },
  )
  .get(
    "/api/orgs/:org/pm/metrics",
    async ({ request, set, params, query }) => {
      const a = await requireOrgMember(request, set, params.org);
      if ("error" in a) return a;
      const scope = query.project ? await subtree(a.org.id, query.project) : null;
      const inScope = and(eq(pmTasks.organizationId, a.org.id), scope ? inArray(pmTasks.projectId, scope) : undefined);
      const [byStatus] = await db
        .select({
          todo: sql<number>`count(*) filter (where ${pmTasks.status} = 'todo')::int`,
          doing: sql<number>`count(*) filter (where ${pmTasks.status} = 'doing')::int`,
          done: sql<number>`count(*) filter (where ${pmTasks.status} = 'done')::int`,
          overdue: sql<number>`count(*) filter (where ${pmTasks.status} <> 'done' and ${pmTasks.dueDate} < current_date)::int`,
        })
        .from(pmTasks)
        .where(inScope);
      const weeks = Math.min(Number(query.weeks ?? 12) || 12, 52);
      const since = new Date(Date.now() - weeks * 7 * 86400_000);
      const perWeek = await db
        .select({ week: sql<string>`to_char(date_trunc('week', ${pmTasks.closedAt}), 'YYYY-MM-DD')`, n: sql<number>`count(*)::int` })
        .from(pmTasks)
        .where(and(inScope, eq(pmTasks.status, "done"), gte(pmTasks.closedAt, since)))
        .groupBy(sql`1`)
        .orderBy(sql`1`);
      const [auto] = await db
        .select({ n: sql<number>`count(distinct ${pmTaskEvents.taskId})::int` })
        .from(pmTaskEvents)
        .innerJoin(pmTasks, eq(pmTasks.id, pmTaskEvents.taskId))
        .where(and(inScope, eq(pmTaskEvents.source, "auto"), eq(pmTaskEvents.toStatus, "done")));
      return { ...byStatus!, total: byStatus!.todo + byStatus!.doing + byStatus!.done, doneByEvents: auto!.n, perWeek };
    },
    { params: orgP, query: t.Object({ project: t.Optional(t.String({ format: "uuid" })), weeks: t.Optional(t.String({ pattern: "^[0-9]{1,2}$" })) }), detail: { summary: "Task metrics: by status, done per week, closed by events", tags: ["pm"] } },
  );
