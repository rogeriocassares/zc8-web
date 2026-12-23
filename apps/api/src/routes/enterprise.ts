// D118: enterprise accounts (platform admins: an Enterprise contract) and SSO group mappings (the home org's admins).
//   GET    /api/platform/enterprise-accounts                       every account, its orgs and admins
//   POST   /api/platform/enterprise-accounts                       { name, homeOrgId }
//   POST   /api/platform/enterprise-accounts/:id/orgs              { organizationId }   (Enterprise plan orgs only)
//   DELETE /api/platform/enterprise-accounts/:id/orgs/:orgId
//   POST   /api/platform/enterprise-accounts/:id/admins            { email, role? }      made admin of every org of it
//   DELETE /api/platform/enterprise-accounts/:id/admins/:userId
// D149: an Enterprise org's own Administration › Organizations (the account it belongs to; its admins manage it):
//   GET    /api/orgs/:org/admin/enterprise                         the account, its orgs and admins, what the caller may do
//   POST   /api/orgs/:org/admin/enterprise                         { name }            an owner starts the account (home = this org)
//   PATCH  /api/orgs/:org/admin/enterprise                         { name }            rename the account
//   POST   /api/orgs/:org/admin/enterprise/orgs                    { name, slug? }     a new Enterprise org in the account
//   PATCH  /api/orgs/:org/admin/enterprise/orgs/:id                { name }
//   DELETE /api/orgs/:org/admin/enterprise/orgs/:id                take it out of the account (the org stays)
//   POST   /api/orgs/:org/admin/enterprise/admins                  { email, role? }    (owner role: account owners only)
//   DELETE /api/orgs/:org/admin/enterprise/admins/:userId
//   GET    /api/orgs/:org/admin/login/group-mappings               the mappings, and the orgs / teams they may point at
//   POST   /api/orgs/:org/admin/login/group-mappings               { groupId, label?, targetOrgId, teamId?, role?, teamRole? }
//   DELETE /api/orgs/:org/admin/login/group-mappings/:id
// Every table here spans organizations: read and written as owner (ownerDb), behind these two guards.
import { Elysia, t } from "elysia";
import { and, asc, count, eq, inArray, isNull, ne } from "drizzle-orm";
import { RESERVED_ORG_SLUGS } from "@zc8/types";
import { ownerDb as db } from "../db/client";
import { member, organization, team, teamMember, user } from "../db/auth/schema";
import { enterpriseAccounts, enterpriseAdmins, enterpriseOrgs, ssoGroupMappings, ssoManagedMembers } from "../db/access/schema";
import { getOrgLimits, setOrgPlan } from "../billing/limits";
import { slugify } from "../lib/slug";
import { requireOrgAdmin } from "../access/org-admin";
import { invalidateContext } from "../access/guard";
import { requirePlatformAdmin } from "./platform";
import { mappingTargets } from "../login/groups";
import { oneOf } from "../lib/one-of";

type Set = { status?: number | string };
const fail = (set: Set, status: number, error: string) => ((set.status = status), { error });

// An account's admins are admins of each of its orgs (added if missing, never lowered from owner).
async function syncAdmins(accountId: string) {
  const [admins, orgs] = await Promise.all([
    db.select().from(enterpriseAdmins).where(eq(enterpriseAdmins.accountId, accountId)),
    db.select().from(enterpriseOrgs).where(eq(enterpriseOrgs.accountId, accountId)),
  ]);
  for (const o of orgs)
    for (const a of admins) {
      const [cur] = await db.select().from(member).where(and(eq(member.organizationId, o.organizationId), eq(member.userId, a.userId)));
      if (!cur) await db.insert(member).values({ organizationId: o.organizationId, userId: a.userId, role: "admin" }).onConflictDoNothing();
      else if (cur.role === "member") await db.update(member).set({ role: "admin" }).where(eq(member.id, cur.id));
    }
  invalidateContext();
}

async function accountView(id: string) {
  const [acct] = await db.select().from(enterpriseAccounts).where(eq(enterpriseAccounts.id, id));
  if (!acct) return null;
  const orgs = await db
    .select({ id: organization.id, slug: organization.slug, name: organization.name })
    .from(enterpriseOrgs)
    .innerJoin(organization, eq(organization.id, enterpriseOrgs.organizationId))
    .where(eq(enterpriseOrgs.accountId, id))
    .orderBy(asc(organization.name));
  const admins = await db
    .select({ userId: user.id, email: user.email, name: user.name, role: enterpriseAdmins.role })
    .from(enterpriseAdmins)
    .innerJoin(user, eq(user.id, enterpriseAdmins.userId))
    .where(eq(enterpriseAdmins.accountId, id));
  return { ...acct, orgs, admins };
}

