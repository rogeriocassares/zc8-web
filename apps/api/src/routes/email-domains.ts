// D124 step 2: organizations' email domains (src/login/email-domains.ts).
//   GET    /api/public/email-domain?email=            { org: { name, verified } | null }  -- /signup's "this address belongs to"
//   GET    /api/orgs/:org/admin/email-domains         the org's domains + the TXT record to publish (owners/admins)
//   POST   /api/orgs/:org/admin/email-domains/:id/verify      check DNS; verified -> its people join (now and at sign-in)
//   PATCH  /api/orgs/:org/admin/email-domains/:id     { joinRole: member | viewer }
//   POST   /api/platform/orgs/:id/email-domains       { domain }   a platform admin claims a domain for an org
//   POST   /api/platform/orgs/:id/email-domains/:did/verify  { force? }  check DNS, or mark verified
//   DELETE /api/platform/orgs/:id/email-domains/:did
import { Elysia, t } from "elysia";
import { and, eq } from "drizzle-orm";
import { ownerDb as db } from "../db/client";
import { orgEmailDomains } from "../db/access/schema";
import { requireOrgAdmin } from "../access/org-admin";
import { requirePlatformAdmin } from "./platform";
import { JOIN_ROLES, claimDomain, claimOf, orgDomains, verifyClaim } from "../login/email-domains";
import { txtName, txtValue } from "../domains/verify";
import { oneOf } from "../lib/one-of";

type Set = { status?: number | string };
const fail = (set: Set, status: number, error: string) => ((set.status = status), { error });
const view = (d: typeof orgEmailDomains.$inferSelect) => ({
  id: d.id,
  domain: d.domain,
  joinRole: d.joinRole,
  personalWorkspaces: d.personalWorkspaces,
  verified: !!d.verifiedAt,
  verifiedAt: d.verifiedAt,
  lastCheckError: d.lastCheckError,
  txt: { name: txtName(d.domain), value: txtValue(d.verificationToken) },
});

export const emailDomainRoutes = new Elysia()
  .get(
    "/api/public/email-domain",
    async ({ query }) => {
      const c = await claimOf(query.email ?? "");
      return { org: c ? { name: c.orgName, verified: c.verified } : null };
    },
    { query: t.Object({ email: t.Optional(t.String({ maxLength: 320 })) }), detail: { summary: "Which organization an address belongs to", tags: ["public"] } },
  )
  .get("/api/orgs/:org/admin/email-domains", async ({ request, set, params }) => {
    const ctx = await requireOrgAdmin(request, set, params.org);
    if ("error" in ctx) return ctx;
    return { domains: (await orgDomains(ctx.org.id)).map(view) };
  })
  .post("/api/orgs/:org/admin/email-domains/:id/verify", async ({ request, set, params }) => {
    const ctx = await requireOrgAdmin(request, set, params.org);
    if ("error" in ctx) return ctx;
    const r = await verifyClaim(ctx.org.id, params.id);
    return "error" in r && r.error ? fail(set, r.status ?? 409, r.error) : r;
  })
  .patch(
    "/api/orgs/:org/admin/email-domains/:id",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [row] = await db
        .update(orgEmailDomains)
        .set({ ...(body.joinRole ? { joinRole: body.joinRole } : {}), ...(body.personalWorkspaces !== undefined ? { personalWorkspaces: body.personalWorkspaces } : {}) }).where(and(eq(orgEmailDomains.id, params.id), eq(orgEmailDomains.organizationId, ctx.org.id))).returning();
      return row ? view(row) : fail(set, 404, "not found");
    },
    { body: t.Object({ joinRole: t.Optional(oneOf(JOIN_ROLES)), personalWorkspaces: t.Optional(t.Boolean()) }) },
  )
  .post(
    "/api/platform/orgs/:id/email-domains",
    async ({ request, set, params, body }) => {
      const ctx = await requirePlatformAdmin(request, set);
      if ("error" in ctx) return ctx;
      const r = await claimDomain(params.id, body.domain, ctx.session.user.id);
      if (r.error) return fail(set, 409, r.error);
      set.status = 201;
      return view(r.domain!);
    },
    { params: t.Object({ id: t.String({ format: "uuid" }) }), body: t.Object({ domain: t.String({ maxLength: 253 }) }) },
  )
  .post(
    "/api/platform/orgs/:id/email-domains/:did/verify",
    async ({ request, set, params, body }) => {
      const ctx = await requirePlatformAdmin(request, set, { fresh: !!body?.force });
      if ("error" in ctx) return ctx;
      const r = await verifyClaim(params.id, params.did, !!body?.force);
      return "error" in r && r.error ? fail(set, r.status ?? 409, r.error) : r;
    },
    { params: t.Object({ id: t.String({ format: "uuid" }), did: t.String({ format: "uuid" }) }), body: t.Optional(t.Object({ force: t.Optional(t.Boolean()) })) },
  )
  .delete(
    "/api/platform/orgs/:id/email-domains/:did",
    async ({ request, set, params }) => {
      const ctx = await requirePlatformAdmin(request, set, { fresh: true });
      if ("error" in ctx) return ctx;
      const gone = await db.delete(orgEmailDomains).where(and(eq(orgEmailDomains.id, params.did), eq(orgEmailDomains.organizationId, params.id))).returning({ id: orgEmailDomains.id });
      return gone.length ? { ok: true } : fail(set, 404, "not found");
    },
    { params: t.Object({ id: t.String({ format: "uuid" }), did: t.String({ format: "uuid" }) }) },
  );
