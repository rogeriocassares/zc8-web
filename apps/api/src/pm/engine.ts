// D147: zc8's tasks, registered on the org's planning tools. Every enabled connection carries the org's whole project
// tree. Three paths keep them in step:
//   push       a zc8 change marks the task's refs pending; pushPending() sends them (right after the write, and every
//              30 s for what failed) -- creating the project / task there when it has no id yet
//   webhook    the tool tells zc8 a task changed (POST /api/pm/webhook/...): zc8 re-reads it (never trusts the body)
//   reconcile  every 5 min: what changed there since the cursor, and what was deleted there (the ref goes; the task stays)
// Applying a tool's version (applyRemote): planning fields always (they are the tool's); subject, description and status
// only when the tool's change is newer than zc8's -- else zc8's is pushed over it. Echoes of zc8's own pushes are
// recognised by the version (OpenProject lockVersion). Deliberate cross-org access (ownerDb): platform jobs and the
// webhook, every query filtered by the connection's org.
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { ownerDb as db } from "../db/client";
import { organization } from "../db/auth/schema";
import { devices } from "../db/schema";
import { pmConnections, pmProjectRefs, pmProjects, pmTaskEvents, pmTaskLinks, pmTaskRefs, pmTasks, type LinkKind, type TaskStatus } from "../db/pm/schema";
import { decryptSecret } from "../lib/secrets";
import { setting } from "../settings/store";
import { registerJob } from "../jobs/leader";
import { lastSeenOf } from "../live/last";
import { otherReaders } from "../measure/meter-reader";
import { linksIn, OpenProjectProvider, projectKey, withBlock } from "./openproject";
import { RemoteGone, StaleVersion, type PmProvider, type RemoteTask } from "./provider";

type Conn = typeof pmConnections.$inferSelect;
type Task = typeof pmTasks.$inferSelect;
const NIL = "00000000-0000-0000-0000-000000000000";

export const providerFor = (c: Conn): PmProvider => new OpenProjectProvider({ baseUrl: c.baseUrl, token: decryptSecret(c.apiTokenEnc) }, c.statusMap, c.typeId, c.webUrl);

async function orgSlug(orgId: string) {
  const [o] = await db.select({ slug: organization.slug }).from(organization).where(eq(organization.id, orgId));
  return o?.slug ?? "";
}
export const taskUrl = (slug: string, taskId: string) => `${(setting("public.url") || "http://localhost").replace(/\/+$/, "")}/${slug}/inventory?tab=tasks&task=${taskId}`;

// ── status changes (one place: the event row, closed_at) ────────────────────────────────────────────────────────────
export async function setStatus(task: Task, to: TaskStatus, src: { source: "zc8" | "tool" | "auto" | "import"; userId?: string | null; connectionId?: string | null; at?: Date }) {
  if (task.status === to) return false;
  const at = src.at ?? new Date();
  await db
    .update(pmTasks)
    .set({ status: to, statusAt: at, closedAt: to === "done" ? at : null, updatedAt: at })
    .where(eq(pmTasks.id, task.id));
  await db.insert(pmTaskEvents).values({ taskId: task.id, organizationId: task.organizationId, at, source: src.source, byUser: src.userId ?? null, connectionId: src.connectionId ?? null, fromStatus: task.status, toStatus: to });
  return true;
}

