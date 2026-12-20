// D100: a device's location changes through one route only, PUT /api/registry/v0.1/devices/:id/installation. The old
// side doors refuse: the device PATCH with another asset_id, Inventory's install action on a device's item, and
// Places' bulk mount (removed). Only refusals and no-ops are exercised: no real device is moved.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("one installation path", () => {
  test("side doors refuse; the installation route answers (no-op)", async () => {
    const pg = new SQL(url!, { max: 1 });
    const [org] = await pg`select id, slug from auth.organization limit 1`;
    const [owner] = await pg`select user_id from auth.member where organization_id = ${org.id} and role = 'owner' limit 1`;
    const [dev] = await pg`select d.id, d.asset_id from devices d where d.organization_id = ${org.id} and d.asset_id is not null limit 1`;
    const [other] = dev ? await pg`select id from assets where organization_id = ${org.id} and id <> ${dev.asset_id} limit 1` : [];
    const [item] = dev ? await pg`select id from inventory.items where device_id = ${dev.id}` : [];
    await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    if (!owner || !dev || !other || !item) return;
    const access = { kind: "user" as const, userId: owner.user_id, orgId: org.id, orgSlug: org.slug, role: "owner" };
    const guard = await import("../src/access/guard");
    mock.module("../src/access/guard", () => ({ ...guard, resolveAccess: async () => access }));
    const inv = await import("../src/routes/inventory");
    mock.module("../src/routes/inventory", () => ({ ...inv, access: async () => ({ orgId: org.id, orgSlug: org.slug, userId: owner.user_id, rights: { orgAdmin: true, member: new Set(), lead: new Set() }, slice: null }) }));
    const { registry: registryRoutes } = await import("../src/routes/registry");
    const { inventoryRoutes } = await import("../src/routes/inventory");
    const { placesRoutes } = await import("../src/routes/places");
    const json = (method: string, body: unknown) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    const patch = await registryRoutes.handle(new Request(`http://localhost/api/registry/v0.1/devices/${dev.id}`, json("PATCH", { asset_id: other.id })));
    expect(patch.status).toBe(400);
    expect(((await patch.json()) as { error: string }).error).toContain("/installation");
    // sending the current asset back is harmless
    expect((await registryRoutes.handle(new Request(`http://localhost/api/registry/v0.1/devices/${dev.id}`, json("PATCH", { asset_id: dev.asset_id })))).status).toBe(200);

    const act = await inventoryRoutes.handle(new Request(`http://localhost/api/orgs/${org.slug}/inventory/items/${item.id}/actions`, json("POST", { kind: "install", assetId: other.id })));
    expect(act.status).toBe(400);

    const bulk = await placesRoutes.handle(new Request(`http://localhost/api/orgs/${org.slug}/places/${other.id}/devices`, json("PUT", { deviceIds: [dev.id] })));
    expect(bulk.status).toBe(404);

    // the one route: installing where it already is changes nothing
    const same = await registryRoutes.handle(new Request(`http://localhost/api/registry/v0.1/devices/${dev.id}/installation`, json("PUT", { asset_id: dev.asset_id })));
    expect(await same.json()).toEqual({ ok: true, unchanged: true });

    const pg2 = new SQL(url!, { max: 1 });
    const [after] = await pg2`select asset_id from devices where id = ${dev.id}`;
    await pg2.close();
    expect(after.asset_id).toBe(dev.asset_id);
  });
});

describe.skipIf(!url)("installing a device", () => {
  test("at a new supply point (a panel, a circuit in it), then moved: the route really moves it", async () => {
    const pg = new SQL(url!, { max: 1 });
    const org = Bun.randomUUIDv7(), owner = Bun.randomUUIDv7();
    const slug = `zz-inst-${org.slice(-6)}`;
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz install', ${slug}, now())`;
    await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${owner}, 'O', ${`zz-inst-${org.slice(-6)}@example.com`}, true, now(), now())`;
    await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${org}, ${owner}, 'owner', now())`;
    try {
      const guard = await import("../src/access/guard");
      mock.module("../src/access/guard", () => ({ ...guard, resolveAccess: async () => ({ kind: "user", userId: owner, orgId: org, orgSlug: slug, role: "owner" }) }));
      const { ownerDb } = await import("../src/db/client");
      const { registerPlace, registerSupplyPoint } = await import("../src/places/register");
      const site = (await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org, kind: "site", name: "Campus" } as never))) as { id: string };
      const bldg = (await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org, kind: "building", name: "Block A", parentId: site.id } as never))) as { id: string };
      const p1 = await ownerDb.transaction((tx) => registerSupplyPoint(tx as never, { orgId: org, name: "Main inlet", parentId: site.id }));
      const [model] = await pg`select code from device_models limit 1`;
      const [dev] = await pg`insert into devices (organization_id, device_model, device_type) values (${org}, ${model.code}, 'ip') returning id`;
      const { registry: registryRoutes } = await import("../src/routes/registry");
      const put = (body: unknown) => registryRoutes.handle(new Request(`http://localhost/api/registry/v0.1/devices/${dev.id}/installation`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
      expect((await put({ asset_id: p1.id })).status).toBe(200);
      expect((await pg`select asset_id from devices where id = ${dev.id}`)[0].asset_id).toBe(p1.id);
      // D129: a new supply point made by the same call -- in a place (a panel), or in a supply point (a circuit in it)
      expect((await put({ asset_id: bldg.id, supply: { name: "Panel A", type: "electrical_panel", code: "qd a" } })).status).toBe(200);
      const [at] = await pg`select a.id, a.category, a.code, a.utility, a.parent_asset_id from devices d join assets a on a.id = d.asset_id where d.id = ${dev.id}`;
      expect(at).toMatchObject({ category: "supply", code: "QD-A", utility: "energy", parent_asset_id: bldg.id });
      expect((await put({ asset_id: at.id, supply: { name: "Circuit 1", type: "circuit" } })).status).toBe(200);
      const [c1] = await pg`select a.parent_asset_id from devices d join assets a on a.id = d.asset_id where d.id = ${dev.id}`;
      expect(c1.parent_asset_id).toBe(at.id);
      // a supply point is of a supply type, and is made in a place or a supply point
      expect((await put({ asset_id: bldg.id, supply: { name: "H", type: "hydrometer" } })).status).toBe(400);
      expect((await put({ asset_id: null, supply: { name: "Nowhere" } })).status).toBe(400);
    } finally {
      // devices first: their delete trigger logs an inventory movement, which needs the org
      await pg`delete from devices where organization_id = ${org}`;
      await pg`delete from inventory.items where organization_id = ${org}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg`delete from auth.user where id = ${owner}`;
      await pg.close({ timeout: 1 });
    }
  });
});
