// An equipment's Inventory item takes its name from the equipment (D93): renaming the item renames the equipment (and
// so the item); its type and place still change on the equipment.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("renaming equipment from its item", () => {
  test("the item's new name goes to the equipment", async () => {
    const pg = new SQL(url!, { max: 1 });
    const org = Bun.randomUUIDv7(), owner = Bun.randomUUIDv7();
    const slug = `zz-eqr-${org.slice(-6)}`;
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz eq rename', ${slug}, now())`;
    await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${owner}, 'O', ${`zz-eqr-${org.slice(-6)}@example.com`}, true, now(), now())`;
    try {
      const { ownerDb } = await import("../src/db/client");
      const { registerPlace, registerEquipment } = await import("../src/places/register");
      const site = (await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org, kind: "site", name: "Campus" } as never))) as { id: string };
      const other = (await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org, kind: "building", name: "Block N", parentId: site.id } as never))) as { id: string };
      const eq = (await ownerDb.transaction((tx) => registerEquipment(tx as never, { orgId: org, name: "Restaurante - Bloco N", type: "electrical_panel", parentId: site.id, via: "inventory" } as never))) as { id: string };
      const [item] = await pg`select id from inventory.items where equipment_id = ${eq.id}`;
      const inv = await import("../src/routes/inventory");
      mock.module("../src/routes/inventory", () => ({ ...inv, access: async () => ({ orgId: org, orgSlug: slug, userId: owner, rights: { orgAdmin: true, member: new Set(), lead: new Set() }, slice: null }) }));
      const { inventoryRoutes } = await import("../src/routes/inventory");
      const patch = (body: unknown) => inventoryRoutes.handle(new Request(`http://localhost/api/orgs/${slug}/inventory/items/${item.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
      const r = await patch({ name: "Restaurante · Bloco N" });
      expect(r.status).toBe(200);
      expect((await pg`select asset_name from public.assets where id = ${eq.id}`)[0].asset_name).toBe("Restaurante · Bloco N");
      expect((await pg`select name from inventory.items where id = ${item.id}`)[0].name).toBe("Restaurante · Bloco N");
      // its type: on the equipment, not here
      const typed = await patch({ category: "pump" });
      expect(typed.status).toBe(400);
      expect(((await typed.json()) as { error: string }).error).toContain("type");
      void other;
    } finally {
      await pg`delete from inventory.movements where organization_id = ${org}`;
      await pg`delete from inventory.items where organization_id = ${org}`;
      await pg`delete from public.assets where organization_id = ${org}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg`delete from auth.user where id = ${owner}`;
      await pg.close({ timeout: 1 });
    }
  });
});
