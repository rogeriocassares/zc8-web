// D149: an Enterprise org's Administration › Organizations -- start the account, create / rename / take out orgs, admins.
import { beforeAll, describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";
import { randomBytes } from "node:crypto";

const url = process.env.DATABASE_URL;

// Everything an interrupted run of this file may have left (only its zz-ent* orgs and users).
async function sweep(pg: SQL) {
  const orgs = (await pg`select id from auth.organization where slug like 'zz-ent%'`) as { id: string }[];
  for (const { id } of orgs) {
    await pg`delete from access.enterprise_accounts where home_org_id = ${id}`;
    await pg`delete from billing.subscription where reference_id = ${id}`;
    await pg`delete from auth.organization where id = ${id}`;
  }
  await pg`delete from auth.user where email like 'zz-ent%@example.com'`;
}

describe.skipIf(!url)("enterprise organizations (D149)", () => {
  beforeAll(async () => {
    const pg = new SQL(url!, { max: 1 });
    await sweep(pg);
    await pg.close({ timeout: 1 });
  });

  test("owner starts the account, creates and renames an org, adds an admin, takes the org out", async () => {
    const pg = new SQL(url!, { max: 1 });
    const tag = randomBytes(3).toString("hex");
    const org = Bun.randomUUIDv7(), owner = Bun.randomUUIDv7(), other = Bun.randomUUIDv7();
    const slug = `zz-ent-${tag}`;
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz enterprise', ${slug}, now())`;
    await pg`insert into billing.subscription (id, plan, reference_id, status, period_start) values (${Bun.randomUUIDv7()}, 'enterprise', ${org}, 'active', now())`;
    for (const [id, who] of [[owner, "o"], [other, "a"]] as const)
      await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${id}, ${who}, ${`zz-ent-${who}-${tag}@example.com`}, true, now(), now())`;
    await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${org}, ${owner}, 'owner', now())`;
    try {
      const orgAdmin = await import("../src/access/org-admin");
      mock.module("../src/access/org-admin", () => ({ ...orgAdmin, requireOrgAdmin: async () => ({ org: { id: org, name: "zz enterprise", slug }, userId: owner, isPlatformAdmin: false }) }));
      const { enterpriseRoutes } = await import("../src/routes/enterprise");
      const call = async (method: string, path: string, body?: unknown) => {
        const res = await enterpriseRoutes.handle(new Request(`http://localhost/api/orgs/${slug}/admin/enterprise${path}`, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined }));
        return { status: res.status, body: (await res.json()) as any };
      };

      const none = await call("GET", "");
      expect(none.body.account).toBeNull();
      expect(none.body.canStart).toBe(true);

      const started = await call("POST", "", { name: "zz account" });
      expect(started.status).toBe(201);
      expect(started.body.account.orgs).toHaveLength(1);
      expect(started.body.account.admins[0].role).toBe("owner");
      expect((await call("POST", "", { name: "again" })).status).toBe(409);

      const made = await call("POST", "/orgs", { name: "zz child", slug: `zz-ent-${tag}-child` });
      expect(made.status).toBe(201);
      const child = made.body.account.orgs.find((o: { slug: string }) => o.slug === `zz-ent-${tag}-child`);
      expect(child).toBeTruthy();
      expect(child.member).toBe(true);
      const [plan] = await pg`select plan from billing.subscription where reference_id = ${child.id}`;
      expect(plan.plan).toBe("enterprise");
      expect((await call("POST", "/orgs", { name: "dup", slug: `zz-ent-${tag}-child` })).status).toBe(409);

      expect((await call("PATCH", `/orgs/${child.id}`, { name: "zz child renamed" })).body.account.orgs.some((o: { name: string }) => o.name === "zz child renamed")).toBe(true);

      const added = await call("POST", "/admins", { email: `zz-ent-a-${tag}@example.com` });
      expect(added.body.account.admins).toHaveLength(2);
      const [m] = await pg`select role from auth.member where organization_id = ${child.id} and user_id = ${other}`;
      expect(m.role).toBe("admin"); // admins of the account are admins of every org of it
      expect((await call("DELETE", `/admins/${owner}`)).status).toBe(400); // the last owner stays

      expect((await call("DELETE", `/orgs/${org}`)).status).toBe(400); // the home org stays
      const out = await call("DELETE", `/orgs/${child.id}`);
      expect(out.body.account.orgs).toHaveLength(1);
      const [still] = await pg`select id from auth.organization where id = ${child.id}`;
      expect(still).toBeTruthy(); // taken out, not deleted
    } finally {
      await sweep(pg);
      await pg.close({ timeout: 1 });
    }
  });
});
