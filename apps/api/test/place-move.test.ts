// D102: moving a place (the Places tree's drag and drop). Uses two throwaway areas (an area may sit in an
// area), deleted afterwards: moving one into itself or into its own sub-area is refused, a valid move works, and an
// org member who may not create places may not move one.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("moving places", () => {
  test("no loops; valid moves work; only who may create places moves them", async () => {
    const pg = new SQL(url!, { max: 1 });
    const [org] = await pg`select id, slug from auth.organization limit 1`;
    const [owner] = await pg`select user_id from auth.member where organization_id = ${org.id} and role = 'owner' limit 1`;
    if (!owner) return void (await pg.close({ timeout: 1 }));
    let as: { kind: "user"; userId: string; orgId: string; orgSlug: string; role: string } = { kind: "user", userId: owner.user_id, orgId: org.id, orgSlug: org.slug, role: "owner" };
    const guard = await import("../src/access/guard");
    mock.module("../src/access/guard", () => ({ ...guard, resolveAccess: async () => as }));
    const { placesRoutes } = await import("../src/routes/places");
    const call = (method: string, path: string, body?: unknown) =>
      placesRoutes.handle(new Request(`http://localhost/api/orgs/${org.slug}/places${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
    const made: string[] = [];
    try {
      const a = (await (await call("POST", "", { kind: "area", name: "test area A (D102)" })).json()) as { id: string };
      made.push(a.id);
      const b = (await (await call("POST", "", { kind: "area", name: "test area B (D102)", parentId: a.id })).json()) as { id: string };
      made.push(b.id);
      expect((await call("PATCH", `/${a.id}`, { parentId: a.id })).status).toBe(400); // into itself
      expect((await call("PATCH", `/${a.id}`, { parentId: b.id })).status).toBe(400); // into its own sub-area
      expect((await call("PATCH", `/${b.id}`, { parentId: null })).status).toBe(200); // B to the top
      const [moved] = await pg`select parent_asset_id from assets where id = ${b.id}`;
      expect(moved.parent_asset_id).toBeNull();
      // a plain member (not admin, no team lead, no building manager) can't move it back
      as = { ...as, role: "member" };
      expect((await call("PATCH", `/${b.id}`, { parentId: a.id })).status).toBe(403);
    } finally {
      for (const id of made.reverse()) await pg`delete from assets where id = ${id}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});

// D103: place codes -- typed any common way, stored by the convention; unique per org.
describe("place codes", () => {
  test("normalized to the convention; anything else refused", async () => {
    const { normalizePlaceCode } = await import("../src/places/register");
    expect(normalizePlaceCode("a 201")).toBe("A-201");
    expect(normalizePlaceCode(" a_2 ")).toBe("A-2");
    expect(normalizePlaceCode("A.200")).toBe("A-200");
    expect(normalizePlaceCode("campo--01")).toBe("CAMPO-01");
    expect(normalizePlaceCode("Bloço-ç1")).toBe("BLOCO-C1");
    expect(normalizePlaceCode("")).toBeNull();
    expect(() => normalizePlaceCode("A#201")).toThrow();
    expect(() => normalizePlaceCode("X".repeat(41))).toThrow();
  });
  test.skipIf(!url)("a code is unique in the organization", async () => {
    const pg = new SQL(url!, { max: 1 });
    const [org] = await pg`select id, slug from auth.organization limit 1`;
    const [owner] = await pg`select user_id from auth.member where organization_id = ${org.id} and role = 'owner' limit 1`;
    if (!owner) return void (await pg.close({ timeout: 1 }));
    const guard = await import("../src/access/guard");
    mock.module("../src/access/guard", () => ({ ...guard, resolveAccess: async () => ({ kind: "user", userId: owner.user_id, orgId: org.id, orgSlug: org.slug, role: "owner" }) }));
    const { placesRoutes } = await import("../src/routes/places");
    const call = (method: string, path: string, body?: unknown) =>
      placesRoutes.handle(new Request(`http://localhost/api/orgs/${org.slug}/places${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
    const made: string[] = [];
    try {
      const a = await call("POST", "", { kind: "area", name: "test code A (D103)", code: "zz test 01" });
      expect(a.status).toBe(201);
      made.push(((await a.json()) as { id: string }).id);
      const [row] = await pg`select code from assets where id = ${made[0]}`;
      expect(row.code).toBe("ZZ-TEST-01");
      const b = await call("POST", "", { kind: "area", name: "test code B (D103)", code: "ZZ-TEST-01" });
      expect(b.status).toBe(409);
      expect(((await b.json()) as { error: string }).error).toContain("code");
      expect((await call("POST", "", { kind: "area", name: "test code C (D103)", code: "A#1" })).status).toBe(400);
    } finally {
      for (const id of made) await pg`delete from assets where id = ${id}`;
      await pg`delete from assets where organization_id = ${org.id} and asset_name like 'test code % (D103)'`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});

// D104: the order of one place's children (the tree's drag and drop).
describe.skipIf(!url)("ordering places", () => {
  test("children keep the order given; only that parent's children; only who may create places", async () => {
    const pg = new SQL(url!, { max: 1 });
    const [org] = await pg`select id, slug from auth.organization limit 1`;
    const [owner] = await pg`select user_id from auth.member where organization_id = ${org.id} and role = 'owner' limit 1`;
    if (!owner) return void (await pg.close({ timeout: 1 }));
    let role = "owner";
    const guard = await import("../src/access/guard");
    mock.module("../src/access/guard", () => ({ ...guard, resolveAccess: async () => ({ kind: "user", userId: owner.user_id, orgId: org.id, orgSlug: org.slug, role }) }));
    const { placesRoutes } = await import("../src/routes/places");
    const call = (method: string, path: string, body?: unknown) =>
      placesRoutes.handle(new Request(`http://localhost/api/orgs/${org.slug}/places${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
    const made: string[] = [];
    const mk = async (name: string, parentId?: string) => {
      const id = ((await (await call("POST", "", { kind: "area", name, parentId })).json()) as { id: string }).id;
      made.push(id);
      return id;
    };
    try {
      const top = await mk("test order top (D104)");
      const b = await mk("test order B (D104)", top);
      const c = await mk("test order C (D104)", top);
      expect((await call("PUT", "/order", { parentId: top, ids: [c, b] })).status).toBe(200);
      const rows = await pg`select asset_id, sort from buildings.place_details where asset_id in (${b}, ${c}) order by sort`;
      expect(rows.map((r: { asset_id: string }) => r.asset_id)).toEqual([c, b]);
      expect((await call("PUT", "/order", { parentId: top, ids: [c, b, top] })).status).toBe(400); // top isn't its own child
      role = "member";
      expect((await call("PUT", "/order", { parentId: top, ids: [b, c] })).status).toBe(403);
    } finally {
      for (const id of made.reverse()) await pg`delete from assets where id = ${id}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