// ── marking ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// The task changed in zc8 (or in one tool): every OTHER enabled connection of its org gets it pending.
export async function markTask(taskId: string, except?: string) {
  const [t] = await db.select({ org: pmTasks.organizationId }).from(pmTasks).where(eq(pmTasks.id, taskId));
  if (!t) return;
  const conns = await db.select({ id: pmConnections.id }).from(pmConnections).where(and(eq(pmConnections.organizationId, t.org), eq(pmConnections.enabled, true)));
  for (const c of conns) {
    if (c.id === except) continue;
    await db
      .insert(pmTaskRefs)
      .values({ taskId, organizationId: t.org, connectionId: c.id, pending: true })
      .onConflictDoUpdate({ target: [pmTaskRefs.taskId, pmTaskRefs.connectionId], set: { pending: true, rev: sql`${pmTaskRefs.rev} + 1`, attempts: 0, lastError: null } });
  }
}
export async function markProject(projectId: string) {
  const [p] = await db.select({ org: pmProjects.organizationId }).from(pmProjects).where(eq(pmProjects.id, projectId));
  if (!p) return;
  const conns = await db.select({ id: pmConnections.id }).from(pmConnections).where(and(eq(pmConnections.organizationId, p.org), eq(pmConnections.enabled, true)));
  for (const c of conns)
    await db.insert(pmProjectRefs).values({ projectId, organizationId: p.org, connectionId: c.id, pending: true }).onConflictDoUpdate({ target: [pmProjectRefs.projectId, pmProjectRefs.connectionId], set: { pending: true, lastError: null } });
}
// A new connection: everything the org has goes there.
export async function markAll(c: Conn) {
  const projects = await db.select({ id: pmProjects.id }).from(pmProjects).where(eq(pmProjects.organizationId, c.organizationId));
  if (projects.length) await db.insert(pmProjectRefs).values(projects.map((p) => ({ projectId: p.id, organizationId: c.organizationId, connectionId: c.id }))).onConflictDoNothing();
  const tasks = await db.select({ id: pmTasks.id }).from(pmTasks).where(eq(pmTasks.organizationId, c.organizationId));
  for (let i = 0; i < tasks.length; i += 500)
    await db.insert(pmTaskRefs).values(tasks.slice(i, i + 500).map((t) => ({ taskId: t.id, organizationId: c.organizationId, connectionId: c.id }))).onConflictDoNothing();
}

// ── push ────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function linksOf(taskId: string) {
  return (await db.select({ kind: pmTaskLinks.kind, id: pmTaskLinks.entityId }).from(pmTaskLinks).where(eq(pmTaskLinks.taskId, taskId))) as { kind: LinkKind; id: string }[];
}

async function pushProjects(c: Conn, p: PmProvider) {
  // parents first: a project waits until its parent has an id there
  for (let pass = 0; pass < 8; pass++) {
    const claimed = await db
      .update(pmProjectRefs)
      .set({ claimedUntil: sql`now() + interval '2 minutes'` })
      .where(and(eq(pmProjectRefs.connectionId, c.id), eq(pmProjectRefs.pending, true), or(isNull(pmProjectRefs.claimedUntil), lt(pmProjectRefs.claimedUntil, sql`now()`))))
      .returning({ projectId: pmProjectRefs.projectId });
    if (!claimed.length) return;
    const rows = await db
      .select({ ref: pmProjectRefs, project: pmProjects })
      .from(pmProjectRefs)
      .innerJoin(pmProjects, eq(pmProjects.id, pmProjectRefs.projectId))
      .where(and(eq(pmProjectRefs.connectionId, c.id), inArray(pmProjectRefs.projectId, claimed.map((r) => r.projectId))));
    const release = (projectId: string) => db.update(pmProjectRefs).set({ claimedUntil: null }).where(and(eq(pmProjectRefs.projectId, projectId), eq(pmProjectRefs.connectionId, c.id)));
    let progressed = false;
    for (const { ref, project } of rows) {
      let parentExt: string | null = null;
      if (project.parentId) {
        const [pr] = await db.select({ ext: pmProjectRefs.externalId }).from(pmProjectRefs).where(and(eq(pmProjectRefs.projectId, project.parentId), eq(pmProjectRefs.connectionId, c.id)));
        if (!pr?.ext) {
          await release(project.id);
          continue;
        }
        parentExt = pr.ext;
      }
      try {
        // registered already: renames are zc8's, but OpenProject project edits are not pushed yet (the name stays)
        if (!ref.externalId) {
          const made = await p.createProject({ name: project.name, key: projectKey(project.code || project.name), description: project.description, parentExternalId: parentExt });
          await db.update(pmProjectRefs).set({ externalId: made.externalId, externalKey: made.key, pending: false, claimedUntil: null, lastError: null, syncedAt: new Date() }).where(and(eq(pmProjectRefs.projectId, project.id), eq(pmProjectRefs.connectionId, c.id)));
        } else await db.update(pmProjectRefs).set({ pending: false, claimedUntil: null, lastError: null, syncedAt: new Date() }).where(and(eq(pmProjectRefs.projectId, project.id), eq(pmProjectRefs.connectionId, c.id)));
        progressed = true;
      } catch (err) {
        await db.update(pmProjectRefs).set({ claimedUntil: null, lastError: (err as Error).message.slice(0, 500) }).where(and(eq(pmProjectRefs.projectId, project.id), eq(pmProjectRefs.connectionId, c.id)));
      }
    }
    if (!progressed) return;
  }
}

