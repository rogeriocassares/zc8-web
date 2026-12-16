// D124 step 4: an Enterprise organization's customers -- people who use only the apps it opens to customers (EV charging
// first: charge, their sessions and cards, their month), never its data, people, teams or live data (nats-auth refuses
// them). Not a member seat: their own limit (plan max_customers; 0 = the plan has none). A customer's address is never
// of the organization's own email domains -- those people are members (src/login/email-domains.ts).
//   GET    /api/orgs/:org/customers                     customers + pending customer invitations + the limit
//   POST   /api/orgs/:org/customers                     { email }  a confirmed account becomes a customer now; else invited
//   DELETE /api/orgs/:org/customers/:userId             no longer a customer (their sessions/cards history stays)
//   DELETE /api/orgs/:org/customers/invitations/:id     cancel an invitation
import { Elysia, t } from "elysia";
import { and, count, eq } from "drizzle-orm";
import { ownerDb as db } from "../db/client";
import { invitation, member, user } from "../db/auth/schema";
import { orgEmailDomains } from "../db/access/schema";
import { requireOrgAdmin } from "../access/org-admin";
import { getOrgLimits } from "../billing/limits";
import { domainOf } from "../login/email-domains";
import { sendMail } from "../lib/mail";
import { webUrl } from "../lib/public-url";
import { BLOCKED_MESSAGE, isBlocked } from "../login/org-access";

type Set = { status?: number | string };
const fail = (set: Set, status: number, error: string) => ((set.status = status), { error });
const covers = (claimed: string, d: string) => d === claimed || d.endsWith(`.${claimed}`);

// Why this address can't be a customer of the org (its own domain), or null.
export async function customerDomainProblem(orgId: string, email: string) {
  const d = domainOf(email);
  const own = await db.select({ domain: orgEmailDomains.domain }).from(orgEmailDomains).where(eq(orgEmailDomains.organizationId, orgId));
  const hit = own.find((o) => covers(o.domain, d));
  return hit ? `@${hit.domain} is this organization's own domain: its people are members, not customers` : null;
}

async function used(orgId: string) {
  const [{ n }] = await db.select({ n: count() }).from(member).where(and(eq(member.organizationId, orgId), eq(member.role, "customer")));
  const [{ p }] = await db.select({ p: count() }).from(invitation).where(and(eq(invitation.organizationId, orgId), eq(invitation.role, "customer"), eq(invitation.status, "pending")));
  return Number(n) + Number(p);
}

export const customerRoutes = new Elysia()
  .get("/api/orgs/:org/customers", async ({ request, set, params }) => {
    const ctx = await requireOrgAdmin(request, set, params.org);
    if ("error" in ctx) return ctx;
    const max = (await getOrgLimits(ctx.org.id)).maxCustomers;
    const customers = await db
      .select({ userId: user.id, name: user.name, email: user.email, since: member.createdAt })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, ctx.org.id), eq(member.role, "customer")))
      .orderBy(user.name);
    const invitations = await db
      .select({ id: invitation.id, email: invitation.email, expiresAt: invitation.expiresAt })
      .from(invitation)
      .where(and(eq(invitation.organizationId, ctx.org.id), eq(invitation.role, "customer"), eq(invitation.status, "pending")));
    return { max, used: customers.length + invitations.length, customers, invitations };
  })
  .post(
    "/api/orgs/:org/customers",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const max = (await getOrgLimits(ctx.org.id)).maxCustomers;
      if (max === 0) return fail(set, 402, "customers are part of the Enterprise plan");
      const email = body.email.trim().toLowerCase();
      const own = await customerDomainProblem(ctx.org.id, email);
      if (own) return fail(set, 409, own);
      if (await isBlocked(ctx.org.id, { email })) return fail(set, 403, BLOCKED_MESSAGE); // D124 step 6
      if (max > 0 && (await used(ctx.org.id)) >= max) return fail(set, 403, `the plan allows ${max} customers`);
      const [u] = await db.select({ id: user.id, verified: user.emailVerified, banned: user.banned }).from(user).where(eq(user.email, email));
      if (u?.banned) return fail(set, 409, "this account is banned");
      if (u) {
        const [m] = await db.select({ role: member.role }).from(member).where(and(eq(member.organizationId, ctx.org.id), eq(member.userId, u.id)));
        if (m) return fail(set, 409, m.role === "customer" ? "already a customer" : "already a member of this organization");
      }
      if (u?.verified) {
        await db.insert(member).values({ organizationId: ctx.org.id, userId: u.id, role: "customer" });
        await sendMail(email, `Você agora é cliente de ${ctx.org.name} no zc8`, `${ctx.org.name} adicionou você como cliente.\n\nAbra: ${webUrl()}/${ctx.org.slug}`).catch(() => {});
        set.status = 201;
        return { added: true };
      }
      await db.update(invitation).set({ status: "canceled" }).where(and(eq(invitation.organizationId, ctx.org.id), eq(invitation.email, email), eq(invitation.status, "pending")));
      const [inv] = await db
        .insert(invitation)
        .values({ organizationId: ctx.org.id, email, role: "customer", status: "pending", expiresAt: new Date(Date.now() + 7 * 86400_000), inviterId: ctx.userId })
        .returning({ id: invitation.id });
      await sendMail(email, `Convite de ${ctx.org.name} no zc8`, `${ctx.org.name} convidou você como cliente.\n\nAceite em: ${webUrl()}/accept-invitation/${inv!.id}`);
      set.status = 201;
      return { invited: true };
    },
    { body: t.Object({ email: t.String({ format: "email", maxLength: 320 }) }) },
  )
  .delete(
    "/api/orgs/:org/customers/invitations/:id",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const r = await db
        .update(invitation)
        .set({ status: "canceled" })
        .where(and(eq(invitation.id, params.id), eq(invitation.organizationId, ctx.org.id), eq(invitation.role, "customer"), eq(invitation.status, "pending")))
        .returning({ id: invitation.id });
      return r.length ? { ok: true } : fail(set, 404, "not found");
    },
    { params: t.Object({ org: t.String(), id: t.String({ format: "uuid" }) }) },
  )
  .delete(
    "/api/orgs/:org/customers/:userId",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const r = await db.delete(member).where(and(eq(member.organizationId, ctx.org.id), eq(member.userId, params.userId), eq(member.role, "customer"))).returning({ id: member.id });
      return r.length ? { ok: true } : fail(set, 404, "not a customer");
    },
    { params: t.Object({ org: t.String(), userId: t.String({ format: "uuid" }) }) },
  );
