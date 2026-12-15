// D119: organization links -- an org shares its own data with another org or an enterprise account. Same install: a link
// is a permission. The linked org appears in the person's context (getMeContext, marked `link`) with only the linked
// apps; resolveAccess (src/access/guard.ts) lets a viewer only read, an operator also command devices, an editor act as
// a member; every request through a link is logged for the owner (throttled); personal sensor types are hidden unless
// the owner included them. Cross-org tables: ownerDb.
import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { APP_CATALOG, type AppSlug, type EffectiveRole, type MeContext } from "@zc8/types";
import { ownerDb as db } from "../db/client";
import { member, organization } from "../db/auth/schema";
import { orgApps } from "../db/projects/schema";
import { enterpriseAccounts, enterpriseOrgs, orgLinkAccess, orgLinkPeople, orgLinks, userIdpGroups, type LinkRole } from "../db/access/schema";
import vocabulary from "../registry/sensor-vocabulary.json";

export type LinkInfo = { id: string; role: LinkRole; includePersonal: boolean; ownerName: string };

// D89's personal sensor types (people counting, occupancy, positions...): out of a link unless the owner included them.
export const PERSONAL_TYPES: ReadonlySet<string> = new Set(Object.entries(vocabulary as Record<string, { personal?: boolean }>).filter(([, v]) => v.personal).map(([k]) => k));
export const hiddenTypes = (link: { includePersonal: boolean } | undefined) => (link && !link.includePersonal ? PERSONAL_TYPES : null);

const APP_ROLE: Record<LinkRole, EffectiveRole> = { viewer: "viewer", operator: "operator", editor: "manager" };
const live = () => or(isNull(orgLinks.endsAt), gt(orgLinks.endsAt, new Date()));

// The orgs shared with this person (not the ones they're already a member of), as context entries.
export async function linkedOrgs(userId: string, memberOrgIds: string[]): Promise<MeContext["orgs"]> {
  const links = await db.select().from(orgLinks).where(and(eq(orgLinks.status, "active"), live()));
  if (!links.length) return [];
  const myOrgs = new Set(memberOrgIds);
  const accountIds = [...new Set(links.map((l) => l.granteeAccountId).filter((x): x is string => !!x))];
  const accountOrgs = accountIds.length ? await db.select().from(enterpriseOrgs).where(inArray(enterpriseOrgs.accountId, accountIds)) : [];
  const homes = accountIds.length ? await db.select({ id: enterpriseAccounts.id, home: enterpriseAccounts.homeOrgId }).from(enterpriseAccounts).where(inArray(enterpriseAccounts.id, accountIds)) : [];
  const named = new Set((await db.select({ linkId: orgLinkPeople.linkId }).from(orgLinkPeople).where(eq(orgLinkPeople.userId, userId))).map((r) => r.linkId));
  const myGroups = await db.select().from(userIdpGroups).where(eq(userIdpGroups.userId, userId));

  const mine = links.filter((l) => {
    if (myOrgs.has(l.ownerOrgId)) return false; // a member already sees it as a member
    const granteeOrgs = l.granteeOrgId ? [l.granteeOrgId] : accountOrgs.filter((a) => a.accountId === l.granteeAccountId).map((a) => a.organizationId);
    if (l.audience === "members") return granteeOrgs.some((o) => myOrgs.has(o));
    if (l.audience === "people") return named.has(l.id) && granteeOrgs.some((o) => myOrgs.has(o));
    // group: as stated by the grantee's provider (the org itself, or the account's home org)
    const source = l.granteeOrgId ?? homes.find((h) => h.id === l.granteeAccountId)?.home;
    return !!l.audienceGroup && myGroups.some((g) => g.sourceOrgId === source && g.groups.includes(l.audienceGroup!));
  });
  if (!mine.length) return [];
  const owners = [...new Set(mine.map((l) => l.ownerOrgId))];
  const [orgs, installed] = await Promise.all([
    db.select({ id: organization.id, slug: organization.slug, name: organization.name }).from(organization).where(inArray(organization.id, owners)),
    db.select().from(orgApps).where(inArray(orgApps.organizationId, owners)),
  ]);
  // One entry per owner org: the widest of the person's links to it.
  const rank: Record<LinkRole, number> = { viewer: 0, operator: 1, editor: 2 };
  return owners.flatMap((ownerId) => {
    const org = orgs.find((o) => o.id === ownerId);
    if (!org) return [];
    const ls = mine.filter((l) => l.ownerOrgId === ownerId);
    const best = ls.reduce((a, b) => (rank[b.role] > rank[a.role] ? b : a));
    const has = new Set(installed.filter((r) => r.organizationId === ownerId).map((r) => r.appSlug));
    const apps = [...new Set(ls.flatMap((l) => l.apps))].filter((a): a is AppSlug => a in APP_CATALOG && APP_CATALOG[a as AppSlug].scope === "org" && has.has(a));
    return [
      {
        id: org.id,
        slug: org.slug,
        name: org.name,
        role: "link",
        installed: apps,
        apps,
        roles: Object.fromEntries(apps.map((a) => [a, APP_ROLE[best.role]])),
        teams: [],
        link: { id: best.id, role: best.role, includePersonal: ls.every((l) => l.includePersonal), ownerName: org.name },
      },
    ];
  });
}

// What a request may do through a link: viewers read; operators also command devices; editors act as a member.
const COMMAND_PATH = /\/(commands|rotation|settings\/apply|command-jobs\/[^/]+\/cancel|downlink-port)(\/|$|\?)/;
export function linkWriteRefused(role: LinkRole, method: string, path: string): string | null {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return null;
  if (role === "editor") return null;
  if (role === "operator" && COMMAND_PATH.test(path)) return null;
  return role === "operator" ? "this shared access may read and command devices, not change anything else" : "this shared access is read-only";
}

// The owner's access log: one row per person, link, method and path per minute (not every poll).
const seen = new Map<string, number>();
export async function logLinkAccess(linkId: string, userId: string, method: string, path: string) {
  const key = `${linkId}|${userId}|${method}|${path}`;
  const now = Date.now();
  if ((seen.get(key) ?? 0) > now - 60_000) return;
  seen.set(key, now);
  if (seen.size > 5000) for (const [k, t] of seen) if (t < now - 60_000) seen.delete(k);
  await db.insert(orgLinkAccess).values({ linkId, userId, method, path: path.slice(0, 300) }).catch((e) => console.warn("[links] access log:", (e as Error).message));
}

// Who is a member of this org (for the grantee side's checks).
export async function isMember(userId: string, orgId: string) {
  const [m] = await db.select({ id: member.id }).from(member).where(and(eq(member.organizationId, orgId), eq(member.userId, userId)));
  return !!m;
}
