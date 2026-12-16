// D124 step 6: who may be in an organization (src/login/org-access.ts). Owners/admins.
//   GET    /api/orgs/:org/admin/access               { join: { rule, allow }, blocks }
//   PUT    /api/orgs/:org/admin/access/join          { rule: anyone | listed, allow: [emails] }
//   POST   /api/orgs/:org/admin/access/blocks        { email, reason? }   a current membership ends now
//   DELETE /api/orgs/:org/admin/access/blocks/:id    unblock (they may be invited or join again)
import { Elysia, t } from "elysia";
import { requireOrgAdmin } from "../access/org-admin";
import { invalidateContext } from "../access/guard";
import { blockPerson, joinRule, listBlocks, setJoinRule, unblock } from "../login/org-access";
import { JOIN_RULES } from "../db/access/schema";
import { oneOf } from "../lib/one-of";

type Set = { status?: number | string };
const fail = (set: Set, status: number, error: string) => ((set.status = status), { error });

export const orgAccessRoutes = new Elysia()
  .get("/api/orgs/:org/admin/access", async ({ request, set, params }) => {
    const ctx = await requireOrgAdmin(request, set, params.org);
    if ("error" in ctx) return ctx;
    return { join: await joinRule(ctx.org.id), blocks: await listBlocks(ctx.org.id) };
  })
  .put(
    "/api/orgs/:org/admin/access/join",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      return setJoinRule(ctx.org.id, body.rule, body.allow ?? []);
    },
    { body: t.Object({ rule: oneOf(JOIN_RULES), allow: t.Optional(t.Array(t.String({ maxLength: 320 }), { maxItems: 5000 })) }) },
  )
  .post(
    "/api/orgs/:org/admin/access/blocks",
    async ({ request, set, params, body }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      const r = await blockPerson(ctx.org.id, body.email, body.reason ?? null, ctx.userId);
      if ("error" in r && r.error) return fail(set, r.status ?? 400, r.error);
      invalidateContext();
      set.status = 201;
      return r;
    },
    { body: t.Object({ email: t.String({ maxLength: 320 }), reason: t.Optional(t.String({ maxLength: 500 })) }) },
  )
  .delete(
    "/api/orgs/:org/admin/access/blocks/:id",
    async ({ request, set, params }) => {
      const ctx = await requireOrgAdmin(request, set, params.org);
      if ("error" in ctx) return ctx;
      return (await unblock(ctx.org.id, params.id)) ? { ok: true } : fail(set, 404, "not found");
    },
    { params: t.Object({ org: t.String(), id: t.String({ format: "uuid" }) }) },
  );
