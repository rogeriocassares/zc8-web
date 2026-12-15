// D119: organization links -- managed by each side's org admins (an enterprise account's side by its home org's admins).
//   GET    /api/orgs/:org/admin/links                  { offered (this org's data), incoming (shared with this org / account) }
//   POST   /api/orgs/:org/admin/links                  { granteeSlug, apps[], role?, includePersonal?, purpose, endsAt? }
//   POST   /api/orgs/:org/admin/links/:id/accept       { audience: members | people | group, emails?, group? }   (grantee)
//   POST   /api/orgs/:org/admin/links/:id/decline                                                                  (grantee)
//   POST   /api/orgs/:org/admin/links/:id/end          either side: revoke an offer or an active link
//   GET    /api/orgs/:org/admin/links/:id/access       the owner's access log (latest 200)
// A link to an enterprise account's home org goes to the whole account. Cross-org tables: ownerDb (as db).
import { Elysia, t } from "elysia";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { APP_CATALOG, type AppSlug } from "@zc8/types";
import { ownerDb as db } from "../db/client";
import { member, organization, user } from "../db/auth/schema";
import { orgApps } from "../db/projects/schema";
import { LINK_ROLES, enterpriseAccounts, enterpriseOrgs, orgLinkAccess, orgLinkPeople, orgLinks } from "../db/access/schema";
import { requireOrgAdmin } from "../access/org-admin";
import { invalidateContext } from "../access/guard";
import { getOrgLimits } from "../billing/limits";
import { oneOf } from "../lib/one-of";

type Set = { status?: number | string };
const fail = (set: Set, status: number, error: string) => ((set.status = status), { error });

// The enterprise account this org is the home of, if any (its admins act for the account).
async function homeAccountOf(orgId: string) {
  const [a] = await db.select().from(enterpriseAccounts).where(eq(enterpriseAccounts.homeOrgId, orgId));
  return a ?? null;
}
// May this org act as the grantee of that link?
async function isGrantee(orgId: string, link: typeof orgLinks.$inferSelect) {
  if (link.granteeOrgId) return link.granteeOrgId === orgId;
  const acct = await homeAccountOf(orgId);
  return !!acct && acct.id === link.granteeAccountId;
}

async function view(orgId: string) {
  const acct = await homeAccountOf(orgId);
  const rows = await db
    .select()
    .from(orgLinks)
    .where(or(eq(orgLinks.ownerOrgId, orgId), eq(orgLinks.granteeOrgId, orgId), ...(acct ? [eq(orgLinks.granteeAccountId, acct.id)] : [])))
    .orderBy(desc(orgLinks.createdAt));
  const orgIds = [...new Set(rows.flatMap((r) => [r.ownerOrgId, r.granteeOrgId].filter((x): x is string => !!x)))];
  const accIds = [...new Set(rows.map((r) => r.granteeAccountId).filter((x): x is string => !!x))];
  const [orgs, accs, people] = await Promise.all([
    orgIds.length ? db.select({ id: organization.id, name: organization.name, slug: organization.slug }).from(organization).where(inArray(organization.id, orgIds)) : [],
    accIds.length ? db.select({ id: enterpriseAccounts.id, name: enterpriseAccounts.name }).from(enterpriseAccounts).where(inArray(enterpriseAccounts.id, accIds)) : [],
    rows.length ? db.select({ linkId: orgLinkPeople.linkId, email: user.email }).from(orgLinkPeople).innerJoin(user, eq(user.id, orgLinkPeople.userId)).where(inArray(orgLinkPeople.linkId, rows.map((r) => r.id))) : [],
  ]);
  const name = (id: string | null) => (id ? (orgs.find((o) => o.id === id)?.name ?? "…") : null);
  const shape = (r: (typeof rows)[number]) => ({
    ...r,
    ownerName: name(r.ownerOrgId),
    granteeName: r.granteeOrgId ? name(r.granteeOrgId) : (accs.find((a) => a.id === r.granteeAccountId)?.name ?? "…"),
    people: people.filter((p) => p.linkId === r.id).map((p) => p.email),
    expired: !!r.endsAt && r.endsAt < new Date(),
  });
  return { offered: rows.filter((r) => r.ownerOrgId === orgId).map(shape), incoming: rows.filter((r) => r.ownerOrgId !== orgId).map(shape), sso: (await getOrgLimits(orgId)).sso };
}