async function pushTask(c: Conn, p: PmProvider, slug: string, ref: typeof pmTaskRefs.$inferSelect, task: Task) {
  const [pr] = await db.select({ ext: pmProjectRefs.externalId }).from(pmProjectRefs).where(and(eq(pmProjectRefs.projectId, task.projectId), eq(pmProjectRefs.connectionId, c.id)));
  if (!pr?.ext) return false; // its project isn't there yet
  const body = { subject: task.subject, description: withBlock(task.description ?? "", taskUrl(slug, task.id), await linksOf(task.id)), status: task.status, projectExternalId: pr.ext };
  let remote: RemoteTask;
  if (!ref.externalId) remote = await p.createTask(body);
  else {
    try {
      remote = await p.updateTask(ref.externalId, ref.lockVersion ?? 0, body);
    } catch (err) {
      if (err instanceof RemoteGone) {
        // deleted in the tool: the ref goes, the task stays in zc8 (re-sent there on its next change)
        await db.delete(pmTaskRefs).where(and(eq(pmTaskRefs.taskId, task.id), eq(pmTaskRefs.connectionId, c.id)));
        return true;
      }
      if (!(err instanceof StaleVersion)) throw err;
      // changed there meanwhile: the newer side wins
      const now = await p.task(ref.externalId);
      if (!now) return false;
      if (now.updatedAt > task.updatedAt) {
        await db.update(pmTaskRefs).set({ pending: false, claimedUntil: null }).where(and(eq(pmTaskRefs.taskId, task.id), eq(pmTaskRefs.connectionId, c.id), eq(pmTaskRefs.rev, ref.rev)));
        await applyRemote(c, now, "tool");
        return true;
      }
      remote = await p.updateTask(ref.externalId, now.version, body);
    }
  }
  await db
    .update(pmTaskRefs)
    // a change that came in while this ran (rev moved) keeps it pending: the next push sends that too
    .set({ externalId: remote.externalId, lockVersion: remote.version, remoteUpdatedAt: remote.updatedAt, pending: sql`${pmTaskRefs.rev} <> ${ref.rev}`, claimedUntil: null, attempts: 0, lastError: null, syncedAt: new Date() })
    .where(and(eq(pmTaskRefs.taskId, task.id), eq(pmTaskRefs.connectionId, c.id)));
  await db.update(pmTasks).set(remote.planning).where(eq(pmTasks.id, task.id));
  return true;
}

export async function pushConnection(c: Conn) {
  const p = providerFor(c);
  await pushProjects(c, p);
  const slug = await orgSlug(c.organizationId);
  // claim what is pending (no other push takes it for 2 minutes), then send it
  const claimed = await db
    .update(pmTaskRefs)
    .set({ claimedUntil: sql`now() + interval '2 minutes'` })
    .where(and(eq(pmTaskRefs.connectionId, c.id), eq(pmTaskRefs.pending, true), lt(pmTaskRefs.attempts, 10), or(isNull(pmTaskRefs.claimedUntil), lt(pmTaskRefs.claimedUntil, sql`now()`))))
    .returning({ taskId: pmTaskRefs.taskId });
  let sent = 0;
  for (let i = 0; i < claimed.length; i += 200) {
    const rows = await db
      .select({ ref: pmTaskRefs, task: pmTasks })
      .from(pmTaskRefs)
      .innerJoin(pmTasks, eq(pmTasks.id, pmTaskRefs.taskId))
      .where(and(eq(pmTaskRefs.connectionId, c.id), inArray(pmTaskRefs.taskId, claimed.slice(i, i + 200).map((r) => r.taskId))))
      .orderBy(pmTasks.createdAt);
    for (const { ref, task } of rows) {
      try {
        if (await pushTask(c, p, slug, ref, task)) sent++;
        else await db.update(pmTaskRefs).set({ claimedUntil: null }).where(and(eq(pmTaskRefs.taskId, task.id), eq(pmTaskRefs.connectionId, c.id)));
      } catch (err) {
        await db
          .update(pmTaskRefs)
          .set({ attempts: sql`${pmTaskRefs.attempts} + 1`, claimedUntil: null, lastError: (err as Error).message.slice(0, 500) })
          .where(and(eq(pmTaskRefs.taskId, task.id), eq(pmTaskRefs.connectionId, c.id)));
      }
    }
  }
  return sent;
}

