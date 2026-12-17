// D119: organization links -- offer, accept, the shared org in the person's context with only the linked apps, viewer
// read-only, operator commands, personal types hidden, revoke. Throwaway orgs and users, deleted afterwards.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";

const url = process.env.DATABASE_URL;
describe("link write gate", () => {
  test("viewer reads, operator commands, editor acts", async () => {
    const { linkWriteRefused, PERSONAL_TYPES } = await import("../src/links/links");
    expect(linkWriteRefused("viewer", "GET", "/api/orgs/a/places")).toBeNull();
    expect(linkWriteRefused("viewer", "POST", "/api/orgs/a/devices/x/commands")).not.toBeNull();
    expect(linkWriteRefused("operator", "POST", "/api/orgs/a/devices/x/commands")).toBeNull();
    expect(linkWriteRefused("operator", "PATCH", "/api/orgs/a/places/x")).not.toBeNull();
    expect(linkWriteRefused("editor", "PATCH", "/api/orgs/a/places/x")).toBeNull();
    expect(PERSONAL_TYPES.size).toBeGreaterThan(0);
  });
});

describe.skipIf(!url)("organization links", () => {
  test("offer -> accept -> shared context -> revoke", async () => {
    const pg = new SQL(url!, { max: 1 });
    const A = Bun.randomUUIDv7(), B = Bun.randomUUIDv7(), adminA = Bun.randomUUIDv7(), adminB = Bun.randomUUIDv7(), reader = Bun.randomUUIDv7();
    const tag = A.slice(-6);
    for (const [id, slug] of [[A, `zz-own-${tag}`], [B, `zz-get-${tag}`]]) await pg`insert into auth.organization (id, name, slug, created_at) values (${id}, ${slug}, ${slug}, now())`;
    for (const id of [adminA, adminB, reader]) await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${id}, 'test', ${`zz-${id.slice(-8)}@example.com`}, true, now(), now())`;
    for (const [org, u, role] of [[A, adminA, "owner"], [B, adminB, "owner"], [B, reader, "member"]]) await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${org}, ${u}, ${role}, now())`;
    await pg`insert into projects.org_apps (organization_id, app_slug) values (${A}, 'places'), (${A}, 'devices')`;
    try {
      let as = { org: { id: A, slug: `zz-own-${tag}`, name: "A" }, userId: adminA, isPlatformAdmin: false };
      const orgAdmin = await import("../src/access/org-admin");
      mock.module("../src/access/org-admin", () => ({ ...orgAdmin, requireOrgAdmin: async () => as }));
      const { linkRoutes } = await import("../src/routes/links");
      const call = (method: string, org: string, path: string, body?: unknown) =>
        linkRoutes.handle(new Request(`http://localhost/api/orgs/${org}/admin/links${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
      const offer = await call("POST", `zz-own-${tag}`, "", { granteeSlug: `zz-get-${tag}`, apps: ["places", "maps"], purpose: "test D119" });
      expect(offer.status).toBe(200);
      const link = (await offer.json()) as { id: string; apps: string[]; role: string; includePersonal: boolean };
      expect(link.apps).toEqual(["places"]); // maps isn't installed in A
      expect([link.role, link.includePersonal]).toEqual(["viewer", false]);

      const { getMeContext } = await import("../src/access/apps");
      expect((await getMeContext(reader))?.orgs.some((o) => o.id === A)).toBe(false); // not before accepting

      as = { org: { id: B, slug: `zz-get-${tag}`, name: "B" }, userId: adminB, isPlatformAdmin: false };
      expect((await call("POST", `zz-get-${tag}`, `/${link.id}/accept`, { audience: "members" })).status).toBe(200);
      const shared = (await getMeContext(reader))?.orgs.find((o) => o.id === A);
      expect(shared?.role).toBe("link");
      expect(shared?.apps).toEqual(["places"]);
      expect(shared?.link?.role).toBe("viewer");

      expect((await call("POST", `zz-get-${tag}`, `/${link.id}/end`)).status).toBe(200);
      expect((await getMeContext(reader))?.orgs.some((o) => o.id === A)).toBe(false);
    } finally {
      await pg`delete from access.org_links where owner_org_id = ${A}`;
      await pg`delete from projects.org_apps where organization_id = ${A}`;
      await pg`delete from auth.member where organization_id in (${A}, ${B})`;
      for (const id of [adminA, adminB, reader]) await pg`delete from auth.user where id = ${id}`;
      await pg`delete from auth.organization where id in (${A}, ${B})`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