export const linkRoutes = new Elysia()
  .get("/api/orgs/:org/admin/links", async ({ request, set, params }) => {
    const ctx = await requireOrgAdmin(request, set, params.org);
    if ("error" in ctx) return ctx;
    return view(ctx.org.id);
  })
  .post(
    "/api/orgs/:org/admin/links",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [target] = await db.select({ id: organization.id }).from(organization).where(eq(organization.slug, body.granteeSlug.trim().toLowerCase()));
      if (!target) return fail(set, 404, "no organization with that address");
      if (target.id === ctx.org.id) return fail(set, 400, "an organization can't link to itself");
      // only apps this org has, opened per org
      const installed = new Set((await db.select({ app: orgApps.appSlug }).from(orgApps).where(eq(orgApps.organizationId, ctx.org.id))).map((r) => r.app));
      const apps = [...new Set(body.apps)].filter((a) => a in APP_CATALOG && APP_CATALOG[a as AppSlug].scope === "org" && installed.has(a));
      if (!apps.length) return fail(set, 400, "pick at least one of this organization's apps");
      if (body.endsAt && new Date(body.endsAt) <= new Date()) return fail(set, 400, "the end date is in the past");
      const acct = await homeAccountOf(target.id);
      const [row] = await db
        .insert(orgLinks)
        .values({
          ownerOrgId: ctx.org.id,
          ...(acct ? { granteeAccountId: acct.id } : { granteeOrgId: target.id }),
          apps,
          role: body.role ?? "viewer",
          includePersonal: body.includePersonal ?? false,
          purpose: body.purpose.trim(),
          endsAt: body.endsAt ? new Date(body.endsAt) : null,
          offeredBy: ctx.userId,
        })
        .returning();
      return row;
    },
    {
      params: t.Object({ org: t.String() }),
      body: t.Object({
        granteeSlug: t.String({ minLength: 1, maxLength: 80 }),
        apps: t.Array(t.String({ maxLength: 40 }), { minItems: 1, maxItems: 40 }),
        role: t.Optional(oneOf(LINK_ROLES)),
        includePersonal: t.Optional(t.Boolean()),
        purpose: t.String({ minLength: 3, maxLength: 500 }),
        endsAt: t.Optional(t.String({ format: "date-time" })),
      }),
    },
  )
  .post(
    "/api/orgs/:org/admin/links/:id/accept",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [link] = await db.select().from(orgLinks).where(eq(orgLinks.id, params.id));
      if (!link || !(await isGrantee(ctx.org.id, link))) return fail(set, 404, "link not found");
      if (link.status !== "offered") return fail(set, 409, `the link is ${link.status}`);
      if (body.audience === "group") {
        if (!body.group?.trim()) return fail(set, 400, "the identity-provider group's id is required");
        if (!(await getOrgLimits(ctx.org.id)).sso) return fail(set, 402, "a group audience needs organization sign-in (Education or Enterprise)");
      }
      let people: string[] = [];
      if (body.audience === "people") {
        const emails = [...new Set((body.emails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean))];
        if (!emails.length) return fail(set, 400, "name at least one person");
        // members of this org -- or, for an account, of any of its orgs
        const orgsOfSide = link.granteeOrgId ? [link.granteeOrgId] : (await db.select({ id: enterpriseOrgs.organizationId }).from(enterpriseOrgs).where(eq(enterpriseOrgs.accountId, link.granteeAccountId!))).map((o) => o.id);
        const found = await db
          .selectDistinct({ id: user.id, email: user.email })
          .from(user)
          .innerJoin(member, eq(member.userId, user.id))
          .where(and(inArray(user.email, emails), inArray(member.organizationId, orgsOfSide)));
        const missing = emails.filter((e) => !found.some((f) => f.email.toLowerCase() === e));
        if (missing.length) return fail(set, 400, `not members here: ${missing.join(", ")}`);
        people = found.map((f) => f.id);
      }
      await db.transaction(async (tx) => {
        await tx.update(orgLinks).set({ status: "active", audience: body.audience, audienceGroup: body.audience === "group" ? body.group!.trim() : null, decidedBy: ctx.userId, acceptedAt: new Date() }).where(eq(orgLinks.id, link.id));
        if (people.length) await tx.insert(orgLinkPeople).values(people.map((userId) => ({ linkId: link.id, userId }))).onConflictDoNothing();
      });
      invalidateContext();
      return view(ctx.org.id);
    },
    {
      params: t.Object({ org: t.String(), id: t.String({ format: "uuid" }) }),
      body: t.Object({ audience: oneOf(["members", "people", "group"] as const), emails: t.Optional(t.Array(t.String({ format: "email" }), { maxItems: 200 })), group: t.Optional(t.String({ maxLength: 200 })) }),
    },
  )
  .post(
    "/api/orgs/:org/admin/links/:id/decline",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [link] = await db.select().from(orgLinks).where(eq(orgLinks.id, params.id));
      if (!link || !(await isGrantee(ctx.org.id, link))) return fail(set, 404, "link not found");
      if (link.status !== "offered") return fail(set, 409, `the link is ${link.status}`);
      await db.update(orgLinks).set({ status: "declined", decidedBy: ctx.userId, endedAt: new Date() }).where(eq(orgLinks.id, link.id));
      return view(ctx.org.id);
    },
    { params: t.Object({ org: t.String(), id: t.String({ format: "uuid" }) }) },
  )
  .post(
    "/api/orgs/:org/admin/links/:id/end",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [link] = await db.select().from(orgLinks).where(eq(orgLinks.id, params.id));
      if (!link || (link.ownerOrgId !== ctx.org.id && !(await isGrantee(ctx.org.id, link)))) return fail(set, 404, "link not found");
      if (link.status === "revoked" || link.status === "declined") return fail(set, 409, `the link is already ${link.status}`);
      await db.update(orgLinks).set({ status: "revoked", decidedBy: ctx.userId, endedAt: new Date() }).where(eq(orgLinks.id, link.id));
      invalidateContext();
      return view(ctx.org.id);
    },
    { params: t.Object({ org: t.String(), id: t.String({ format: "uuid" }) }) },
  )
  .get(
    "/api/orgs/:org/admin/links/:id/access",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [link] = await db.select().from(orgLinks).where(and(eq(orgLinks.id, params.id), eq(orgLinks.ownerOrgId, ctx.org.id)));
      if (!link) return fail(set, 404, "link not found");
      return db
        .select({ at: orgLinkAccess.at, email: user.email, method: orgLinkAccess.method, path: orgLinkAccess.path })
        .from(orgLinkAccess)
        .innerJoin(user, eq(user.id, orgLinkAccess.userId))
        .where(eq(orgLinkAccess.linkId, link.id))
        .orderBy(desc(orgLinkAccess.at))
        .limit(200);
    },
    { params: t.Object({ org: t.String(), id: t.String({ format: "uuid" }) }) },
  );
