// Plan limits for an organization (src/db/billing/schema.ts): the plan of its newest
// active/trialing subscription. No subscription = the "free" plan's limits; no "free" plan row
// either = unlimited (-1), so a fresh database without billing seeds never locks anyone out.
import { member } from "../db/auth/schema";
import { licensed } from "../settings/deployment";
import { and, count, desc, eq, inArray, type SQL } from "drizzle-orm";
import { assets, deviceGroups, devices } from "../db/schema";
import { items } from "../db/inventory/schema";
import { dashboards } from "../db/kiosk/schema";
import { alertRules } from "../db/alerts/schema";
import { streams } from "../db/tv/schema";
import { players } from "../db/kiosk/schema";
import { db, ownerDb } from "../db/client";
import { plans, subscription, type Plan } from "../db/billing/schema";
import { orgApps, orgDomains, projects, teamApps } from "../db/projects/schema";
import { APP_SLUGS } from "@zc8/types";

export type PlanLimits = Pick<
  Plan,
  "code" | "maxTeams" | "maxMembers" | "maxDevices" | "maxDeviceGroups" | "maxPlayers" | "maxDomains" | "whiteLabel" | "sites" | "includedApps" | "sso" | "maxPerOwner" | "maxPlaces" | "maxItems" | "maxDashboards" | "maxAlertRules" | "maxStreams" | "maxCustomers"
>;

const UNLIMITED: PlanLimits = {
  code: "unlimited",
  maxTeams: -1,
  maxMembers: -1,
  maxDevices: -1,
  maxDeviceGroups: -1,
  maxPlayers: -1,
  maxDomains: -1,
  whiteLabel: true,
  sites: true,
  includedApps: null,
  sso: true,
  maxPerOwner: -1,
  maxPlaces: -1,
  maxItems: -1,
  maxDashboards: -1,
  maxAlertRules: -1,
  maxStreams: -1,
  maxCustomers: -1,
};

// D118: how many orgs on this plan the person already owns -- Free and Education allow one (a personal workspace; one
// org per institution). null = within the cap, else the refusal.
export async function ownerCapReached(userId: string, planCode: string): Promise<string | null> {
  if (licensed()) return null;
  const [plan] = await ownerDb.select().from(plans).where(eq(plans.code, planCode));
  if (!plan || plan.maxPerOwner < 0) return null;
  // ownerDb: the person's orgs across tenants (a deliberate cross-org read -- only counts, nothing returned).
  const owned = await ownerDb.select({ org: member.organizationId }).from(member).where(and(eq(member.userId, userId), eq(member.role, "owner")));
  let n = 0;
  for (const { org } of owned) {
    const [sub] = await ownerDb
      .select({ plan: subscription.plan })
      .from(subscription)
      .where(and(eq(subscription.referenceId, org), inArray(subscription.status, ["active", "trialing"])))
      .orderBy(desc(subscription.createdAt))
      .limit(1);
    if ((sub?.plan ?? "free") === planCode) n++;
  }
  return n >= plan.maxPerOwner ? `a person may own ${plan.maxPerOwner} ${plan.name} organization${plan.maxPerOwner === 1 ? "" : "s"} (owns ${n})` : null;
}

export async function getOrgLimits(organizationId: string): Promise<PlanLimits> {
  // D120: an on-premises install under licence -- every feature, no limits
  if (licensed()) return { ...UNLIMITED, code: "licensed" };
  const [row] = await db
    .select({ plan: plans })
    .from(subscription)
    .innerJoin(plans, eq(plans.code, subscription.plan))
    .where(and(eq(subscription.referenceId, organizationId), inArray(subscription.status, ["active", "trialing"])))
    .orderBy(desc(subscription.createdAt))
    .limit(1);
  if (row) return row.plan;
  const [free] = await db.select().from(plans).where(eq(plans.code, "free"));
  return free ?? UNLIMITED;
}

// Better Auth's limit hooks take a plain number; -1 (unlimited) has to become a number it can
// compare against.
export const asHookLimit = (n: number) => (n < 0 ? Number.MAX_SAFE_INTEGER : n);

// Make the org's installed apps match its plan: install every included app, uninstall (and
// disable on every team) anything the plan no longer includes. Run on org creation and on every
// plan change, so entitlement always follows the subscription.
// How an app starts when a plan installs it: xEV Charging is open to every member (D60) -- anyone
// in the org charges their car without joining a team; an admin can still narrow it.
const DEFAULT_APP_CONFIG: Partial<Record<string, Record<string, unknown>>> = { ev: { audience: "org" } };

