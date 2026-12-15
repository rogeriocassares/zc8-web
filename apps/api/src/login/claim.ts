// D118 domain claim: once an org has verified an email domain and requires SSO (on a plan with SSO), every sign-in of
// that domain goes through that org's own provider -- a password, "Continue with Google" or another provider can't open a
// session for an @domain account. Enforced where every sign-in ends: Better Auth's session.create.before
// (src/lib/auth.ts). Exempt, so a misconfigured provider can't lock anyone out of fixing it: platform admins and the
// claiming org's owners (as D61's "SSO required").
import { APIError } from "better-auth/api";
import { and, eq } from "drizzle-orm";
import { ownerDb as db } from "../db/client";
import { member, organization, ssoProvider, user } from "../db/auth/schema";
import { getOrgLimits } from "../billing/limits";
import { orgLogin } from "./policy";

export type Claim = { orgId: string; orgName: string; providerIds: string[] };

const domainOf = (email: string) => email.split("@")[1]?.trim().toLowerCase() ?? "";
const covers = (list: string, d: string) =>
  list
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)
    .some((x) => d === x || d.endsWith(`.${x}`));

// The org that claims this email's domain, if any (ownerDb: providers of every org -- whose domain is it).
export async function claimFor(email: string): Promise<Claim | null> {
  const d = domainOf(email);
  if (!d) return null;
  const rows = await db.select({ providerId: ssoProvider.providerId, domain: ssoProvider.domain, org: ssoProvider.organizationId }).from(ssoProvider).where(eq(ssoProvider.domainVerified, true));
  const hits = rows.filter((r) => r.org && covers(r.domain, d));
  if (!hits.length) return null;
  const orgId = hits[0]!.org!;
  const { policy } = await orgLogin(orgId);
  if (!policy.requireSso || !(await getOrgLimits(orgId)).sso) return null;
  const [o] = await db.select({ name: organization.name }).from(organization).where(eq(organization.id, orgId));
  return { orgId, orgName: o?.name ?? "", providerIds: hits.filter((h) => h.org === orgId).map((h) => h.providerId) };
}

export const CLAIM_CODE = "ORGANIZATION_SIGN_IN_REQUIRED";

// Throws when this session would let a claimed account in some other way than its org's provider.
export async function enforceDomainClaim(userId: string, path: string | undefined, providerParam: string | undefined) {
  const [u] = await db.select({ email: user.email, role: user.role }).from(user).where(eq(user.id, userId));
  if (!u || u.role === "admin") return;
  const claim = await claimFor(u.email);
  if (!claim) return;
  if (path?.startsWith("/sso/callback") && providerParam && claim.providerIds.includes(providerParam)) return;
  const [owner] = await db.select({ id: member.id }).from(member).where(and(eq(member.organizationId, claim.orgId), eq(member.userId, userId), eq(member.role, "owner")));
  if (owner) return;
  throw new APIError("FORBIDDEN", { code: CLAIM_CODE, message: `${domainOf(u.email)} accounts sign in with ${claim.orgName}'s organization sign-in` });
}
