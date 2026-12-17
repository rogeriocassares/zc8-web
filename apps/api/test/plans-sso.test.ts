// D118: organization SSO is an Education / Enterprise feature; Free and Education allow one org per owner. A throwaway
// org on Free (no subscription row) owned by an existing user, deleted afterwards.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("plans and SSO", () => {
  test("plan rows: Education and Enterprise have SSO; Free and Education one per owner", async () => {
    const pg = new SQL(url!, { max: 1 });
    const rows = await pg`select code, sso, max_per_owner from billing.plans where code in ('free', 'pro', 'enterprise', 'education') order by code`;
    await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    const by = Object.fromEntries(rows.map((r: { code: string; sso: boolean; max_per_owner: number }) => [r.code, r]));
    if (!by.education) return; // a database without the billing seeds
    expect(by.education.sso).toBe(true);
    expect(by.education.max_per_owner).toBe(1);
    expect(by.enterprise.sso).toBe(true);
    if (by.free) expect([by.free.sso, by.free.max_per_owner]).toEqual([false, 1]);
  });

  test("a Free org can't add a provider or require SSO; the owner cap counts", async () => {
    const pg = new SQL(url!, { max: 1 });
    // a throwaway owner (real accounts own a personal Free workspace too, D118)
    const owner = { user_id: Bun.randomUUIDv7() };
    await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${owner.user_id}, 'T', ${`zz-d118-${owner.user_id.slice(-6)}@example.com`}, true, now(), now())`;
    const id = Bun.randomUUIDv7();
    const slug = `zz-d118-${id.slice(-6)}`;
    await pg`insert into auth.organization (id, name, slug, created_at) values (${id}, 'test D118', ${slug}, now())`;
    await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${id}, ${owner.user_id}, 'owner', now())`;
    try {
      const orgAdmin = await import("../src/access/org-admin");
      mock.module("../src/access/org-admin", () => ({
        ...orgAdmin,
        requireOrgAdmin: async () => ({ org: { id, slug, name: "test D118" }, userId: owner.user_id, isPlatformAdmin: false }),
      }));
      const { adminLoginRoutes } = await import("../src/routes/admin-login");
      const call = (method: string, path: string, body?: unknown) =>
        adminLoginRoutes.handle(new Request(`http://localhost/api/orgs/${slug}/admin/login${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
      const add = await call("POST", "/providers", { kind: "google", domain: "example.com", clientId: "x", clientSecret: "y" });
      expect(add.status).toBe(402);
      expect(((await add.json()) as { error: string }).error).toContain("Education and Enterprise");
      expect((await call("PUT", "/policy", { password: true, requireSso: true, autoJoin: false })).status).toBe(402);
      const { ownerCapReached } = await import("../src/billing/limits");
      expect(await ownerCapReached(owner.user_id, "free")).toContain("owns 1"); // this throwaway Free org
      expect(await ownerCapReached(owner.user_id, "pro")).toBeNull(); // no cap on paid orgs
    } finally {
      await pg`delete from auth.member where organization_id = ${id}`;
      await pg`delete from auth.organization where id = ${id}`;
      await pg`delete from auth.user where id = ${owner.user_id}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