// D149: who manages the account from inside one of its orgs -- its admins (role owner may also name owners) and platform admins.
async function enterpriseCtx(request: Request, set: Set, orgSlug: string) {
  const ctx = await requireOrgAdmin(request, set, orgSlug);
  if (ctx.error !== undefined) return { error: ctx.error } as const;
  const [link] = await db.select().from(enterpriseOrgs).where(eq(enterpriseOrgs.organizationId, ctx.org.id));
  const [mine] = link ? await db.select().from(enterpriseAdmins).where(and(eq(enterpriseAdmins.accountId, link.accountId), eq(enterpriseAdmins.userId, ctx.userId))) : [];
  const [m] = await db.select({ role: member.role }).from(member).where(and(eq(member.organizationId, ctx.org.id), eq(member.userId, ctx.userId)));
  return {
    ...ctx,
    accountId: link?.accountId ?? null,
    manage: !!link && (ctx.isPlatformAdmin || !!mine),
    owner: !!link && (ctx.isPlatformAdmin || mine?.role === "owner"),
    orgOwner: m?.role === "owner" || ctx.isPlatformAdmin,
  };
}
type ECtx = Exclude<Awaited<ReturnType<typeof enterpriseCtx>>, { error: string }>;
const refuse = (set: Set) => fail(set, 403, "only the enterprise account's admins manage its organizations");

async function enterpriseView(c: ECtx) {
  const plan = (await getOrgLimits(c.org.id)).code;
  const account = c.accountId ? await accountView(c.accountId) : null;
  const ids = account?.orgs.map((o) => o.id) ?? [];
  const counts = ids.length ? await db.select({ org: member.organizationId, n: count() }).from(member).where(inArray(member.organizationId, ids)).groupBy(member.organizationId) : [];
  const teams = ids.length ? await db.select({ org: team.organizationId, n: count() }).from(team).where(inArray(team.organizationId, ids)).groupBy(team.organizationId) : [];
  const mine = new Set(ids.length ? (await db.select({ org: member.organizationId }).from(member).where(and(inArray(member.organizationId, ids), eq(member.userId, c.userId)))).map((r) => r.org) : []);
  return {
    plan,
    canStart: !account && plan === "enterprise" && c.orgOwner,
    canManage: c.manage,
    canNameOwners: c.owner,
    account: account && {
      id: account.id,
      name: account.name,
      homeOrgId: account.homeOrgId,
      orgs: account.orgs.map((o) => ({ ...o, home: o.id === account.homeOrgId, current: o.id === c.org.id, member: mine.has(o.id), members: Number(counts.find((r) => r.org === o.id)?.n ?? 0), teams: Number(teams.find((r) => r.org === o.id)?.n ?? 0) })),
      admins: account.admins,
    },
  };
}

const eParams = t.Object({ org: t.String() });
const eIdParams = t.Object({ org: t.String(), id: t.String({ format: "uuid" }) });

