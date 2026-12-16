// D124 step 2: an organization's email domains. Education and Enterprise always have one -- the requester's own
// (rogerio@example.edu -> example.edu), set when a platform admin approves the request (or by hand in /admin).
//   approved  -- nobody else of that domain, or of a domain under it, creates a workspace or an organization or picks a
//                plan; their account waits for an invitation (/signup and /start say whose domain it is)
//   verified  -- DNS TXT _zc8-verify.{domain} = "zc8-verify={token}" (src/domains/verify.ts): its people also JOIN the
//                organization when they sign in with a confirmed address, with the domain's join role (member, no team;
//                or viewer). An admin removing one is final (access.domain_joins): they aren't added back.
// Public mail domains (gmail.com, outlook.com, ...) can never be claimed. One organization per domain; a domain can't be
// claimed under or over another organization's.
import { and, eq, inArray } from "drizzle-orm";
import { ownerDb as db } from "../db/client";
import { member, organization, user } from "../db/auth/schema";
import { domainJoins, orgEmailDomains } from "../db/access/schema";
import { orgRequests } from "../db/projects/schema";
import { newVerificationToken, verifyDomainTxt } from "../domains/verify";
import { mayAutoJoin } from "./org-access";

// Mailbox providers anyone can get an address at: never an institution's domain.
export const PUBLIC_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "outlook.com.br", "hotmail.com", "hotmail.com.br", "live.com", "msn.com",
  "yahoo.com", "yahoo.com.br", "ymail.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com",
  "pm.me", "gmx.com", "gmx.net", "mail.com", "zoho.com", "yandex.com", "yandex.ru", "uol.com.br", "bol.com.br",
  "terra.com.br", "ig.com.br", "globo.com", "globomail.com", "r7.com", "tutanota.com", "fastmail.com", "hey.com",
]);

const DOMAIN = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const JOIN_ROLES = ["member", "viewer"] as const;
// The plans that are an organization: they always have an email domain.
export const DOMAIN_PLANS = new Set(["education", "enterprise"]);

export const domainOf = (email: string) => email.split("@")[1]?.trim().toLowerCase().replace(/\.$/, "") ?? "";
const covers = (claimed: string, d: string) => d === claimed || d.endsWith(`.${claimed}`);
const overlaps = (a: string, b: string) => covers(a, b) || covers(b, a);

export function normalizeEmailDomain(input: string) {
  return input.trim().toLowerCase().replace(/^.*@/, "").replace(/\.$/, "");
}

// Why this domain can't be claimed (by `forOrg`, or by a new request), or null.
// `ignoreRequests`: approving the very request that asks for it.
export async function domainProblem(domain: string, forOrg?: string, ignoreRequests = false): Promise<string | null> {
  if (!DOMAIN.test(domain)) return "not a valid email domain (e.g. example.edu)";
  if (PUBLIC_MAIL_DOMAINS.has(domain) || [...PUBLIC_MAIL_DOMAINS].some((p) => domain.endsWith(`.${p}`))) return `${domain} is a public mail provider: it can't belong to an organization`;
  const claims = await db.select({ domain: orgEmailDomains.domain, org: orgEmailDomains.organizationId, name: organization.name }).from(orgEmailDomains).innerJoin(organization, eq(organization.id, orgEmailDomains.organizationId));
  const taken = claims.find((c) => c.org !== forOrg && overlaps(c.domain, domain));
  if (taken) return `${taken.domain} belongs to ${taken.name}`;
  const pending = await db.select({ domain: orgRequests.domain }).from(orgRequests).where(eq(orgRequests.status, "pending"));
  if (!forOrg && !ignoreRequests && pending.some((p) => p.domain && overlaps(p.domain, domain))) return `an organization for ${domain} has already been requested`;
  return null;
}

export type DomainClaim = { id: string; orgId: string; orgName: string; orgSlug: string; domain: string; verified: boolean; joinRole: string; personalWorkspaces: boolean };

// The organization whose domain this address is (approved or verified), if any.
export async function claimOf(email: string): Promise<DomainClaim | null> {
  const d = domainOf(email);
  if (!d) return null;
  const rows = await db
    .select({ id: orgEmailDomains.id, orgId: orgEmailDomains.organizationId, orgName: organization.name, orgSlug: organization.slug, domain: orgEmailDomains.domain, verifiedAt: orgEmailDomains.verifiedAt, joinRole: orgEmailDomains.joinRole, personalWorkspaces: orgEmailDomains.personalWorkspaces })
    .from(orgEmailDomains)
    .innerJoin(organization, eq(organization.id, orgEmailDomains.organizationId));
  // the most specific claim (imt.example.edu over example.edu -- only possible within one organization)
  const hit = rows.filter((r) => covers(r.domain, d)).sort((a, b) => b.domain.length - a.domain.length)[0];
  return hit ? { id: hit.id, orgId: hit.orgId, orgName: hit.orgName, orgSlug: hit.orgSlug, domain: hit.domain, verified: !!hit.verifiedAt, joinRole: hit.joinRole, personalWorkspaces: hit.personalWorkspaces } : null;
}

