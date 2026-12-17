// A team granted Energy (or Water) as manager edits that utility's supply -- not the other one's.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";
import { randomBytes } from "node:crypto";

const url = process.env.DATABASE_URL;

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
      const { registerPlace, registerPoint } = await import("../src/places/register");
      const site = await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org, kind: "site", name: "Campus" } as never));
      const [pe, pw] = [await ownerDb.transaction((tx) => registerPoint(tx as never, { orgId: org, name: "Main inlet", parentId: (site as { id: string }).id })), await ownerDb.transaction((tx) => registerPoint(tx as never, { orgId: org, name: "Water inlet", parentId: (site as { id: string }).id }))] as { id: string }[];
      await pg`update public.assets set utility = 'energy' where id = ${pe!.id}`;
      await pg`update public.assets set utility = 'water' where id = ${pw!.id}`;
      const { supplyRoutes } = await import("../src/routes/supply");
      const put = (id: string, body: unknown) => supplyRoutes.handle(new Request(`http://localhost/api/registry/v0.1/points/${id}/supply`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
      expect((await put(pe!.id, { serves: [] })).status).toBe(200);
      expect((await put(pw!.id, { serves: [] })).status).toBe(403);
      expect((await put(pe!.id, { utility: "water" })).status).toBe(403); // can't move it to a utility they don't manage
      const view = (await (await supplyRoutes.handle(new Request("http://localhost/api/registry/v0.1/supply"))).json()) as { points: { id: string; canEdit: boolean }[] };
      expect(view.points.find((p) => p.id === pe!.id)?.canEdit).toBe(true);
      expect(view.points.find((p) => p.id === pw!.id)?.canEdit).toBe(false);
    } finally {
      // everything the test may have made, also when an assertion failed half-way (a leftover org otherwise)
      await pg`delete from public.point_supply where organization_id = ${org}`;
      await pg`delete from public.point_serves where organization_id = ${org}`;
      await pg`delete from inventory.items where organization_id = ${org}`;
      await pg`delete from public.assets where organization_id = ${org}`;
      await pg`delete from projects.projects where id = ${teamId}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg`delete from auth.user where id = ${u}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});

