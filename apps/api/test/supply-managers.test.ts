// A team granted Energy (or Water) as manager edits that utility's supply -- not the other one's.
import { beforeAll, describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";
import { randomBytes } from "node:crypto";

const url = process.env.DATABASE_URL;
// A test that hits Bun's timeout never reaches its finally: give the cold imports room, and sweep what an
// earlier, interrupted run left behind (only this file's zz-sup* orgs and users).
const SLOW = 60_000;
beforeAll(async () => {
  if (!url) return;
  const pg = new SQL(url, { max: 1 });
  const orgs = (await pg`select id from auth.organization where slug like 'zz-sup%'`) as { id: string }[];
  for (const { id } of orgs) {
    await pg`delete from public.supply_links where organization_id = ${id}`;
    await pg`delete from public.supply_serves where organization_id = ${id}`;
    await pg`delete from inventory.items where organization_id = ${id}`;
    await pg`delete from public.assets where organization_id = ${id}`;
    await pg`delete from projects.projects where organization_id = ${id}`;
    await pg`delete from auth.organization where id = ${id}`;
  }
  await pg`delete from auth.user where email like 'zz-sup%@example.com'`;
  await pg.close({ timeout: 1 });
});

describe.skipIf(!url)("supply: the app's managers", () => {
  test("energy manager edits energy supply, not water", async () => {
    const pg = new SQL(url!, { max: 1 });
    const tag = randomBytes(3).toString("hex");
    const org = Bun.randomUUIDv7(), teamId = Bun.randomUUIDv7(), u = Bun.randomUUIDv7();
    const slug = `zz-sup-${tag}`;
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz supply', ${slug}, now())`;
    await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${u}, 'G', ${`zz-sup-${tag}@example.com`}, true, now(), now())`;
    await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${org}, ${u}, 'member', now())`;
    await pg`insert into auth.team (id, name, organization_id, created_at) values (${teamId}, 'GMS', ${org}, now())`;
    await pg`insert into projects.projects (id, organization_id, slug, display_name) values (${teamId}, ${org}, 'gms', ${{ en: "GMS", pt: "GMS" }})`;
    await pg`insert into auth.team_member (id, team_id, user_id, role) values (${Bun.randomUUIDv7()}, ${teamId}, ${u}, 'member')`;
    for (const app of ["energy", "water", "devices"]) await pg`insert into projects.org_apps (organization_id, app_slug, config) values (${org}, ${app}, '{}'::jsonb)`;
    await pg`insert into projects.team_apps (team_id, app_slug, role, scope) values (${teamId}, 'energy', 'manager', '{"kind":"org"}'::jsonb), (${teamId}, 'devices', 'viewer', '{"kind":"org"}'::jsonb)`;
    try {
      const guard = await import("../src/access/guard");
      mock.module("../src/access/guard", () => ({ ...guard, resolveAccess: async () => ({ kind: "user", userId: u, orgId: org, orgSlug: slug, role: "member" }) }));
      const { ownerDb } = await import("../src/db/client");
      const { registerPlace, registerSupplyPoint } = await import("../src/places/register");
      const site = await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org, kind: "site", name: "Campus" } as never));
      const [pe, pw] = [await ownerDb.transaction((tx) => registerSupplyPoint(tx as never, { orgId: org, name: "Main inlet", parentId: (site as { id: string }).id })), await ownerDb.transaction((tx) => registerSupplyPoint(tx as never, { orgId: org, name: "Water inlet", parentId: (site as { id: string }).id }))] as { id: string }[];
      await pg`update public.assets set utility = 'energy' where id = ${pe!.id}`;
      await pg`update public.assets set utility = 'water' where id = ${pw!.id}`;
      const { supplyRoutes } = await import("../src/routes/supply");
      const put = (id: string, body: unknown) => supplyRoutes.handle(new Request(`http://localhost/api/registry/v0.1/supply-points/${id}/supply`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
      expect((await put(pe!.id, { serves: [] })).status).toBe(200);
      expect((await put(pw!.id, { serves: [] })).status).toBe(403);
      expect((await put(pe!.id, { utility: "water" })).status).toBe(403); // can't move it to a utility they don't manage
      const view = (await (await supplyRoutes.handle(new Request("http://localhost/api/registry/v0.1/supply"))).json()) as { supplyPoints: { id: string; canEdit: boolean }[] };
      expect(view.supplyPoints.find((p) => p.id === pe!.id)?.canEdit).toBe(true);
      expect(view.supplyPoints.find((p) => p.id === pw!.id)?.canEdit).toBe(false);
    } finally {
      // everything the test may have made, also when an assertion failed half-way (a leftover org otherwise)
      await pg`delete from public.supply_links where organization_id = ${org}`;
      await pg`delete from public.supply_serves where organization_id = ${org}`;
      await pg`delete from inventory.items where organization_id = ${org}`;
      await pg`delete from public.assets where organization_id = ${org}`;
      await pg`delete from projects.projects where id = ${teamId}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg`delete from auth.user where id = ${u}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  }, SLOW);
});

