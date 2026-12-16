// D118: identity-provider groups -> organizations, teams and roles, applied at every SSO sign-in (src/lib/auth.ts
// provisionUser). A mapping belongs to the org whose provider signs people in (the "source": the enterprise account's home org) and points at
// that org or at another org of the same enterprise account. Entra sends the groups as object ids in the ID token's
// "groups" claim once IT turns it on (app registration > Token configuration > Add groups claim).
//
// What a mapping adds it records (access.sso_managed_members), so leaving the group removes exactly that -- never a
// membership someone added by hand, never an owner. No groups claim at all (not configured, or Entra's "overage" when a
// person has more than ~200 groups) changes nothing: absence isn't "no groups".
import { and, eq, inArray, isNull } from "drizzle-orm";
import { ownerDb as db } from "../db/client";
import { member, teamMember } from "../db/auth/schema";
import { enterpriseOrgs, enterpriseAccounts, ssoGroupMappings, ssoManagedMembers, userIdpGroups } from "../db/access/schema";
import { isBlocked } from "./org-access";

type Tokens = { idToken?: string } | undefined;

function claims(jwt: string | undefined): Record<string, unknown> | null {
  const part = jwt?.split(".")[1];
  if (!part) return null;
  try {
    return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

// The person's groups as the provider stated them; null = not stated (leave memberships alone).
export function groupsOf(userInfo: Record<string, unknown>, token: Tokens): string[] | null {
  const fromInfo = userInfo.groups;
  if (Array.isArray(fromInfo)) return fromInfo.map(String);
  const c = claims(token?.idToken);
  if (Array.isArray(c?.groups)) return (c!.groups as unknown[]).map(String);
  if (c && typeof c._claim_names === "object" && c._claim_names && "groups" in (c._claim_names as object)) {
    console.warn("[login] the identity provider sent a groups overage (too many groups): group mappings skipped for this sign-in");
  }
  return null;
}

// Orgs a mapping of this source org may point at: itself, and -- when it is an enterprise account's home org -- every org
// of that account.
export async function mappingTargets(sourceOrgId: string): Promise<string[]> {
  const [acct] = await db.select({ id: enterpriseAccounts.id }).from(enterpriseAccounts).where(eq(enterpriseAccounts.homeOrgId, sourceOrgId));
  if (!acct) return [sourceOrgId];
  const orgs = await db.select({ id: enterpriseOrgs.organizationId }).from(enterpriseOrgs).where(eq(enterpriseOrgs.accountId, acct.id));
  return [...new Set([sourceOrgId, ...orgs.map((o) => o.id)])];
}

const RANK: Record<string, number> = { member: 1, admin: 2, owner: 3 };

export async function applyGroupMappings(user: { id: string; email?: string }, provider: { organizationId?: string | null }, userInfo: Record<string, unknown>, token: Tokens) {
  const source = provider.organizationId;
  if (!source) return;
  const groups = groupsOf(userInfo, token);
  if (!groups) return;
  // D119: kept for organization links whose audience is a group
  await db
    .insert(userIdpGroups)
    .values({ userId: user.id, sourceOrgId: source, groups })
    .onConflictDoUpdate({ target: [userIdpGroups.userId, userIdpGroups.sourceOrgId], set: { groups, seenAt: new Date() } });
  const maps = await db.select().from(ssoGroupMappings).where(eq(ssoGroupMappings.sourceOrgId, source));
  if (!maps.length) return;
  const targets = new Set(await mappingTargets(source));
  const want = maps.filter((m) => groups.includes(m.groupId) && targets.has(m.targetOrgId));

  for (const m of want) {
    if (await isBlocked(m.targetOrgId, { userId: user.id, email: user.email })) continue; // D124 step 6
    // org membership: add, or raise member -> admin; never lower anyone
    const [cur] = await db.select().from(member).where(and(eq(member.organizationId, m.targetOrgId), eq(member.userId, user.id)));
    if (!cur) await db.insert(member).values({ organizationId: m.targetOrgId, userId: user.id, role: m.role }).onConflictDoNothing();
    else if ((RANK[cur.role] ?? 0) < (RANK[m.role] ?? 0)) await db.update(member).set({ role: m.role }).where(eq(member.id, cur.id));
    if (!cur) await db.insert(ssoManagedMembers).values({ userId: user.id, organizationId: m.targetOrgId, teamId: null, mappingId: m.id }).onConflictDoNothing();
    if (m.teamId) {
      const [tm] = await db.select().from(teamMember).where(and(eq(teamMember.teamId, m.teamId), eq(teamMember.userId, user.id)));
      if (!tm) {
        await db.insert(teamMember).values({ teamId: m.teamId, userId: user.id, role: m.teamRole }).onConflictDoNothing();
        await db.insert(ssoManagedMembers).values({ userId: user.id, organizationId: m.targetOrgId, teamId: m.teamId, mappingId: m.id }).onConflictDoNothing();
      } else if (m.teamRole === "lead" && tm.role !== "lead") await db.update(teamMember).set({ role: "lead" }).where(eq(teamMember.id, tm.id));
    }
  }

  // What a mapping added for a group the person has left goes -- unless another of their groups still grants it.
  const wantIds = new Set(want.map((m) => m.id));
  const managed = await db.select().from(ssoManagedMembers).where(and(eq(ssoManagedMembers.userId, user.id), inArray(ssoManagedMembers.mappingId, maps.map((m) => m.id))));
  for (const row of managed) {
    if (wantIds.has(row.mappingId)) continue;
    const stillGranted = want.some((m) => m.targetOrgId === row.organizationId && (row.teamId ? m.teamId === row.teamId : true));
    if (!stillGranted) {
      if (row.teamId) await db.delete(teamMember).where(and(eq(teamMember.teamId, row.teamId), eq(teamMember.userId, user.id)));
      else await db.delete(member).where(and(eq(member.organizationId, row.organizationId), eq(member.userId, user.id), inArray(member.role, ["member", "admin"])));
    }
    await db
      .delete(ssoManagedMembers)
      .where(and(eq(ssoManagedMembers.userId, user.id), eq(ssoManagedMembers.mappingId, row.mappingId), eq(ssoManagedMembers.organizationId, row.organizationId), row.teamId ? eq(ssoManagedMembers.teamId, row.teamId) : isNull(ssoManagedMembers.teamId)));
  }
}