export const enterpriseRoutes = new Elysia()
  // ------------------------------------------------------------ D149: the account, from inside one of its orgs
  .get("/api/orgs/:org/admin/enterprise", async ({ request, set, params }) => {
    const c = await enterpriseCtx(request, set, params.org);
    if ("error" in c) return c;
    return enterpriseView(c);
  }, { params: eParams, detail: { summary: "This org's enterprise account: its organizations and admins", tags: ["enterprise"] } })
  .post(
    "/api/orgs/:org/admin/enterprise",
    async ({ request, set, params, body }) => {
      const c = await enterpriseCtx(request, set, params.org);
      if ("error" in c) return c;
      if (c.accountId) return fail(set, 409, "this organization already belongs to an enterprise account");
      if (!c.orgOwner) return fail(set, 403, "an owner of the organization starts its enterprise account");
      if ((await getOrgLimits(c.org.id)).code !== "enterprise") return fail(set, 402, "enterprise accounts are part of the Enterprise plan");
      const [acct] = await db.insert(enterpriseAccounts).values({ name: body.name.trim(), homeOrgId: c.org.id, createdBy: c.userId }).returning();
      await db.insert(enterpriseOrgs).values({ accountId: acct!.id, organizationId: c.org.id });
      if (!c.isPlatformAdmin || (await db.select().from(member).where(and(eq(member.organizationId, c.org.id), eq(member.userId, c.userId)))).length)
        await db.insert(enterpriseAdmins).values({ accountId: acct!.id, userId: c.userId, role: "owner" }).onConflictDoNothing();
      set.status = 201;
      return enterpriseView({ ...c, accountId: acct!.id, manage: true, owner: true, orgOwner: true });
    },
    { params: eParams, body: t.Object({ name: t.String({ minLength: 2, maxLength: 120 }) }), detail: { summary: "Start the enterprise account (this org is its home)", tags: ["enterprise"] } },
  )
  .patch(
    "/api/orgs/:org/admin/enterprise",
    async ({ request, set, params, body }) => {
      const c = await enterpriseCtx(request, set, params.org);
      if ("error" in c) return c;
      if (!c.manage) return refuse(set);
      await db.update(enterpriseAccounts).set({ name: body.name.trim() }).where(eq(enterpriseAccounts.id, c.accountId!));
      return enterpriseView(c);
    },
    { params: eParams, body: t.Object({ name: t.String({ minLength: 2, maxLength: 120 }) }), detail: { summary: "Rename the enterprise account", tags: ["enterprise"] } },
  )
  .post(
    "/api/orgs/:org/admin/enterprise/orgs",
    async ({ request, set, params, body }) => {
      const c = await enterpriseCtx(request, set, params.org);
      if ("error" in c) return c;
      if (!c.manage) return refuse(set);
      const slug = slugify(body.slug || body.name);
      if (!slug) return fail(set, 400, "pick a name or slug with letters or digits");
      if (RESERVED_ORG_SLUGS.has(slug)) return fail(set, 400, `"${slug}" is reserved (a platform route) -- pick another slug`);
      const [taken] = await db.select({ id: organization.id }).from(organization).where(eq(organization.slug, slug));
      if (taken) return fail(set, 409, `slug "${slug}" is taken`);
      // like a sign-up (src/login/onboarding.ts): the org, its creator as owner, then the Enterprise plan and its apps
      const id = Bun.randomUUIDv7();
      await db.transaction(async (tx) => {
        await tx.insert(organization).values({ id, name: body.name.trim(), slug, createdAt: new Date() });
        if (!c.isPlatformAdmin || (await tx.select().from(enterpriseAdmins).where(and(eq(enterpriseAdmins.accountId, c.accountId!), eq(enterpriseAdmins.userId, c.userId)))).length)
          await tx.insert(member).values({ organizationId: id, userId: c.userId, role: "owner" });
        await tx.insert(enterpriseOrgs).values({ accountId: c.accountId!, organizationId: id });
      });
      await setOrgPlan(id, "enterprise");
      await syncAdmins(c.accountId!);
      set.status = 201;
      return enterpriseView(c);
    },
    { params: eParams, body: t.Object({ name: t.String({ minLength: 2, maxLength: 120 }), slug: t.Optional(t.String({ maxLength: 60 })) }), detail: { summary: "Create an organization in the enterprise account", tags: ["enterprise"] } },
  )
  .patch(
    "/api/orgs/:org/admin/enterprise/orgs/:id",
    async ({ request, set, params, body }) => {
      const c = await enterpriseCtx(request, set, params.org);
      if ("error" in c) return c;
      if (!c.manage) return refuse(set);
      const [link] = await db.select().from(enterpriseOrgs).where(and(eq(enterpriseOrgs.accountId, c.accountId!), eq(enterpriseOrgs.organizationId, params.id)));
      if (!link) return fail(set, 404, "not an organization of this account");
      await db.update(organization).set({ name: body.name.trim() }).where(eq(organization.id, params.id));
      invalidateContext();
      return enterpriseView(c);
    },
    { params: eIdParams, body: t.Object({ name: t.String({ minLength: 2, maxLength: 120 }) }), detail: { summary: "Rename an organization of the account", tags: ["enterprise"] } },
  )
  .delete(
    "/api/orgs/:org/admin/enterprise/orgs/:id",
    async ({ request, set, params }) => {
      const c = await enterpriseCtx(request, set, params.org);
      if ("error" in c) return c;
      if (!c.owner) return fail(set, 403, "only the account's owners take an organization out of it");
      const [acct] = await db.select().from(enterpriseAccounts).where(eq(enterpriseAccounts.id, c.accountId!));
      if (acct?.homeOrgId === params.id) return fail(set, 400, "the home organization stays with its account");
      await db.delete(enterpriseOrgs).where(and(eq(enterpriseOrgs.accountId, c.accountId!), eq(enterpriseOrgs.organizationId, params.id)));
      if (acct?.homeOrgId) await db.delete(ssoGroupMappings).where(and(eq(ssoGroupMappings.sourceOrgId, acct.homeOrgId), eq(ssoGroupMappings.targetOrgId, params.id)));
      return enterpriseView(c);
    },
    { params: eIdParams, detail: { summary: "Take an organization out of the account (it stays, with its people and data)", tags: ["enterprise"] } },
  )
  .post(
    "/api/orgs/:org/admin/enterprise/admins",
    async ({ request, set, params, body }) => {
      const c = await enterpriseCtx(request, set, params.org);
      if ("error" in c) return c;
      if (!c.manage) return refuse(set);
      const role = body.role ?? "admin";
      if (role === "owner" && !c.owner) return fail(set, 403, "only the account's owners name owners");
      const [u] = await db.select({ id: user.id }).from(user).where(eq(user.email, body.email.trim().toLowerCase()));
      if (!u) return fail(set, 404, "no account with that email: they sign up (or sign in once with SSO) first");
      const [cur] = await db.select().from(enterpriseAdmins).where(and(eq(enterpriseAdmins.accountId, c.accountId!), eq(enterpriseAdmins.userId, u.id)));
      if (cur?.role === "owner" && !c.owner) return fail(set, 403, "only the account's owners change an owner");
      await db
        .insert(enterpriseAdmins)
        .values({ accountId: c.accountId!, userId: u.id, role })
        .onConflictDoUpdate({ target: [enterpriseAdmins.accountId, enterpriseAdmins.userId], set: { role } });
      await syncAdmins(c.accountId!);
      return enterpriseView(c);
    },
    { params: eParams, body: t.Object({ email: t.String({ format: "email" }), role: t.Optional(oneOf(["owner", "admin"] as const)) }), detail: { summary: "Add an admin to the account (admin of all its organizations)", tags: ["enterprise"] } },
  )
  .delete(
    "/api/orgs/:org/admin/enterprise/admins/:userId",
    async ({ request, set, params }) => {
      const c = await enterpriseCtx(request, set, params.org);
      if ("error" in c) return c;
      if (!c.manage) return refuse(set);
      const admins = await db.select().from(enterpriseAdmins).where(eq(enterpriseAdmins.accountId, c.accountId!));
      const target = admins.find((a) => a.userId === params.userId);
      if (!target) return fail(set, 404, "not an admin of this account");
      if (target.role === "owner" && !c.owner) return fail(set, 403, "only the account's owners remove an owner");
      if (target.role === "owner" && admins.filter((a) => a.role === "owner").length === 1) return fail(set, 400, "the account keeps at least one owner");
      // they stay admins of the orgs until someone changes that there (as on the platform page)
      await db.delete(enterpriseAdmins).where(and(eq(enterpriseAdmins.accountId, c.accountId!), eq(enterpriseAdmins.userId, params.userId)));
      return enterpriseView(c);
    },
    { params: t.Object({ org: t.String(), userId: t.String({ format: "uuid" }) }), detail: { summary: "Remove an admin from the account", tags: ["enterprise"] } },
  )
  // ------------------------------------------------------------ platform admins
  .get("/api/platform/enterprise-accounts", async ({ request, set }) => {
    const s = await requirePlatformAdmin(request, set);
    if ("error" in s) return s;
    const rows = await db.select({ id: enterpriseAccounts.id }).from(enterpriseAccounts).orderBy(asc(enterpriseAccounts.name));
    return { accounts: await Promise.all(rows.map((r) => accountView(r.id))) };
  })
  .post(
    "/api/platform/enterprise-accounts",
    async ({ request, set, body }) => {
      const s = await requirePlatformAdmin(request, set);
      if ("error" in s) return s;
      const [org] = await db.select({ id: organization.id }).from(organization).where(eq(organization.id, body.homeOrgId));
      if (!org) return fail(set, 404, "home organization not found");
      if ((await getOrgLimits(org.id)).code !== "enterprise") return fail(set, 400, "the home organization must be on the Enterprise plan");
      const [taken] = await db.select().from(enterpriseOrgs).where(eq(enterpriseOrgs.organizationId, org.id));
      if (taken) return fail(set, 409, "that organization already belongs to an enterprise account");
      const [acct] = await db.insert(enterpriseAccounts).values({ name: body.name.trim(), homeOrgId: org.id, createdBy: s.session.user.id }).returning();
      await db.insert(enterpriseOrgs).values({ accountId: acct!.id, organizationId: org.id });
      return accountView(acct!.id);
    },
    { body: t.Object({ name: t.String({ minLength: 2, maxLength: 120 }), homeOrgId: t.String({ format: "uuid" }) }) },
  )
  .post(
    "/api/platform/enterprise-accounts/:id/orgs",
    async ({ request, set, params, body }) => {
      const s = await requirePlatformAdmin(request, set);
      if ("error" in s) return s;
      if (!(await accountView(params.id))) return fail(set, 404, "account not found");
      if ((await getOrgLimits(body.organizationId)).code !== "enterprise") return fail(set, 400, "only Enterprise plan organizations join an enterprise account");
      const [taken] = await db.select().from(enterpriseOrgs).where(eq(enterpriseOrgs.organizationId, body.organizationId));
      if (taken) return fail(set, 409, "that organization already belongs to an enterprise account");
      await db.insert(enterpriseOrgs).values({ accountId: params.id, organizationId: body.organizationId });
      await syncAdmins(params.id);
      return accountView(params.id);
    },
    { params: t.Object({ id: t.String({ format: "uuid" }) }), body: t.Object({ organizationId: t.String({ format: "uuid" }) }) },
  )
  .delete(
    "/api/platform/enterprise-accounts/:id/orgs/:orgId",
    async ({ request, set, params }) => {
      const s = await requirePlatformAdmin(request, set);
      if ("error" in s) return s;
      const [acct] = await db.select().from(enterpriseAccounts).where(eq(enterpriseAccounts.id, params.id));
      if (acct?.homeOrgId === params.orgId) return fail(set, 400, "the home organization stays with its account");
      await db.delete(enterpriseOrgs).where(and(eq(enterpriseOrgs.accountId, params.id), eq(enterpriseOrgs.organizationId, params.orgId)));
      // mappings of the account that pointed there stop applying (mappingTargets); remove them outright
      if (acct?.homeOrgId) await db.delete(ssoGroupMappings).where(and(eq(ssoGroupMappings.sourceOrgId, acct.homeOrgId), eq(ssoGroupMappings.targetOrgId, params.orgId)));
      return accountView(params.id);
    },
    { params: t.Object({ id: t.String({ format: "uuid" }), orgId: t.String({ format: "uuid" }) }) },
  )
  .post(
    "/api/platform/enterprise-accounts/:id/admins",
    async ({ request, set, params, body }) => {
      const s = await requirePlatformAdmin(request, set, { fresh: true }); // D122
      if ("error" in s) return s;
      if (!(await accountView(params.id))) return fail(set, 404, "account not found");
      const [u] = await db.select({ id: user.id }).from(user).where(eq(user.email, body.email.trim().toLowerCase()));
      if (!u) return fail(set, 404, "no account with that email: they sign up (or sign in once with SSO) first");
      await db
        .insert(enterpriseAdmins)
        .values({ accountId: params.id, userId: u.id, role: body.role ?? "admin" })
        .onConflictDoUpdate({ target: [enterpriseAdmins.accountId, enterpriseAdmins.userId], set: { role: body.role ?? "admin" } });
      await syncAdmins(params.id);
      return accountView(params.id);
    },
    { params: t.Object({ id: t.String({ format: "uuid" }) }), body: t.Object({ email: t.String({ format: "email" }), role: t.Optional(oneOf(["owner", "admin"] as const)) }) },
  )
  .delete(
    "/api/platform/enterprise-accounts/:id/admins/:userId",
    async ({ request, set, params }) => {
      const s = await requirePlatformAdmin(request, set);
      if ("error" in s) return s;
      // they stay admins of the orgs until someone changes that there -- removing access is an explicit act per org
      await db.delete(enterpriseAdmins).where(and(eq(enterpriseAdmins.accountId, params.id), eq(enterpriseAdmins.userId, params.userId)));
      return accountView(params.id);
    },
    { params: t.Object({ id: t.String({ format: "uuid" }), userId: t.String({ format: "uuid" }) }) },
  )
  // ------------------------------------------------------------ the provider org's admins: group mappings
  .get("/api/orgs/:org/admin/login/group-mappings", async ({ request, set, params }) => {
    const ctx = await requireOrgAdmin(request, set, params.org);
    if ("error" in ctx) return ctx;
    const targets = await mappingTargets(ctx.org.id);
    const [orgs, teams, mappings] = await Promise.all([
      db.select({ id: organization.id, slug: organization.slug, name: organization.name }).from(organization).where(inArray(organization.id, targets)).orderBy(asc(organization.name)),
      db.select({ id: team.id, name: team.name, organizationId: team.organizationId }).from(team).where(inArray(team.organizationId, targets)).orderBy(asc(team.name)),
      db.select().from(ssoGroupMappings).where(eq(ssoGroupMappings.sourceOrgId, ctx.org.id)).orderBy(asc(ssoGroupMappings.createdAt)),
    ]);
    return { orgs, teams, mappings, sso: (await getOrgLimits(ctx.org.id)).sso };
  })
  .post(
    "/api/orgs/:org/admin/login/group-mappings",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      if (!(await getOrgLimits(ctx.org.id)).sso) return fail(set, 402, "organization sign-in (SSO) and group mapping are part of the Education and Enterprise plans");
      if (!(await mappingTargets(ctx.org.id)).includes(body.targetOrgId)) return fail(set, 400, "a mapping points at this organization or, for an enterprise account's home organization, one of the account's organizations");
      if (body.teamId) {
        const [tm] = await db.select({ org: team.organizationId }).from(team).where(eq(team.id, body.teamId));
        if (tm?.org !== body.targetOrgId) return fail(set, 400, "that team isn't in the target organization");
      }
      try {
        const [row] = await db
          .insert(ssoGroupMappings)
          .values({ sourceOrgId: ctx.org.id, groupId: body.groupId.trim(), label: body.label?.trim() || null, targetOrgId: body.targetOrgId, teamId: body.teamId ?? null, role: body.role ?? "member", teamRole: body.teamRole ?? "member", createdBy: ctx.userId })
          .returning();
        return row;
      } catch {
        return fail(set, 409, "that group already maps to that organization and team");
      }
    },
    {
      params: t.Object({ org: t.String() }),
      body: t.Object({
        groupId: t.String({ minLength: 1, maxLength: 200 }),
        label: t.Optional(t.String({ maxLength: 120 })),
        targetOrgId: t.String({ format: "uuid" }),
        teamId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])),
        role: t.Optional(oneOf(["member", "admin"] as const)),
        teamRole: t.Optional(oneOf(["member", "lead"] as const)),
      }),
    },
  )
  .delete(
    "/api/orgs/:org/admin/login/group-mappings/:id",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [m] = await db.select().from(ssoGroupMappings).where(and(eq(ssoGroupMappings.id, params.id), eq(ssoGroupMappings.sourceOrgId, ctx.org.id)));
      if (!m) return fail(set, 404, "mapping not found");
      // what it created goes now, unless another mapping also created it (never an owner, never a hand-made membership)
      const made = await db.select().from(ssoManagedMembers).where(eq(ssoManagedMembers.mappingId, m.id));
      for (const r of made) {
        const others = await db
          .select({ id: ssoManagedMembers.mappingId })
          .from(ssoManagedMembers)
          .where(and(eq(ssoManagedMembers.userId, r.userId), eq(ssoManagedMembers.organizationId, r.organizationId), r.teamId ? eq(ssoManagedMembers.teamId, r.teamId) : isNull(ssoManagedMembers.teamId), ne(ssoManagedMembers.mappingId, m.id)));
        if (others.length) continue;
        if (r.teamId) await db.delete(teamMember).where(and(eq(teamMember.teamId, r.teamId), eq(teamMember.userId, r.userId)));
        else await db.delete(member).where(and(eq(member.organizationId, r.organizationId), eq(member.userId, r.userId), inArray(member.role, ["member", "admin"])));
      }
      await db.delete(ssoGroupMappings).where(eq(ssoGroupMappings.id, m.id));
      invalidateContext();
      return { ok: true, removed: made.length };
    },
    { params: t.Object({ org: t.String(), id: t.String({ format: "uuid" }) }) },
  );
