// D155: deleting a meter's (equipment's) Inventory item deletes the meter too -- before, the asset stayed and the item came
// back with its next change ("delete didn't work").
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";
import { randomBytes } from "node:crypto";

const url = process.env.DATABASE_URL;

describe.skipIf(!url)("inventory: delete an equipment's item (D155)", () => {
  test("the meter goes with its item", async () => {
    const pg = new SQL(url!, { max: 1 });
    const tag = randomBytes(3).toString("hex");
    const org = Bun.randomUUIDv7(), u = Bun.randomUUIDv7();
    const slug = `zz-invdel-${tag}`;
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz invdel', ${slug}, now())`;
    await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${u}, 'G', ${`zz-invdel-${tag}@example.com`}, true, now(), now())`;
    await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${org}, ${u}, 'owner', now())`;
    await pg`insert into projects.org_apps (organization_id, app_slug, config) values (${org}, 'inventory', '{}'::jsonb)`;
    try {
      const guard = await import("../src/access/guard");
      mock.module("../src/access/guard", () => ({ ...guard, resolveAccess: async () => ({ kind: "user", userId: u, orgId: org, orgSlug: slug, role: "owner" }) }));
      const { ownerDb } = await import("../src/db/client");
      const { registerEquipment } = await import("../src/places/register");
      const meter = (await ownerDb.transaction((tx) => registerEquipment(tx as never, { orgId: org, name: "Hydrometer 1", type: "hydrometer" } as never))) as { id: string };
      const [it] = (await pg`select id from inventory.items where equipment_id = ${meter.id}`) as { id: string }[];
      expect(it).toBeDefined();
      const { inventoryRoutes } = await import("../src/routes/inventory");
      const r = await inventoryRoutes.handle(new Request(`http://localhost/api/orgs/${slug}/inventory/items/${it!.id}`, { method: "DELETE" }));
      expect(r.status).toBe(200);
      expect(((await pg`select count(*)::int n from public.assets where id = ${meter.id}`) as { n: number }[])[0]!.n).toBe(0);
      expect(((await pg`select count(*)::int n from inventory.items where id = ${it!.id}`) as { n: number }[])[0]!.n).toBe(0);
    } finally {
      await pg`delete from inventory.items where organization_id = ${org}`;
      await pg`delete from public.assets where organization_id = ${org}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg`delete from auth.user where id = ${u}`;
      await pg.close({ timeout: 1 });
    }
  }, 60_000);
});