const pushing = new Map<string, Promise<unknown>>();
const inflight = new Set<Promise<unknown>>();
// every push started by pushSoon has finished (tests; nothing else needs to wait)
export async function idle() {
  while (inflight.size || pushing.size) await Promise.all([...inflight, ...pushing.values()]);
}
// After a write: push this org's connections now (one run at a time per connection in this process; claims keep other
// processes off the same rows; the job retries what fails).
export function pushSoon(orgId: string) {
  const run = (async () => {
    const conns = await db.select().from(pmConnections).where(and(eq(pmConnections.organizationId, orgId), eq(pmConnections.enabled, true)));
    for (const c of conns) {
      if (pushing.has(c.id)) continue;
      const run = pushConnection(c)
        .catch((err) => console.warn(`[pm] push ${c.name}: ${(err as Error).message}`))
        .finally(() => pushing.delete(c.id));
      pushing.set(c.id, run);
    }
  })()
    .catch(() => undefined)
    .finally(() => inflight.delete(run));
  inflight.add(run);
}

// ── the tool's version ──────────────────────────────────────────────────────────────────────────────────────────────
// A task from the tool: an update of a registered one, or a new one made there (adopted -- zc8 owns it from now on)
// when its project is one of zc8's.
export async function applyRemote(c: Conn, r: RemoteTask, source: "tool" | "import") {
  const [ref] = await db.select().from(pmTaskRefs).where(and(eq(pmTaskRefs.connectionId, c.id), eq(pmTaskRefs.externalId, r.externalId)));
  if (!ref) {
    const [pr] = r.projectExternalId ? await db.select({ id: pmProjectRefs.projectId }).from(pmProjectRefs).where(and(eq(pmProjectRefs.connectionId, c.id), eq(pmProjectRefs.externalId, r.projectExternalId))) : [];
    if (!pr) return null;
    const [t] = await db
      .insert(pmTasks)
      .values({
        organizationId: c.organizationId,
        projectId: pr.id,
        subject: r.subject.slice(0, 500) || `#${r.externalId}`,
        description: r.description || null,
        status: r.status,
        ...r.planning,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        statusAt: r.updatedAt,
        closedAt: r.status === "done" ? r.updatedAt : null,
      })
      .returning();
    await db.insert(pmTaskEvents).values({ taskId: t!.id, organizationId: c.organizationId, at: r.status === "todo" ? r.createdAt : r.updatedAt, source, connectionId: c.id, fromStatus: null, toStatus: r.status });
    const links = linksIn(r.description);
    if (links.length) await db.insert(pmTaskLinks).values(links.map((l) => ({ taskId: t!.id, organizationId: c.organizationId, kind: l.kind, entityId: l.id }))).onConflictDoNothing();
    await db.insert(pmTaskRefs).values({ taskId: t!.id, organizationId: c.organizationId, connectionId: c.id, externalId: r.externalId, lockVersion: r.version, remoteUpdatedAt: r.updatedAt, pending: source === "tool", syncedAt: new Date() });
    await markTask(t!.id, c.id);
    return t!.id;
  }
  if (ref.lockVersion !== null && r.version <= ref.lockVersion) return ref.taskId; // our own push coming back
  const [task] = await db.select().from(pmTasks).where(eq(pmTasks.id, ref.taskId));
  if (!task) return null;
  await db.update(pmTasks).set(r.planning).where(eq(pmTasks.id, task.id));
  let pendingHere = false;
  if (r.updatedAt > task.updatedAt) {
    const changed = r.subject !== task.subject || r.description !== (task.description ?? "") || r.status !== task.status;
    if (r.subject !== task.subject || r.description !== (task.description ?? "")) await db.update(pmTasks).set({ subject: r.subject.slice(0, 500) || task.subject, description: r.description || null, updatedAt: r.updatedAt }).where(eq(pmTasks.id, task.id));
    await setStatus(task, r.status, { source: "tool", connectionId: c.id, at: r.updatedAt });
    if (changed) await markTask(task.id, c.id);
    // a task moved to another project there goes back to zc8's
    const [pr] = await db.select({ ext: pmProjectRefs.externalId }).from(pmProjectRefs).where(and(eq(pmProjectRefs.projectId, task.projectId), eq(pmProjectRefs.connectionId, c.id)));
    pendingHere = !!pr?.ext && r.projectExternalId !== pr.ext;
  } else pendingHere = true; // zc8's is newer: it goes over the tool's
  await db.update(pmTaskRefs).set({ lockVersion: r.version, remoteUpdatedAt: r.updatedAt, syncedAt: new Date(), ...(pendingHere ? { pending: true } : {}) }).where(and(eq(pmTaskRefs.taskId, task.id), eq(pmTaskRefs.connectionId, c.id)));
  return task.id;
}