// What someone of a claimed domain is told when they try to create a workspace or an organization.
export const claimedMessage = (c: DomainClaim) => `your address belongs to ${c.orgName}: ask its administrators to invite you${c.verified ? " (or sign in: you join it automatically)" : ""}`;

export async function claimDomain(orgId: string, raw: string, by: string | null) {
  const domain = normalizeEmailDomain(raw);
  const problem = await domainProblem(domain, orgId);
  if (problem) return { error: problem } as const;
  const [row] = await db.insert(orgEmailDomains).values({ organizationId: orgId, domain, verificationToken: newVerificationToken(), createdBy: by }).onConflictDoNothing().returning();
  if (!row) return { error: `${domain} is already this organization's` } as const;
  // D124: customers of this organization with an address of it stop being customers (its people are members: they join
  // when the domain is verified, or are invited)
  const customers = await db.select({ id: member.id, email: user.email }).from(member).innerJoin(user, eq(user.id, member.userId)).where(and(eq(member.organizationId, orgId), eq(member.role, "customer")));
  const gone = customers.filter((c) => covers(domain, domainOf(c.email))).map((c) => c.id);
  if (gone.length) await db.delete(member).where(inArray(member.id, gone));
  return { domain: row };
}

export const orgDomains = (orgId: string) => db.select().from(orgEmailDomains).where(eq(orgEmailDomains.organizationId, orgId)).orderBy(orgEmailDomains.domain);
export const hasDomain = async (orgId: string) => (await db.select({ id: orgEmailDomains.id }).from(orgEmailDomains).where(eq(orgEmailDomains.organizationId, orgId)).limit(1)).length > 0;

// DNS check (force: a platform admin marks it verified). Verified: the people of the domain already here join now.
export async function verifyClaim(orgId: string, id: string, force = false, resolveTxt?: (name: string) => Promise<string[][]>) {
  const [c] = await db.select().from(orgEmailDomains).where(and(eq(orgEmailDomains.id, id), eq(orgEmailDomains.organizationId, orgId)));
  if (!c) return { error: "not found", status: 404 } as const;
  const r = force ? ({ ok: true } as const) : await verifyDomainTxt(c.domain, c.verificationToken, resolveTxt);
  if (!r.ok) {
    await db.update(orgEmailDomains).set({ lastCheckError: r.error }).where(eq(orgEmailDomains.id, id));
    return { error: r.error, status: 409 } as const;
  }
  await db.update(orgEmailDomains).set({ verifiedAt: new Date(), lastCheckError: null }).where(eq(orgEmailDomains.id, id));
  const people = await db.select({ id: user.id, email: user.email }).from(user).where(and(eq(user.emailVerified, true), inArray(user.role, ["user"])));
  let joined = 0;
  for (const p of people) if (covers(c.domain, domainOf(p.email)) && (await joinByDomain(p.id))) joined++;
  return { verified: true, joined } as const;
}

// At sign-in (session.create.after): a confirmed address of a verified domain joins its organization once.
export async function joinByDomain(userId: string): Promise<boolean> {
  const [u] = await db.select({ email: user.email, verified: user.emailVerified, role: user.role }).from(user).where(eq(user.id, userId));
  if (!u?.verified || u.role === "admin") return false; // platform admins are never members by domain
  const c = await claimOf(u.email);
  if (!c?.verified) return false;
  const [already] = await db.select({ at: domainJoins.joinedAt }).from(domainJoins).where(and(eq(domainJoins.organizationId, c.orgId), eq(domainJoins.userId, userId)));
  if (already) return false; // joined once; if they aren't a member now, an admin removed them
  const [m] = await db.select({ id: member.id }).from(member).where(and(eq(member.organizationId, c.orgId), eq(member.userId, userId)));
  if (m) {
    await db.insert(domainJoins).values({ organizationId: c.orgId, userId }).onConflictDoNothing();
    return false;
  }
  // D124 step 6: blocked people never join; with the org's join rule "listed", only the listed addresses do
  if (!(await mayAutoJoin(c.orgId, { userId, email: u.email }))) return false;
  await db.insert(domainJoins).values({ organizationId: c.orgId, userId }).onConflictDoNothing();
  await db.insert(member).values({ organizationId: c.orgId, userId, role: c.joinRole });
  console.log(`[domains] ${u.email} joined ${c.orgSlug} as ${c.joinRole} (${c.domain})`);
  void import("../sites/agent").then((x) => x.pushOrgSites(c.orgId)).catch(() => {});
  return true;
}
