// D123: sign-up by plan. A person picks a plan on /signup (or arrives with ?plan=); it is kept on the account
// (user.signup_plan) -- for Google, carried through the OAuth state (additionalData) and read in user.create.before.
// What happens next depends on the plan's kind:
//   free     -> the personal Free workspace, made with the account (src/lib/auth.ts user.create.after)
//   checkout -> (Pro with Stripe on) /start asks for the organization's name; it is made on Free with the person as
//               owner and they go to its Plan tab to pay; it stays Free if they don't
//   request  -> (Education, Enterprise, Pro without Stripe) /start's organization request, filed with that plan,
//               approved by a platform admin
// No plan (invited, joined through SSO or a domain, made by /setup): no workspace -- /start offers one ("Create my
// workspace") while the person owns no personal workspace. The plan is cleared once acted on.
import { and, eq } from "drizzle-orm";
import { RESERVED_ORG_SLUGS } from "@zc8/types";
import { ownerDb as db } from "../db/client";
import { member, organization, user } from "../db/auth/schema";
import { plans, subscription } from "../db/billing/schema";
import { orgRequests } from "../db/projects/schema";
import { ownerCapReached, syncPlanApps } from "../billing/limits";
import { stripeEnabled } from "../billing/providers/stripe";
import { slugify } from "../lib/slug";
import { createPersonalWorkspace } from "./workspace";
import { claimOf, claimedMessage } from "./email-domains";

export type PlanKind = "free" | "checkout" | "request";

export type PublicPlan = {
  code: string;
  name: string;
  kind: PlanKind;
  priceMonthlyCents: number | null;
  maxDevices: number;
  maxMembers: number;
  maxTeams: number;
  sso: boolean;
  whiteLabel: boolean;
};

const kindOf = (p: { code: string; selfService: boolean; stripePriceId: string | null }): PlanKind =>
  p.code === "free" ? "free" : p.selfService && p.stripePriceId && stripeEnabled() ? "checkout" : "request";

// What /signup shows: the active plans, cheapest first, each with what choosing it does.
export async function publicPlans(): Promise<PublicPlan[]> {
  const rows = await db.select().from(plans).where(eq(plans.isActive, true));
  return rows
    .map((p) => ({
      code: p.code,
      name: p.name,
      kind: kindOf(p),
      priceMonthlyCents: p.priceMonthlyCents,
      maxDevices: p.maxDevices,
      maxMembers: p.maxMembers,
      maxTeams: p.maxTeams,
      sso: p.sso,
      whiteLabel: p.whiteLabel,
    }))
    .sort((a, b) => (a.code === "free" ? -1 : b.code === "free" ? 1 : (a.priceMonthlyCents ?? Infinity) - (b.priceMonthlyCents ?? Infinity)));
}

// A plan code someone sent (form field, OAuth state): an active plan's code, else null.
export async function validSignupPlan(raw: unknown): Promise<string | null> {
  if (typeof raw !== "string" || !/^[a-z0-9_-]{1,40}$/.test(raw)) return null;
  const [p] = await db.select({ code: plans.code }).from(plans).where(and(eq(plans.code, raw), eq(plans.isActive, true)));
  return p?.code ?? null;
}

async function ownsPersonalWorkspace(userId: string) {
  const owned = await db
    .select({ metadata: organization.metadata })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.userId, userId), eq(member.role, "owner")));
  return owned.some((o) => (o.metadata ?? "").includes('"personal"'));
}

export const clearSignupPlan = (userId: string) => db.update(user).set({ signupPlan: null }).where(eq(user.id, userId));

// GET /api/me/onboarding: what /start offers this person.
export async function onboarding(userId: string) {
  const [u] = await db.select({ plan: user.signupPlan, role: user.role, email: user.email }).from(user).where(eq(user.id, userId));
  // D124: an address of an organization's domain creates nothing -- it belongs there
  const claim = u ? await claimOf(u.email) : null;
  // ...except their own personal Free workspace, when they ask for it and the organization allows it
  if (claim) {
    const canCreateWorkspace = claim.personalWorkspaces && u?.role !== "admin" && !(await ownsPersonalWorkspace(userId)) && !(await ownerCapReached(userId, "free"));
    return { plan: null, canCreateWorkspace, domainOrg: { name: claim.orgName, slug: claim.orgSlug, verified: claim.verified } };
  }
  const all = await publicPlans();
  const chosen = u?.plan ? (all.find((p) => p.code === u.plan) ?? null) : null;
  const hasWorkspace = await ownsPersonalWorkspace(userId);
  const freeCap = await ownerCapReached(userId, "free");
  return {
    // a paid or approved plan still to act on (Free is done at sign-up)
    plan: chosen && chosen.kind !== "free" ? chosen : null,
    // "Create my workspace": a person who owns none yet (and isn't over the Free cap); not the platform's own accounts
    canCreateWorkspace: u?.role !== "admin" && !hasWorkspace && !freeCap,
    domainOrg: null,
  };
}

// POST /api/me/workspace
export async function createWorkspaceFor(u: { id: string; name: string; email: string }) {
  const claim = await claimOf(u.email);
  if (claim && !claim.personalWorkspaces) return { error: `${claim.orgName} doesn't allow personal workspaces for its people`, status: 409 } as const;
  if (await ownsPersonalWorkspace(u.id)) return { error: "you already have a personal workspace", status: 409 } as const;
  const cap = await ownerCapReached(u.id, "free");
  if (cap) return { error: cap, status: 409 } as const;
  const made = await createPersonalWorkspace(u);
  if (!made) return { error: "personal workspaces are off on this installation", status: 409 } as const;
  await clearSignupPlan(u.id);
  return made;
}

// POST /api/me/onboarding/org -- a checkout plan's organization: made on Free, the person its owner; the web then
// opens its Plan tab to pay (the subscription becomes the plan when Stripe confirms it).
export async function createOrgForCheckout(userId: string, name: string, rawSlug: string | undefined) {
  const [u] = await db.select({ plan: user.signupPlan, emailVerified: user.emailVerified, email: user.email }).from(user).where(eq(user.id, userId));
  if (!u?.emailVerified) return { error: "confirm your email first", status: 403 } as const;
  const claim = await claimOf(u.email);
  if (claim) return { error: claimedMessage(claim), status: 409 } as const;
  const chosen = (await publicPlans()).find((p) => p.code === u.plan);
  if (!chosen || chosen.kind !== "checkout") return { error: "this plan isn't sold by checkout here -- request the organization instead", status: 409 } as const;
  const cap = await ownerCapReached(userId, chosen.code);
  if (cap) return { error: cap, status: 409 } as const;
  const slug = slugify(rawSlug || name);
  if (slug.length < 2 || RESERVED_ORG_SLUGS.has(slug)) return { error: "pick another address", status: 400 } as const;
  const [taken] = await db.select({ id: organization.id }).from(organization).where(eq(organization.slug, slug));
  const [asked] = await db.select({ id: orgRequests.id }).from(orgRequests).where(and(eq(orgRequests.slug, slug), eq(orgRequests.status, "pending")));
  if (taken || asked) return { error: "this address is taken", status: 409 } as const;
  const id = Bun.randomUUIDv7();
  await db.transaction(async (tx) => {
    await tx.insert(organization).values({ id, name: name.trim(), slug, createdAt: new Date() });
    await tx.insert(member).values({ organizationId: id, userId, role: "owner" });
    await tx.insert(subscription).values({ plan: "free", referenceId: id, status: "active", periodStart: new Date() });
  });
  await syncPlanApps(id);
  await clearSignupPlan(userId);
  return { id, slug, plan: chosen.code };
}