describe.skipIf(!url)("supply: one step", () => {
  test("new place + equipment + point + fed by + serves, by an Energy manager; reuse an existing point", async () => {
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
        const r = await supplyRoutes.handle(new Request("http://localhost/api/registry/v0.1/supply/points", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
        return { status: r.status, body: (await r.json()) as { pointId?: string; at?: string; error?: string } };
      };
      // the main inlet: a point at the campus, top of the tree
      const main = await add({ utility: "energy", where: { id: site.id }, point: { name: "Main inlet" }, fedBy: null, serves: [site.id] });
      expect(main.status).toBe(201);
      // a new building, a new panel in it, its point fed by the main inlet, serving the building
      const bldg = await add({ utility: "energy", where: { newPlace: { name: "Block A", kind: "building", parentId: site.id } }, point: { name: "Block A · Energy" }, fedBy: main.body.pointId, serves: [] });
      expect(bldg.status).toBe(201);
      const panel = await add({ utility: "energy", where: { newEquipment: { name: "Panel QD-1", type: "electrical_panel", parentId: bldg.body.at } }, point: { name: "QD-1" }, fedBy: bldg.body.pointId, serves: [bldg.body.at] });
      expect(panel.status).toBe(201);
      expect((await pg`select category, asset_type from public.assets where id = ${panel.body.at}`)[0]).toMatchObject({ category: "equipment" });
      expect((await pg`select fed_by from public.point_supply where point_id = ${panel.body.pointId} and valid_to is null`)[0]?.fed_by).toBe(bldg.body.pointId);
      // wrong utility upstream, a missing name
      expect((await add({ utility: "water", where: { id: site.id }, point: { name: "W" }, fedBy: main.body.pointId })).status).toBe(403); // not a Water manager
      expect((await add({ utility: "energy", where: { id: site.id }, point: {} })).status).toBe(400);
      // reuse: re-link the panel point to the main inlet directly
      expect((await add({ utility: "energy", where: { id: panel.body.at }, point: { id: panel.body.pointId }, fedBy: main.body.pointId })).status).toBe(201);
      expect((await pg`select fed_by from public.point_supply where point_id = ${panel.body.pointId} and valid_to is null`)[0]?.fed_by).toBe(main.body.pointId);
    } finally {
      await pg`delete from public.point_supply where organization_id = ${org}`;
      await pg`delete from public.point_serves where organization_id = ${org}`;
      await pg`delete from inventory.items where organization_id = ${org}`;
      await pg`delete from public.assets where organization_id = ${org}`;
      await pg`delete from projects.projects where id = ${teamId}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg`delete from auth.user where id = ${u}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});

// D127: a condition point (a tank's level) is listed with its utility but is never fed, never feeds, serves nothing.
describe.skipIf(!url)("supply: consumption and condition points", () => {
  test("a water tank: its outlet flows, its level is a condition", async () => {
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
        return { status: r.status, body: (await r.json()) as { pointId?: string; at?: string; error?: string; points?: { id: string; measure: string }[] } };
      };
      const main = await call("POST", "/supply/points", { utility: "water", where: { id: site.id }, point: { name: "Main inlet" }, serves: [site.id] });
      expect(main.status).toBe(201);
      const outlet = await call("POST", "/supply/points", { utility: "water", where: { newEquipment: { name: "Tank W1", type: "water_tank", parentId: site.id } }, point: { name: "Tank W1 outlet" }, fedBy: main.body.pointId });
      expect(outlet.status).toBe(201);
      // the level: a condition, in the same tank
      expect((await call("POST", "/supply/points", { utility: "water", where: { id: outlet.body.at }, point: { name: "Tank W1 level", measure: "condition" }, fedBy: main.body.pointId })).status).toBe(400);
      const level = await call("POST", "/supply/points", { utility: "water", where: { id: outlet.body.at }, point: { name: "Tank W1 level", measure: "condition" } });
      expect(level.status).toBe(201);
      expect((await pg`select measure, utility from public.assets where id = ${level.body.pointId}`)[0]).toMatchObject({ measure: "condition", utility: "water" });
      // it feeds nothing, and nothing feeds it
      expect((await call("PUT", `/points/${outlet.body.pointId}/supply`, { fedBy: level.body.pointId })).status).toBe(400);
      expect((await call("PUT", `/points/${level.body.pointId}/supply`, { fedBy: main.body.pointId })).status).toBe(400);
      // a point that feeds others can't become a condition
      expect((await call("PUT", `/points/${main.body.pointId}/supply`, { measure: "condition" })).status).toBe(409);
      // listed with its kind; left out of the balance
      const list = await call("GET", "/supply?utility=water");
      expect(list.body.points?.find((p) => p.id === level.body.pointId)?.measure).toBe("condition");
      expect(list.body.points?.find((p) => p.id === outlet.body.pointId)?.measure).toBe("consumption");
      const bal = (await (await supplyRoutes.handle(new Request("http://localhost/api/registry/v0.1/supply/balance?utility=water&from=2026-12-01&to=2026-12-02"))).json()) as { points: { id: string }[] };
      expect(bal.points.some((p) => p.id === level.body.pointId)).toBe(false);
      expect(bal.points.some((p) => p.id === outlet.body.pointId)).toBe(true);
    } finally {
      await pg`delete from public.point_supply where organization_id = ${org}`;
      await pg`delete from public.point_serves where organization_id = ${org}`;
      await pg`delete from inventory.items where organization_id = ${org}`;
      await pg`delete from public.assets where organization_id = ${org}`;
      await pg`delete from projects.projects where id = ${teamId}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg`delete from auth.user where id = ${u}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