export async function syncPlanApps(organizationId: string): Promise<void> {
  const limits = await getOrgLimits(organizationId);
  const included = limits.includedApps ?? APP_SLUGS;
  await db.transaction(async (tx) => {
    if (included.length) {
      await tx.insert(orgApps).values(included.map((appSlug) => ({ organizationId, appSlug, config: DEFAULT_APP_CONFIG[appSlug] ?? {} }))).onConflictDoNothing();
    }
    const excluded = APP_SLUGS.filter((a) => !included.includes(a));
    if (excluded.length) {
      const orgTeams = tx.select({ id: projects.id }).from(projects).where(eq(projects.organizationId, organizationId));
      await tx.delete(teamApps).where(and(inArray(teamApps.appSlug, excluded), inArray(teamApps.teamId, orgTeams)));
      await tx.delete(orgApps).where(and(eq(orgApps.organizationId, organizationId), inArray(orgApps.appSlug, excluded)));
    }
  });
}

// D13/D124: plan limits on things Better Auth doesn't count itself. Returns an error message when creating one more `kind`
// would exceed the org's plan, else null. (Teams and members are enforced by Better Auth's own maximumTeams/membershipLimit
// hooks.) `tx`: count inside the caller's transaction (registerPlace, registerEquipment).
export type LimitKind = "devices" | "deviceGroups" | "players" | "domains" | "places" | "items" | "dashboards" | "alertRules" | "streams";
const LIMIT_OF: Record<LimitKind, keyof PlanLimits> = {
  devices: "maxDevices",
  deviceGroups: "maxDeviceGroups",
  players: "maxPlayers",
  domains: "maxDomains",
  places: "maxPlaces",
  items: "maxItems",
  dashboards: "maxDashboards",
  alertRules: "maxAlertRules",
  streams: "maxStreams",
};
const LABEL: Record<LimitKind, string> = {
  devices: "devices",
  deviceGroups: "device groups",
  players: "kiosk players",
  domains: "custom domains",
  places: "places",
  items: "inventory items",
  dashboards: "dashboards",
  alertRules: "alert rules",
  streams: "camera streams",
};
type Q = Pick<typeof db, "select">;
const used = async (q: Q, organizationId: string, kind: LimitKind): Promise<number> => {
  const one = async (table: Parameters<ReturnType<Q["select"]>["from"]>[0], where: SQL | undefined) => (await q.select({ n: count() }).from(table).where(where))[0]?.n ?? 0;
  switch (kind) {
    case "devices":
      return one(devices, eq(devices.organization_id, organizationId));
    case "deviceGroups":
      return one(deviceGroups, eq(deviceGroups.organization_id, organizationId));
    case "players":
      return one(players, eq(players.organizationId, organizationId));
    case "domains":
      return one(orgDomains, eq(orgDomains.organizationId, organizationId));
    case "places":
      return one(assets, and(eq(assets.organization_id, organizationId), eq(assets.category, "place")));
    case "items":
      return one(items, eq(items.organizationId, organizationId));
    case "dashboards":
      return one(dashboards, eq(dashboards.organizationId, organizationId));
    case "alertRules":
      return one(alertRules, eq(alertRules.organizationId, organizationId));
    case "streams":
      return one(streams, eq(streams.organizationId, organizationId));
  }
};

export async function checkLimit(organizationId: string, kind: LimitKind, tx?: Q, adding = 1): Promise<string | null> {
  const limits = await getOrgLimits(organizationId);
  const max = limits[LIMIT_OF[kind]] as number;
  if (max < 0) return null;
  const n = await used(tx ?? db, organizationId, kind);
  if (n + adding <= max) return null;
  return `plan "${limits.code}" allows ${max} ${LABEL[kind]} (in use: ${n})`;
}

// Every limit with its use, for the plan page (GET /api/orgs/:org/admin).
export async function limitUsage(organizationId: string): Promise<Record<LimitKind, { max: number; used: number }>> {
  const limits = await getOrgLimits(organizationId);
  const out = {} as Record<LimitKind, { max: number; used: number }>;
  for (const kind of Object.keys(LIMIT_OF) as LimitKind[]) out[kind] = { max: limits[LIMIT_OF[kind]] as number, used: await used(db, organizationId, kind) };
  return out;
}

// Set an org's plan (latest subscription row, or a new one) and resync its installed apps. Used by
// the platform console and org-request approval; a payment provider's webhook will call it too
// (src/billing/providers).
export async function setOrgPlan(orgId: string, planCode: string): Promise<void> {
  const [current] = await db
    .select()
    .from(subscription)
    .where(eq(subscription.referenceId, orgId))
    .orderBy(desc(subscription.createdAt))
    .limit(1);
  if (current) {
    await db.update(subscription).set({ plan: planCode, status: "active", updatedAt: new Date() }).where(eq(subscription.id, current.id));
  } else {
    await db.insert(subscription).values({ plan: planCode, referenceId: orgId, status: "active", periodStart: new Date() });
  }
  await syncPlanApps(orgId);
}
