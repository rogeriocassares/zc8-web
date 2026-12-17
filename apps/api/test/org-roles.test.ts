// D118: the read-only ("viewer") role opens every installed app as a viewer; the billing manager opens none (the plan
// and usage pages only). Throwaway org and users, deleted afterwards.
import { describe, expect, test } from "bun:test";
import { SQL } from "bun";

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("viewer and billing roles", () => {
  test("app access", async () => {
    const pg = new SQL(url!, { max: 1 });
    const org = Bun.randomUUIDv7(), v = Bun.randomUUIDv7(), b = Bun.randomUUIDv7();
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'test roles', ${"zz-roles-" + org.slice(-6)}, now())`;
    for (const [id, role] of [[v, "viewer"], [b, "billing"]]) {
      await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${id}, 'test', ${`zz-${id.slice(-8)}@example.com`}, true, now(), now())`;
      await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${org}, ${id}, ${role}, now())`;
    }
    await pg`insert into projects.org_apps (organization_id, app_slug) values (${org}, 'places'), (${org}, 'devices')`;
    try {
      const { getMeContext } = await import("../src/access/apps");
      const asViewer = (await getMeContext(v))?.orgs.find((o) => o.id === org);
      expect(asViewer?.apps.sort()).toEqual(["devices", "places"]);
      expect(Object.values(asViewer?.roles ?? {})).toEqual(["viewer", "viewer"]);
      const asBilling = (await getMeContext(b))?.orgs.find((o) => o.id === org);
      expect(asBilling?.apps).toEqual([]);
    } finally {
      await pg`delete from projects.org_apps where organization_id = ${org}`;
      await pg`delete from auth.member where organization_id = ${org}`;
      for (const id of [v, b]) await pg`delete from auth.user where id = ${id}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
