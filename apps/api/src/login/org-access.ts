// D124 step 6: who may be in an organization (or workspace), decided by its owners/admins.
//   blocked  -- an account and/or an address kept out. Every way in refuses it: invitations (Better Auth
//               beforeCreateInvitation / beforeAddMember), domain join (src/login/email-domains.ts), SSO auto-join
//               (src/login/policy.ts), group mapping (src/login/groups.ts), customers, an owner set by a platform admin.
//               Blocking ends a current membership (and its team memberships) at once; the account and its history stay.
//               Owners can't be blocked (an owner leaves by losing the role first), nor can you block yourself.
//   join rule -- who joins AUTOMATICALLY (domain join, SSO auto-join): "anyone" of the verified domains (default) or only
//               the "listed" addresses. Invitations and group mappings are explicit choices: they don't need the list.
import { and, eq, inArray, or } from "drizzle-orm";
import { ownerDb as db } from "../db/client";
import { invitation, member, team, teamMember, user } from "../db/auth/schema";
import { orgBlocks, orgJoin } from "../db/access/schema";

const norm = (email: string) => email.trim().toLowerCase();

// Is this person (account and/or address) kept out of the org?
export async function isBlocked(orgId: string, who: { userId?: string | null; email?: string | null }): Promise<boolean> {
  const conds = [];
  if (who.userId) conds.push(eq(orgBlocks.userId, who.userId));
  if (who.email) conds.push(eq(orgBlocks.email, norm(who.email)));
  if (!conds.length) return false;
  const [b] = await db.select({ id: orgBlocks.id }).from(orgBlocks).where(and(eq(orgBlocks.organizationId, orgId), or(...conds))).limit(1);
  return !!b;
}

export const BLOCKED_MESSAGE = "this person can't join this organization";

export async function joinRule(orgId: string) {
  const [r] = await db.select().from(orgJoin).where(eq(orgJoin.organizationId, orgId));
  return { rule: r?.rule ?? "anyone", allow: r?.allow ?? [] };
}

// May this address join automatically (domain join, SSO auto-join)?
export async function mayAutoJoin(orgId: string, who: { userId: string; email: string }): Promise<boolean> {
  if (await isBlocked(orgId, who)) return false;
  const r = await joinRule(orgId);
  return r.rule === "anyone" || r.allow.includes(norm(who.email));
}

export async function setJoinRule(orgId: string, rule: "anyone" | "listed", allow: string[]) {
  const list = [...new Set(allow.map(norm).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)))].sort();
  await db
    .insert(orgJoin)
    .values({ organizationId: orgId, rule, allow: list })
    .onConflictDoUpdate({ target: orgJoin.organizationId, set: { rule, allow: list, updatedAt: new Date() } });
  return { rule, allow: list };
}

// Keep someone out: by address (and their account, if there is one). A current membership ends now.
export async function blockPerson(orgId: string, rawEmail: string, reason: string | null, by: string) {
  const email = norm(rawEmail);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: "not an email address", status: 400 } as const;
  const [u] = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
  if (u?.id === by) return { error: "you can't block yourself", status: 409 } as const;
  const [m] = u ? await db.select({ id: member.id, role: member.role }).from(member).where(and(eq(member.organizationId, orgId), eq(member.userId, u.id))) : [];
  if (m?.role === "owner") return { error: "an owner can't be blocked: change their role first", status: 409 } as const;
  const [row] = await db
    .insert(orgBlocks)
    .values({ organizationId: orgId, userId: u?.id ?? null, email, reason: reason?.trim() || null, createdBy: by })
    .onConflictDoUpdate({ target: [orgBlocks.organizationId, orgBlocks.email], set: { userId: u?.id ?? null, reason: reason?.trim() || null } })
    .returning();
  let removed = false;
  if (u && m) {
    const teams = db.select({ id: team.id }).from(team).where(eq(team.organizationId, orgId));
    await db.delete(teamMember).where(and(eq(teamMember.userId, u.id), inArray(teamMember.teamId, teams)));
    await db.delete(member).where(eq(member.id, m.id));
    removed = true;
  }
  await db.update(invitation).set({ status: "canceled" }).where(and(eq(invitation.organizationId, orgId), eq(invitation.email, email), eq(invitation.status, "pending")));
  console.warn(`[access] ${email} blocked from org ${orgId}${removed ? " (membership ended)" : ""}`);
  return { block: row!, removed } as const;
}

export async function unblock(orgId: string, id: string) {
  const r = await db.delete(orgBlocks).where(and(eq(orgBlocks.id, id), eq(orgBlocks.organizationId, orgId))).returning({ id: orgBlocks.id });
  return r.length > 0;
}

export const listBlocks = (orgId: string) =>
  db
    .select({ id: orgBlocks.id, email: orgBlocks.email, userId: orgBlocks.userId, name: user.name, reason: orgBlocks.reason, createdAt: orgBlocks.createdAt })
    .from(orgBlocks)
    .leftJoin(user, eq(user.id, orgBlocks.userId))
    .where(eq(orgBlocks.organizationId, orgId))
    .orderBy(orgBlocks.email);
