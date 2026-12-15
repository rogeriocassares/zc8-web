// D120, at a site: sign-in through the managing platform. The platform's configuration (POST /api/site/apply,
// src/routes/site-local.ts) brings its issuer and the public OIDC client it made for this site, plus the people of
// the site's org with the platform's ids and roles. Better Auth's generic OAuth (src/lib/auth.ts) signs them in;
// sign-up through it is off, so only people the platform sent get in, under the same user id as there.
//
// Every sign-in that does NOT come through the platform (a password, /setup, ...) is a break-glass use: recorded
// here, collected by the zc-agent (GET /api/site/break-glass) and reported to the platform, which alerts on it.
import { APIError } from "better-auth/api";
import { and, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { ownerDb as db } from "../db/client";
import { member, organization, session, user } from "../db/auth/schema";
import { breakGlass, centralPeople } from "../db/sites/schema";
import { setting } from "../settings/store";
import { CENTRAL_PROVIDER_ID, SITE_ROLE_CLAIM } from "./sign-in";

export type CentralPerson = { id: string; email: string; name: string; emailVerified: boolean; role: string };

// Is this install a site that signs in through its platform? (settings written by the apply; read at start)
export function centralSignIn(): { issuer: string; clientId: string; name: string } | null {
  const issuer = setting("sites.centralIssuer")?.trim();
  const clientId = setting("sites.centralClientId")?.trim();
  if (!issuer || !clientId) return null;
  return { issuer: issuer.replace(/\/$/, ""), clientId, name: setting("sites.centralName")?.trim() || "zc8" };
}

// The role claim of the ID token being processed, by email, for the session hook of the same callback request.
const pending = new Map<string, { org: string; role: string | null; at: number }>();
export function noteCentralClaims(profile: Record<string, unknown>) {
  const email = String(profile.email ?? "").toLowerCase();
  const c = profile[SITE_ROLE_CLAIM] as { org?: unknown; role?: unknown } | undefined;
  for (const [k, v] of pending) if (Date.now() - v.at > 5 * 60_000) pending.delete(k);
  if (email && c && typeof c.org === "string") pending.set(email, { org: c.org, role: typeof c.role === "string" ? c.role : null, at: Date.now() });
}

// Better Auth 1.7: generic OAuth providers sign in as social providers, back on the core /callback/:id.
export const isCentralCallback = (path: string | undefined, providerId: string | undefined) => !!path && path.startsWith("/callback") && providerId === CENTRAL_PROVIDER_ID;

// session.create.before on a site: a platform sign-in needs a role in the site's org (applied now -- the platform's
// latest word); any other sign-in is recorded as break-glass.
export async function onSiteSession(userId: string, path: string | undefined, providerId: string | undefined, ip: string | null) {
  if (!centralSignIn()) return;
  const [u] = await db.select({ email: user.email }).from(user).where(eq(user.id, userId));
  if (!u) return;
  if (!isCentralCallback(path, providerId)) {
    await db.insert(breakGlass).values({ userId, email: u.email, ip });
    console.warn(`[site] break-glass sign-in: ${u.email} (${path ?? "?"}) -- reported to the platform`);
    return;
  }
  const claim = pending.get(u.email.toLowerCase());
  pending.delete(u.email.toLowerCase());
  if (!claim?.role) throw new APIError("FORBIDDEN", { code: "NOT_A_SITE_MEMBER", message: "your account has no role in this site's organization on the platform" });
  const [o] = await db.select({ id: organization.id }).from(organization).where(eq(organization.id, claim.org));
  if (!o) throw new APIError("FORBIDDEN", { code: "SITE_NOT_CONFIGURED", message: "this site hasn't received its organization from the platform yet" });
  await db.insert(member).values({ organizationId: o.id, userId, role: claim.role }).onConflictDoUpdate({ target: [member.organizationId, member.userId], set: { role: claim.role } });
  await db.insert(centralPeople).values({ userId, organizationId: o.id, role: claim.role }).onConflictDoUpdate({ target: centralPeople.userId, set: { organizationId: o.id, role: claim.role, syncedAt: new Date() } });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// The platform's people of this org: accounts (same ids) and memberships made or updated; people it no longer sends
// lose their membership here and their sessions end (their account and history stay). Local accounts are untouched.
export async function applyCentralPeople(tx: Tx, orgId: string, people: CentralPerson[], skipped: string[]) {
  const kept: string[] = [];
  for (const p of people) {
    const email = p.email.trim().toLowerCase();
    const [byId] = await tx.select({ id: user.id, email: user.email }).from(user).where(eq(user.id, p.id));
    const [byEmail] = await tx.select({ id: user.id }).from(user).where(eq(user.email, email));
    if (byEmail && byEmail.id !== p.id) {
      skipped.push(`${email}: a local account here has that address`);
      continue;
    }
    if (!byId) await tx.insert(user).values({ id: p.id, email, name: p.name, emailVerified: p.emailVerified, role: "user" });
    else await tx.update(user).set({ email, name: p.name, emailVerified: p.emailVerified, updatedAt: new Date() }).where(eq(user.id, p.id));
    await tx.insert(member).values({ organizationId: orgId, userId: p.id, role: p.role }).onConflictDoUpdate({ target: [member.organizationId, member.userId], set: { role: p.role } });
    await tx.insert(centralPeople).values({ userId: p.id, organizationId: orgId, role: p.role }).onConflictDoUpdate({ target: centralPeople.userId, set: { organizationId: orgId, role: p.role, syncedAt: new Date() } });
    kept.push(p.id);
  }
  const gone = await tx
    .select({ userId: centralPeople.userId })
    .from(centralPeople)
    .where(and(eq(centralPeople.organizationId, orgId), kept.length ? notInArray(centralPeople.userId, kept) : undefined));
  const ids = gone.map((g) => g.userId);
  if (ids.length) {
    await tx.delete(member).where(and(eq(member.organizationId, orgId), inArray(member.userId, ids)));
    await tx.delete(session).where(inArray(session.userId, ids));
    await tx.delete(centralPeople).where(inArray(centralPeople.userId, ids));
  }
  return { people: kept.length, removed: ids.length };
}

// For the zc-agent: local sign-ins not yet reported (marked reported as they are handed over).
export async function takeBreakGlass() {
  return db.update(breakGlass).set({ reportedAt: new Date() }).where(isNull(breakGlass.reportedAt)).returning({ email: breakGlass.email, at: breakGlass.at, ip: breakGlass.ip });
}
