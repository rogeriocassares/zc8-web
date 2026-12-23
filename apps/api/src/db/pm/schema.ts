// Tasks (DECISIONS.md D147, replaces D63's OpenProject mirror): projects and tasks are zc8's own -- what the work is,
// what it concerns (devices, places, supply points, meters, items: real links, not text) and whether it is done -- and
// each is REGISTERED on the planning tools an org connects (OpenProject first), like a LoRaWAN device on its network
// server: zc8 pushes every change (task_refs.pending, src/pm/engine.ts), the tool's edits come back (webhook + a
// reconcile pull) and the tool's id is kept on both sides. Who owns what:
//   zc8 only    links, project, done_when (closes the task on an event: a device installed and reporting, ...)
//   both        subject, description, status -- the newest change wins (task_events keeps the history)
//   tool only   assignee, priority, type, start / due dates -- planning is the tool's; zc8 shows them
// Dropping a connection loses nothing: the tasks stay in zc8 and can be pushed to another tool.
import { sql } from "drizzle-orm";
import { boolean, date, index, integer, pgSchema, primaryKey, text, timestamp, unique, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { organization } from "../auth/schema";
import { jsonb } from "../jsonb";

export const pmSchema = pgSchema("pm");

export const PM_PROVIDERS = ["openproject"] as const;
export const LINK_KINDS = ["device", "asset", "sensor", "item"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export const TASK_STATUSES = ["todo", "doing", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
// Closes a task by itself: device_reporting = the device is installed and sent data in the last 24 h;
// meter_read = the meter (an asset) has a reader (D144).
export type DoneWhen = { kind: "device_reporting"; deviceId: string } | { kind: "meter_read"; meterId: string };
// zc8's three statuses -> the tool's status ids (OpenProject: New / In progress / Closed, found when connecting)
export type StatusMap = Partial<Record<TaskStatus, { id: string; name: string }>>;

export const pmConnections = pmSchema.table("connections", {
  id: uuid("id").primaryKey().default(sql`uuidv7()`),
  organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  provider: text("provider").$type<(typeof PM_PROVIDERS)[number]>().notNull().default("openproject"),
  name: text("name").notNull(),
  // e.g. https://openproject.example.com (API v3 under /api/v3).
  baseUrl: text("base_url").notNull(),
  // where people open it, when zc8 reaches it at another address (a container name): links use this
  webUrl: text("web_url"),
  // An OpenProject API token (My account > Access tokens), encrypted with SECRETS_KEY (src/lib/secrets.ts); never
  // returned by the API. Its user's rights are what zc8 can do there.
  apiTokenEnc: text("api_token_enc").notNull(),
  // (D63, unused since D147)
  projects: jsonb("projects").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  linkField: text("link_field"),
  enabled: boolean("enabled").notNull().default(true),
  statusMap: jsonb("status_map").$type<StatusMap>().notNull().default(sql`'{}'::jsonb`),
  // the work package type new tasks get (OpenProject: "Task"); null = the project's default
  typeId: text("type_id"),
  // The webhook URL's secret (POST /api/pm/webhook/{connection}/{token}): only its SHA-256 is kept.
  webhookTokenSha256: text("webhook_token_sha256"),
  webhookSeenAt: timestamp("webhook_seen_at", { withTimezone: true }),
  // The newest remote updatedAt the reconcile pull has seen: the next one asks only for what changed since.
  cursor: text("cursor"),
  lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pmProjects = pmSchema.table(
  "projects",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id").references((): AnyPgColumn => pmProjects.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    // short identifier (the tool's project identifier when pushed), unique per org
    code: text("code"),
    description: text("description"),
    archived: boolean("archived").notNull().default(false),
    sort: integer("sort").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("pm_projects_org_code").on(t.organizationId, t.code), index("pm_projects_org_idx").on(t.organizationId, t.parentId)],
);

export const pmTasks = pmSchema.table(
  "tasks",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => pmProjects.id, { onDelete: "restrict" }),
    subject: text("subject").notNull(),
    description: text("description"),
    status: text("status").$type<TaskStatus>().notNull().default("todo"),
    doneWhen: jsonb("done_when").$type<DoneWhen | null>(),
    // planning, the tool's (read back, never pushed)
    assignee: text("assignee"),
    priority: text("priority"),
    type: text("type"),
    startDate: date("start_date"),
    dueDate: date("due_date"),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // the last change of what both sides share (subject, description, status): "newest wins" compares it
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    statusAt: timestamp("status_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => [index("pm_tasks_org_idx").on(t.organizationId, t.projectId, t.status)],
);

// One row per (task, linked thing), for "tasks of this device".
export const pmTaskLinks = pmSchema.table(
  "task_links",
  {
    taskId: uuid("task_id").notNull().references(() => pmTasks.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    kind: text("kind").$type<LinkKind>().notNull(),
    entityId: uuid("entity_id").notNull(),
  },
  (t) => [unique("pm_task_links_key").on(t.taskId, t.kind, t.entityId), index("pm_task_links_entity_idx").on(t.organizationId, t.kind, t.entityId)],
);

// Status history (the metrics: done per week; who / which tool / an event closed it).
export const pmTaskEvents = pmSchema.table(
  "task_events",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    taskId: uuid("task_id").notNull().references(() => pmTasks.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    source: text("source").$type<"zc8" | "tool" | "auto" | "import">().notNull(),
    byUser: uuid("by_user"),
    connectionId: uuid("connection_id"),
    fromStatus: text("from_status").$type<TaskStatus | null>(),
    toStatus: text("to_status").$type<TaskStatus>().notNull(),
  },
  (t) => [index("pm_task_events_task_idx").on(t.taskId, t.at)],
);

// A zc8 project as registered on a connection (external_id null = to be created there).
export const pmProjectRefs = pmSchema.table(
  "project_refs",
  {
    projectId: uuid("project_id").notNull().references(() => pmProjects.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id").notNull().references(() => pmConnections.id, { onDelete: "cascade" }),
    externalId: text("external_id"),
    externalKey: text("external_key"),
    pending: boolean("pending").notNull().default(true),
    // one push at a time per row (the push after a write and the job, several API replicas): claimed until then
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    lastError: text("last_error"),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ name: "pm_project_refs_key", columns: [t.projectId, t.connectionId] }), unique("pm_project_refs_ext").on(t.connectionId, t.externalId)],
);

// A zc8 task as registered on a connection: pending = zc8 changed it and the push hasn't gone through yet.
export const pmTaskRefs = pmSchema.table(
  "task_refs",
  {
    taskId: uuid("task_id").notNull().references(() => pmTasks.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id").notNull().references(() => pmConnections.id, { onDelete: "cascade" }),
    externalId: text("external_id"),
    lockVersion: integer("lock_version"),
    remoteUpdatedAt: timestamp("remote_updated_at", { withTimezone: true }),
    pending: boolean("pending").notNull().default(true),
    // bumped by every change: a push only clears `pending` when no change came in while it ran
    rev: integer("rev").notNull().default(0),
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ name: "pm_task_refs_key", columns: [t.taskId, t.connectionId] }), unique("pm_task_refs_ext").on(t.connectionId, t.externalId)],
);