// ── reconcile ───────────────────────────────────────────────────────────────────────────────────────────────────────
export async function reconcile(c: Conn) {
  const started = new Date();
  const p = providerFor(c);
  try {
    const changed = await p.changedSince(c.cursor);
    let cursor = c.cursor;
    for (const r of changed) {
      await applyRemote(c, r, "tool");
      const iso = r.updatedAt.toISOString();
      if (!cursor || iso > cursor) cursor = iso;
    }
    // deleted there: the ref goes, the task stays
    const projectExts = (await db.select({ ext: pmProjectRefs.externalId }).from(pmProjectRefs).where(and(eq(pmProjectRefs.connectionId, c.id), isNotNull(pmProjectRefs.externalId)))).map((r) => r.ext!);
    let removed = 0;
    if (projectExts.length) {
      const ids = await p.taskIds(projectExts);
      const refs = await db.select({ taskId: pmTaskRefs.taskId, ext: pmTaskRefs.externalId }).from(pmTaskRefs).where(and(eq(pmTaskRefs.connectionId, c.id), isNotNull(pmTaskRefs.externalId)));
      const gone = refs.filter((r) => !ids.has(r.ext!)).map((r) => r.taskId);
      if (gone.length) await db.delete(pmTaskRefs).where(and(eq(pmTaskRefs.connectionId, c.id), inArray(pmTaskRefs.taskId, gone)));
      removed = gone.length;
    }
    const pushed = await pushConnection(c);
    await db.update(pmConnections).set({ cursor, lastSyncAt: started, lastError: null }).where(eq(pmConnections.id, c.id));
    return { changed: changed.length, removedThere: removed, pushed };
  } catch (err) {
    await db.update(pmConnections).set({ lastError: (err as Error).message.slice(0, 500), lastSyncAt: started }).where(eq(pmConnections.id, c.id));
    throw err;
  }
}

