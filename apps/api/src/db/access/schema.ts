// Fine-grained resource grants -- orthogonal to org/team/project. Those answer "can this
// person open this app at all" (coarse, module-level); this answers "which specific sensor/
// asset can they actually see once they're in it." A student isn't a member of any team at all
// and still needs a narrow, specific slice of sensor data; the student secretary needs a
// different narrow slice. Visibility (nav) and data access (this table) are separate concerns.
//
// Real foreign keys into assets/sensors (src/db/schema.ts) and now auth.organization
// (src/db/auth/schema.ts, Better Auth is wired in) -- subjectId stays unconstrained below since
// it's polymorphic (a role name, a user id, or a team id depending on subjectKind), which no
// single FK can express.
//
// assetId and sensorId are both nullable; exactly one should be set per row (an asset-level
// grant or a single-sensor grant), enforced at the application layer, not a DB CHECK constraint
// -- consistent with this codebase not using CHECK constraints anywhere else (src/db/schema.ts's
// own asset_id/device_id overrides follow the same "trust the app layer" convention).
//
// An asset-level grant cascades to every descendant asset (src/db/schema.ts's parent_asset_id
// tree) and every sensor attached anywhere in that subtree -- see src/access/db.ts's
// canSubjectAccessSensor for the recursive walk that makes that cascade actually happen.
import { jsonb } from "../jsonb";
import { sql } from "drizzle-orm";
import { boolean, index, pgSchema, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { assets, sensors } from "../schema";
import { organization, team, user } from "../auth/schema";

export const access = pgSchema("access");

export const RESOURCE_GRANT_SUBJECT_KINDS = ["role", "user", "team"] as const;
export type ResourceGrantSubjectKind = (typeof RESOURCE_GRANT_SUBJECT_KINDS)[number];

export const RESOURCE_GRANT_PERMISSIONS = ["view", "edit"] as const;
export type ResourceGrantPermission = (typeof RESOURCE_GRANT_PERMISSIONS)[number];

export const resourceGrants = access.table(
  "resource_grants",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // "role" -- a named role like "student" or "student_secretary", not tied to any one team.
    // "user" -- a single Better Auth user id, for a one-off grant.
    // "team" -- a projects.id (= a Better Auth team id), granting everyone on that team.
    subjectKind: text("subject_kind").$type<ResourceGrantSubjectKind>().notNull(),
    subjectId: text("subject_id").notNull(),
    assetId: uuid("asset_id").references(() => assets.id),
    sensorId: uuid("sensor_id").references(() => sensors.id),
    permission: text("permission").$type<ResourceGrantPermission>().notNull().default("view"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("resource_grants_subject_idx").on(table.organizationId, table.subjectKind, table.subjectId),
    index("resource_grants_asset_idx").on(table.assetId),
    index("resource_grants_sensor_idx").on(table.sensorId),
  ],
);

export type ResourceGrant = typeof resourceGrants.$inferSelect;
export type NewResourceGrant = typeof resourceGrants.$inferInsert;

// Org API keys for external platforms (DECISIONS.md D48): `zk1_{id 32-hex}_{secret}`, shown once,
// only the secret's sha256 stored. Scopes: "read" (devices, latest values, history), "stream"
// (live readings over SSE), "commands" (send commands, read their status). Revocable, optional expiry.
// lake (D89/D90): SQL over the org's data lake and Parquet downloads (POST /api/v1/lake/sql).
// video (D90): 10-minute play links for one stream (GET /api/v1/streams/:id/play) -- WebRTC, HLS, RTSP, SRT.
export const API_KEY_SCOPES = ["read", "stream", "commands", "lake", "video"] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const apiKeys = access.table(
  "api_keys",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    secretSha256: text("secret_sha256").notNull(),
    scopes: text("scopes").notNull(), // comma-separated ApiKeyScope
    // D90: "secret" (zk1_, servers) | "publishable" (zpk1_, browser apps: read/stream only, origins + devices below)
    kind: text("kind").$type<"secret" | "publishable">().notNull().default("secret"),
    origins: text("origins"), // publishable: comma-separated exact origins (https://app.example.com)
    deviceIds: jsonb("device_ids").$type<string[] | null>(), // publishable: null = every device of the org
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [index("api_keys_org_idx").on(t.organizationId)],
);

// D118: enterprise accounts above organizations (drizzle/access/0003). Cross-org: read with ownerDb only (OWNER_ONLY).
export const enterpriseAccounts = access.table("enterprise_accounts", {
  id: uuid("id").primaryKey().default(sql`uuidv7()`),
  name: text("name").notNull(),
  // the org whose sign-in provider (and verified domains) signs in the whole account
  homeOrgId: uuid("home_org_id").references(() => organization.id, { onDelete: "set null" }),
  createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const enterpriseOrgs = access.table("enterprise_orgs", {
  accountId: uuid("account_id").notNull().references(() => enterpriseAccounts.id, { onDelete: "cascade" }),
  organizationId: uuid("organization_id").primaryKey().references(() => organization.id, { onDelete: "cascade" }),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
});
export const enterpriseAdmins = access.table(
  "enterprise_admins",
  {
    accountId: uuid("account_id").notNull().references(() => enterpriseAccounts.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    role: text("role").$type<"owner" | "admin">().notNull().default("admin"),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "enterprise_admins_pk", columns: [t.accountId, t.userId] })],
);
// An identity-provider group -> an org / team / role, applied at every SSO sign-in (src/login/groups.ts).
export const ssoGroupMappings = access.table("sso_group_mappings", {
  id: uuid("id").primaryKey().default(sql`uuidv7()`),
  sourceOrgId: uuid("source_org_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  groupId: text("group_id").notNull(),
  label: text("label"),
  targetOrgId: uuid("target_org_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  teamId: uuid("team_id").references(() => team.id, { onDelete: "cascade" }),
  role: text("role").$type<"member" | "admin">().notNull().default("member"),
  teamRole: text("team_role").$type<"member" | "lead">().notNull().default("member"),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
// The memberships a mapping created -- leaving the group removes exactly these.
export const ssoManagedMembers = access.table("sso_managed_members", {
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  organizationId: uuid("organization_id").notNull(),
  teamId: uuid("team_id"),
  mappingId: uuid("mapping_id").notNull().references(() => ssoGroupMappings.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// D119: organization links (drizzle/access/0004). Cross-org: ownerDb only (OWNER_ONLY).
export const LINK_ROLES = ["viewer", "operator", "editor"] as const;
export type LinkRole = (typeof LINK_ROLES)[number];
export const orgLinks = access.table("org_links", {
  id: uuid("id").primaryKey().default(sql`uuidv7()`),
  ownerOrgId: uuid("owner_org_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  granteeOrgId: uuid("grantee_org_id").references(() => organization.id, { onDelete: "cascade" }),
  granteeAccountId: uuid("grantee_account_id").references(() => enterpriseAccounts.id, { onDelete: "cascade" }),
  apps: text("apps").array().notNull().default(sql`'{}'`),
  role: text("role").$type<LinkRole>().notNull().default("viewer"),
  includePersonal: boolean("include_personal").notNull().default(false),
  purpose: text("purpose").notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }),
  status: text("status").$type<"offered" | "active" | "declined" | "revoked">().notNull().default("offered"),
  audience: text("audience").$type<"members" | "people" | "group">().notNull().default("members"),
  audienceGroup: text("audience_group"),
  offeredBy: uuid("offered_by"),
  decidedBy: uuid("decided_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
});
export const orgLinkPeople = access.table(
  "org_link_people",
  {
    linkId: uuid("link_id").notNull().references(() => orgLinks.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ name: "org_link_people_pk", columns: [t.linkId, t.userId] })],
);
export const orgLinkAccess = access.table("org_link_access", {
  id: uuid("id").primaryKey().default(sql`uuidv7()`),
  linkId: uuid("link_id").notNull().references(() => orgLinks.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull(),
  method: text("method").notNull(),
  path: text("path").notNull(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});
export const userIdpGroups = access.table(
  "user_idp_groups",
  {
    userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    sourceOrgId: uuid("source_org_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    groups: text("groups").array().notNull().default(sql`'{}'`),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "user_idp_groups_pk", columns: [t.userId, t.sourceOrgId] })],
);

// D124: an organization's email domains (Education / Enterprise). Approved = nobody else of the domain creates a workspace
// or organization; verified (DNS TXT) = its people join at sign-in with joinRole. src/login/email-domains.ts.
export const orgEmailDomains = access.table(
  "org_email_domains",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    domain: text("domain").notNull(),
    joinRole: text("join_role").notNull().default("member"),
    // its people may ask for their own personal Free workspace (/start)
    personalWorkspaces: boolean("personal_workspaces").notNull().default(true),
    verificationToken: text("verification_token").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    lastCheckError: text("last_check_error"),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("org_email_domains_domain").on(t.domain), index("org_email_domains_org").on(t.organizationId)],
);

// D124: who joined through a verified domain (an admin removing them is final: they aren't added back).
export const domainJoins = access.table(
  "domain_joins",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.userId] })],
);

// D124 step 6: people an organization keeps out (an account and/or an address); src/login/org-access.ts.
export const orgBlocks = access.table(
  "org_blocks",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => user.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    reason: text("reason"),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("org_blocks_email").on(t.organizationId, t.email)],
);

// D124 step 6: who may join automatically (domain join, SSO auto-join): "anyone" or only the "listed" addresses.
export const JOIN_RULES = ["anyone", "listed"] as const;
export const orgJoin = access.table("org_join", {
  organizationId: uuid("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  rule: text("rule", { enum: JOIN_RULES }).notNull().default("anyone"),
  allow: jsonb("allow").$type<string[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
