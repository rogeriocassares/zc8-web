// D124 step 3: a team's people, managed by its leads too (not only the org's owners/admins). A lead adds members of the
// org to the team (as "member") and removes members; making someone a lead, or removing a lead, stays with owners/admins
// (src/routes/admin.ts PATCH .../members/:userId). Customers (D124 step 4) never join teams.
//   GET    /api/orgs/:org/teams/:team/people              { canManage, members, candidates }
//   PUT    /api/orgs/:org/teams/:team/people/:userId      add a member of the org to the team
//   DELETE /api/orgs/:org/teams/:team/people/:userId      remove from the team
import { Elysia, t } from "elysia";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { ownerDb } from "../db/client";
import { member, teamMember, user } from "../db/auth/schema";
import { projects } from "../db/projects/schema";
import { requireOrgMember } from "../access/org-admin";
import { invalidateContext } from "../access/guard";

type Set = { status?: number | string };
const fail = (set: Set, status: number, error: string) => ((set.status = status), { error });
// Better Auth's team-membership key (its organization adapter): rows made here look like its own.
const membershipKey = (teamId: string, userId: string) => createHash("sha256").update(JSON.stringify([teamId, userId])).digest("base64url");

// ownerDb: team membership is Better Auth data (not tenant rows), always filtered by the org resolved above.
async function teamAccess(request: Request, set: Set, orgSlug: string, teamSlug: string) {
  const ctx = await requireOrgMember(request, set, orgSlug);
  if (ctx.error !== undefined || !("org" in ctx)) return { error: ctx.error ?? "not found" } as const;
  const [tm] = await ownerDb.select({ id: projects.id }).from(projects).where(and(eq(projects.organizationId, ctx.org.id), eq(projects.slug, teamSlug)));
  if (!tm) return { error: fail(set, 404, "unknown team").error } as const;
  const [mine] = await ownerDb.select({ role: teamMember.role }).from(teamMember).where(and(eq(teamMember.teamId, tm.id), eq(teamMember.userId, ctx.userId)));
  const orgAdmin = ctx.isPlatformAdmin || ctx.role === "owner" || ctx.role === "admin";
  return { org: ctx.org, userId: ctx.userId, teamId: tm.id, orgAdmin, canManage: orgAdmin || mine?.role === "lead", inTeam: !!mine };
}

export const teamPeopleRoutes = new Elysia()
  .get("/api/orgs/:org/teams/:team/people", async ({ request, set, params }) => {
    const a = await teamAccess(request, set, params.org, params.team);
    if ("error" in a) return a;
    if (!a.canManage && !a.inTeam) return fail(set, 404, "not found");
    const members = await ownerDb
      .select({ userId: user.id, name: user.name, email: user.email, role: teamMember.role })
      .from(teamMember)
      .innerJoin(user, eq(user.id, teamMember.userId))
      .where(eq(teamMember.teamId, a.teamId))
      .orderBy(user.name);
    const inTeam = new Set(members.map((m) => m.userId));
    const candidates = a.canManage
      ? (
          await ownerDb
            .select({ userId: user.id, name: user.name, email: user.email, orgRole: member.role })
            .from(member)
            .innerJoin(user, eq(user.id, member.userId))
            .where(eq(member.organizationId, a.org.id))
            .orderBy(user.name)
        ).filter((c) => !inTeam.has(c.userId) && c.orgRole !== "customer")
      : [];
    return { canManage: a.canManage, orgAdmin: a.orgAdmin, members, candidates };
  })
  .put(
    "/api/orgs/:org/teams/:team/people/:userId",
    async ({ request, set, params }) => {
      const a = await teamAccess(request, set, params.org, params.team);
      if ("error" in a) return a;
      if (!a.canManage) return fail(set, 403, "only the team's leads and the organization's admins add people");
      const [m] = await ownerDb.select({ role: member.role }).from(member).where(and(eq(member.organizationId, a.org.id), eq(member.userId, params.userId)));
      if (!m) return fail(set, 404, "not a member of this organization");
      if (m.role === "customer") return fail(set, 409, "customers don't join teams");
      await ownerDb.insert(teamMember).values({ teamId: a.teamId, userId: params.userId, membershipKey: membershipKey(a.teamId, params.userId), role: "member" }).onConflictDoNothing();
      invalidateContext();
      return { ok: true };
    },
    { params: t.Object({ org: t.String(), team: t.String(), userId: t.String({ format: "uuid" }) }) },
  )
  .delete(
    "/api/orgs/:org/teams/:team/people/:userId",
    async ({ request, set, params }) => {
      const a = await teamAccess(request, set, params.org, params.team);
      if ("error" in a) return a;
      if (!a.canManage) return fail(set, 403, "only the team's leads and the organization's admins remove people");
      const [tm] = await ownerDb.select({ role: teamMember.role }).from(teamMember).where(and(eq(teamMember.teamId, a.teamId), eq(teamMember.userId, params.userId)));
      if (!tm) return fail(set, 404, "not in this team");
      if (tm.role === "lead" && !a.orgAdmin) return fail(set, 403, "only the organization's admins remove a lead");
      await ownerDb.delete(teamMember).where(and(eq(teamMember.teamId, a.teamId), eq(teamMember.userId, params.userId)));
      invalidateContext();
      return { ok: true };
    },
    { params: t.Object({ org: t.String(), team: t.String(), userId: t.String({ format: "uuid" }) }) },
  );