describe.skipIf(!url)("supply: one step", () => {
  test("supply points in a place and in a panel, fed by, serves, codes, by an Energy manager (D129)", async () => {
    const pg = new SQL(url!, { max: 1 });
    const tag = randomBytes(3).toString("hex");
    const org = Bun.randomUUIDv7(), teamId = Bun.randomUUIDv7(), u = Bun.randomUUIDv7();
    const slug = `zz-sup1-${tag}`;
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz supply1', ${slug}, now())`;
    await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${u}, 'G', ${`zz-sup1-${tag}@example.com`}, true, now(), now())`;
    await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${org}, ${u}, 'member', now())`;
    await pg`insert into auth.team (id, name, organization_id, created_at) values (${teamId}, 'GMS', ${org}, now())`;
    await pg`insert into projects.projects (id, organization_id, slug, display_name) values (${teamId}, ${org}, 'gms', ${{ en: "GMS", pt: "GMS" }})`;
    await pg`insert into auth.team_member (id, team_id, user_id, role) values (${Bun.randomUUIDv7()}, ${teamId}, ${u}, 'member')`;
    for (const app of ["energy", "devices"]) await pg`insert into projects.org_apps (organization_id, app_slug, config) values (${org}, ${app}, '{}'::jsonb)`;
    await pg`insert into projects.team_apps (team_id, app_slug, role, scope) values (${teamId}, 'energy', 'manager', '{"kind":"org"}'::jsonb)`;
    try {
      const guard = await import("../src/access/guard");
      mock.module("../src/access/guard", () => ({ ...guard, resolveAccess: async () => ({ kind: "user", userId: u, orgId: org, orgSlug: slug, role: "member" }) }));
      const { ownerDb } = await import("../src/db/client");
      const { registerPlace } = await import("../src/places/register");
      const site = (await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org, kind: "site", name: "Campus" } as never))) as { id: string };
      const { supplyRoutes } = await import("../src/routes/supply");
      const add = async (body: unknown) => {
        const r = await supplyRoutes.handle(new Request("http://localhost/api/registry/v0.1/supply-points", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
        return { status: r.status, body: (await r.json()) as { id?: string; category?: string; code?: string; utility?: string; error?: string } };
      };
      // the main inlet: a supply point at the campus, top of the tree
      const main = await add({ name: "Main inlet", parentId: site.id, utility: "energy", serves: [site.id] });
      expect(main.status).toBe(201);
      // a panel in a building, fed by the main inlet, serving the building; its code formatted
      const bldg = (await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org, kind: "building", name: "Block A", parentId: site.id } as never))) as { id: string };
      const panel = await add({ name: "Panel QD-1", parentId: bldg.id, type: "electrical_panel", code: "qd 1", fedBy: main.body.id, serves: [bldg.id] });
      expect(panel.status).toBe(201);
      expect(panel.body).toMatchObject({ category: "supply", code: "QD-1", utility: "energy" }); // D129: the type suggests the utility
      expect((await pg`select fed_by from public.supply_links where supply_id = ${panel.body.id} and valid_to is null`)[0]?.fed_by).toBe(main.body.id);
      // a circuit inside the panel: a supply point in a supply point
      const circuit = await add({ name: "Circuit 1", parentId: panel.body.id!, type: "circuit", fedBy: panel.body.id });
      expect(circuit.status).toBe(201);
      // not a Water manager; not a supply type; not in a place
      expect((await add({ name: "W", parentId: site.id, utility: "water" })).status).toBe(403);
      expect((await add({ name: "H", parentId: site.id, type: "hydrometer" })).status).toBe(400);
      expect((await add({ name: "X", parentId: circuit.body.id!, utility: "water", fedBy: main.body.id })).status).toBe(403);
      // re-link the panel to nothing, then back to the main inlet: the history is kept
      const put = (id: string, body: unknown) => supplyRoutes.handle(new Request(`http://localhost/api/registry/v0.1/supply-points/${id}/supply`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
      expect((await put(panel.body.id!, { fedBy: null })).status).toBe(200);
      expect((await put(panel.body.id!, { fedBy: main.body.id })).status).toBe(200);
      expect((await pg`select count(*)::int n from public.supply_links where supply_id = ${panel.body.id}`)[0].n).toBe(2);
    } finally {
      await pg`delete from public.supply_links where organization_id = ${org}`;
      await pg`delete from public.supply_serves where organization_id = ${org}`;
      await pg`delete from inventory.items where organization_id = ${org}`;
      await pg`delete from public.assets where organization_id = ${org}`;
      await pg`delete from projects.projects where id = ${teamId}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg`delete from auth.user where id = ${u}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  }, SLOW);
});