// ── import: the tool's projects and tasks become zc8's (once; registered on both sides) ─────────────────────────────
export async function importFrom(c: Conn) {
  const p = providerFor(c);
  const remote = await p.projects();
  const refs = await db.select().from(pmProjectRefs).where(eq(pmProjectRefs.connectionId, c.id));
  const byExt = new Map(refs.filter((r) => r.externalId).map((r) => [r.externalId!, r.projectId]));
  let projects = 0;
  // parents first
  const pending = [...remote];
  for (let pass = 0; pending.length && pass < 10; pass++) {
    for (let i = 0; i < pending.length; ) {
      const rp = pending[i]!;
      if (byExt.has(rp.externalId)) {
        pending.splice(i, 1);
        continue;
      }
      if (rp.parentExternalId && !byExt.has(rp.parentExternalId) && remote.some((x) => x.externalId === rp.parentExternalId)) {
        i++;
        continue;
      }
      const code = rp.key.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || null;
      const taken = code ? (await db.select({ id: pmProjects.id }).from(pmProjects).where(and(eq(pmProjects.organizationId, c.organizationId), eq(pmProjects.code, code)))).length > 0 : false;
      const [made] = await db
        .insert(pmProjects)
        .values({ organizationId: c.organizationId, parentId: rp.parentExternalId ? (byExt.get(rp.parentExternalId) ?? null) : null, name: rp.name, code: taken ? null : code })
        .returning({ id: pmProjects.id });
      await db.insert(pmProjectRefs).values({ projectId: made!.id, organizationId: c.organizationId, connectionId: c.id, externalId: rp.externalId, externalKey: rp.key, pending: false, syncedAt: new Date() });
      // other connections get it too
      await markProject(made!.id);
      await db.update(pmProjectRefs).set({ pending: false }).where(and(eq(pmProjectRefs.projectId, made!.id), eq(pmProjectRefs.connectionId, c.id)));
      byExt.set(rp.externalId, made!.id);
      projects++;
      pending.splice(i, 1);
    }
  }
  let tasks = 0;
  for (const r of await p.changedSince(null)) {
    const [known] = await db.select({ id: pmTaskRefs.taskId }).from(pmTaskRefs).where(and(eq(pmTaskRefs.connectionId, c.id), eq(pmTaskRefs.externalId, r.externalId)));
    if (known) continue;
    if (await applyRemote(c, r, "import")) tasks++;
  }
  await db.update(pmConnections).set({ cursor: new Date().toISOString() }).where(eq(pmConnections.id, c.id));
  return { projects, tasks };
}

// ── closes by itself ────────────────────────────────────────────────────────────────────────────────────────────────
export async function autoClose() {
  const open = await db.select().from(pmTasks).where(and(isNotNull(pmTasks.doneWhen), sql`${pmTasks.status} <> 'done'`));
  const byOrg = new Map<string, Task[]>();
  for (const t of open) byOrg.set(t.organizationId, [...(byOrg.get(t.organizationId) ?? []), t]);
  let closed = 0;
  for (const [orgId, tasks] of byOrg) {
    const slug = await orgSlug(orgId);
    const devIds = tasks.flatMap((t) => (t.doneWhen?.kind === "device_reporting" ? [t.doneWhen.deviceId] : []));
    const installed = new Set(
      devIds.length ? (await db.select({ id: devices.id }).from(devices).where(and(eq(devices.organization_id, orgId), inArray(devices.id, devIds), isNotNull(devices.asset_id)))).map((d) => d.id) : [],
    );
    const seen = installed.size ? await lastSeenOf(slug, [...installed]).catch(() => null) : null;
    for (const t of tasks) {
      const w = t.doneWhen!;
      let ok = false;
      if (w.kind === "device_reporting") ok = installed.has(w.deviceId) && Date.now() - (seen?.get(w.deviceId) ?? 0) < 24 * 3600_000;
      else if (w.kind === "meter_read") ok = (await otherReaders(db, w.meterId, NIL)).length > 0;
      if (ok && (await setStatus(t, "done", { source: "auto" }))) {
        await markTask(t.id);
        closed++;
      }
    }
    if (closed) pushSoon(orgId);
  }
  return closed;
}

async function eachConnection(fn: (c: Conn) => Promise<unknown>) {
  for (const c of await db.select().from(pmConnections).where(eq(pmConnections.enabled, true))) await fn(c).catch((err) => console.warn(`[pm] ${c.name}: ${(err as Error).message}`));
}

registerJob({ name: "pm-sync", everyMs: 5 * 60_000, run: () => eachConnection(reconcile).then(() => autoClose()).then(() => undefined) });
registerJob({ name: "pm-push", everyMs: 30_000, run: () => eachConnection(pushConnection) });