// D127/D129: a condition supply point (a tank's level) is listed with its utility, never feeds, serves nothing; D135: it may be fed.
describe.skipIf(!url)("supply: consumption and condition supply points", () => {
  test("a reservoir is a condition (its level), from its type", async () => {
    const pg = new SQL(url!, { max: 1 });
    const tag = randomBytes(3).toString("hex");
    const org = Bun.randomUUIDv7(), teamId = Bun.randomUUIDv7(), u = Bun.randomUUIDv7();
    const slug = `zz-sup2-${tag}`;
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz supply2', ${slug}, now())`;
    await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${u}, 'G', ${`zz-sup2-${tag}@example.com`}, true, now(), now())`;
    await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${org}, ${u}, 'member', now())`;
    await pg`insert into auth.team (id, name, organization_id, created_at) values (${teamId}, 'GMS', ${org}, now())`;
    await pg`insert into projects.projects (id, organization_id, slug, display_name) values (${teamId}, ${org}, 'gms', ${{ en: "GMS", pt: "GMS" }})`;
    await pg`insert into auth.team_member (id, team_id, user_id, role) values (${Bun.randomUUIDv7()}, ${teamId}, ${u}, 'member')`;
    for (const app of ["water", "devices"]) await pg`insert into projects.org_apps (organization_id, app_slug, config) values (${org}, ${app}, '{}'::jsonb)`;
    await pg`insert into projects.team_apps (team_id, app_slug, role, scope) values (${teamId}, 'water', 'manager', '{"kind":"org"}'::jsonb)`;
    try {
      const guard = await import("../src/access/guard");
      mock.module("../src/access/guard", () => ({ ...guard, resolveAccess: async () => ({ kind: "user", userId: u, orgId: org, orgSlug: slug, role: "member" }) }));
      const { ownerDb } = await import("../src/db/client");
      const { registerPlace } = await import("../src/places/register");
      const site = (await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org, kind: "site", name: "Campus" } as never))) as { id: string };
      const { supplyRoutes } = await import("../src/routes/supply");
      const call = async (method: string, path: string, body?: unknown) => {
        const r = await supplyRoutes.handle(new Request(`http://localhost/api/registry/v0.1${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
        return { status: r.status, body: (await r.json()) as { id?: string; error?: string; supplyPoints?: { id: string; measure: string }[] } };
      };
      const main = await call("POST", "/supply-points", { name: "Main inlet", parentId: site.id, utility: "water", serves: [site.id] });
      expect(main.status).toBe(201);
      // D133: a reservoir (water_tank) measures its level -- a condition, from its type; D135: it hangs on the chain (fed), serves nothing
      expect((await call("POST", "/supply-points", { name: "Tank W1", parentId: site.id, type: "water_tank", serves: [site.id] })).status).toBe(400);
      const tank = await call("POST", "/supply-points", { name: "Tank W1", parentId: site.id, type: "water_tank", fedBy: main.body.id });
      expect(tank.status).toBe(201);
      expect((await pg`select measure, utility from public.assets where id = ${tank.body.id}`)[0]).toMatchObject({ measure: "condition", utility: "water" });
      expect((await pg`select fed_by from public.supply_links where supply_id = ${tank.body.id} and valid_to is null`)[0]?.fed_by).toBe(main.body.id);
      // it feeds nothing, serves nothing, and its measure is its type's
      expect((await call("PUT", `/supply-points/${main.body.id}/supply`, { fedBy: tank.body.id })).status).toBe(400);
      expect((await call("PUT", `/supply-points/${tank.body.id}/supply`, { serves: [site.id] })).status).toBe(400);
      expect((await call("PUT", `/supply-points/${tank.body.id}/supply`, { fedBy: null })).status).toBe(200);
      expect((await call("PUT", `/supply-points/${tank.body.id}/supply`, { fedBy: main.body.id })).status).toBe(200);
      expect((await call("PUT", `/supply-points/${tank.body.id}/supply`, { measure: "consumption" })).status).toBe(400);
      // an untyped point can still be a condition, unless it feeds others
      const branch = await call("POST", "/supply-points", { name: "Branch B", parentId: site.id, type: "water_branch", fedBy: main.body.id });
      expect(branch.status).toBe(201);
      expect((await call("PUT", `/supply-points/${main.body.id}/supply`, { measure: "condition" })).status).toBe(409);
      // listed with its kind; left out of the balance
      const list = await call("GET", "/supply?utility=water");
      expect(list.body.supplyPoints?.find((p) => p.id === tank.body.id)?.measure).toBe("condition");
      expect(list.body.supplyPoints?.find((p) => p.id === branch.body.id)?.measure).toBe("consumption");
      const bal = (await (await supplyRoutes.handle(new Request("http://localhost/api/registry/v0.1/supply/balance?utility=water&from=2026-12-01&to=2026-12-02"))).json()) as { supplyPoints: { id: string }[] };
      expect(bal.supplyPoints.some((p) => p.id === tank.body.id)).toBe(false);
      expect(bal.supplyPoints.some((p) => p.id === branch.body.id)).toBe(true);
    } finally {
      await pg`delete from public.supply_links where organization_id = ${org}`;
      await pg`delete from public.supply_serves where organization_id = ${org}`;
      await pg`delete from inventory.items where organization_id = ${org}`;
      await pg`delete from public.assets where organization_id = ${org}`;
      await pg`delete from projects.projects where id = ${teamId}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg`delete from auth.user where id = ${u}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  }, SLOW);
});

describe.skipIf(!url)("supply: out of the tree, always in a place (D155)", () => {
  test("untree puts a leaf back in Not linked yet; a supply point can't be moved nowhere", async () => {
    const pg = new SQL(url!, { max: 1 });
    const tag = randomBytes(3).toString("hex");
    const org = Bun.randomUUIDv7(), u = Bun.randomUUIDv7();
    const slug = `zz-sup3-${tag}`;
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz supply3', ${slug}, now())`;
    await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${u}, 'G', ${`zz-sup3-${tag}@example.com`}, true, now(), now())`;
    await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${org}, ${u}, 'owner', now())`;
    for (const app of ["water", "devices"]) await pg`insert into projects.org_apps (organization_id, app_slug, config) values (${org}, ${app}, '{}'::jsonb)`;
    try {
      const guard = await import("../src/access/guard");
      mock.module("../src/access/guard", () => ({ ...guard, resolveAccess: async () => ({ kind: "user", userId: u, orgId: org, orgSlug: slug, role: "owner" }) }));
      const { ownerDb } = await import("../src/db/client");
      const { registerPlace, registerSupplyPoint } = await import("../src/places/register");
      const site = (await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org, kind: "site", name: "Campus" } as never))) as { id: string };
      const mk = (name: string) => ownerDb.transaction((tx) => registerSupplyPoint(tx as never, { orgId: org, name, type: "water_entrance", parentId: site.id })) as Promise<{ id: string }>;
      const inlet = await mk("Inlet");
      const branch = await mk("Branch");
      const { supplyRoutes } = await import("../src/routes/supply");
      const { registry } = await import("../src/routes/registry");
      const put = (id: string, body: unknown) => supplyRoutes.handle(new Request(`http://localhost/api/registry/v0.1/supply-points/${id}/supply`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
      const order = (ids: string[]) => supplyRoutes.handle(new Request("http://localhost/api/registry/v0.1/supply/order", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ fedBy: null, ids }) }));
      expect((await order([inlet.id])).status).toBe(200); // the inlet starts the tree
      expect((await put(branch.id, { fedBy: inlet.id })).status).toBe(200);
      expect((await put(inlet.id, { untree: true })).status).toBe(409); // it feeds the branch
      expect((await put(branch.id, { untree: true })).status).toBe(200);
      expect((await put(inlet.id, { untree: true })).status).toBe(200);
      const rows = (await pg`select id, supply_sort from public.assets where id in (${inlet.id}, ${branch.id})`) as { id: string; supply_sort: number | null }[];
      expect(rows.every((r) => r.supply_sort === null)).toBe(true);
      expect(((await pg`select count(*)::int n from public.supply_links where supply_id = ${branch.id} and valid_to is null`) as { n: number }[])[0]!.n).toBe(0);
      // always in a place: nowhere is refused (placement and PATCH), another place is fine
      const place = (id: string, parent_id: string | null) => registry.handle(new Request(`http://localhost/api/registry/v0.1/assets/${id}/placement`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ parent_id }) }));
      const patch = (id: string, body: unknown) => registry.handle(new Request(`http://localhost/api/registry/v0.1/assets/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
      expect((await place(branch.id, null)).status).toBe(409);
      expect((await patch(branch.id, { parent_asset_id: null })).status).toBe(409);
      const bldg = (await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org, kind: "building", name: "Block A", parentId: site.id } as never))) as { id: string };
      expect((await place(branch.id, bldg.id)).status).toBe(200);
      expect((await place(branch.id, inlet.id)).status).toBe(200); // inside another supply point
    } finally {
      await pg`delete from public.supply_links where organization_id = ${org}`;
      await pg`delete from public.supply_serves where organization_id = ${org}`;
      await pg`delete from inventory.items where organization_id = ${org}`;
      await pg`delete from public.assets where organization_id = ${org}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg`delete from auth.user where id = ${u}`;
      await pg.close({ timeout: 1 });
    }
  }, SLOW);
});
