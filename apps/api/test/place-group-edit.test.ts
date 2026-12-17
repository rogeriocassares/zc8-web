// D114: one change to several places at once (Places › tree › Select). A throwaway building and rooms, deleted afterwards:
// shared fields apply to all, a space's own fields are refused when a selected place isn't a space (nothing written),
// and a plain member can't do it.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("group edit of places", () => {
  test("all or nothing, same checks as one edit", async () => {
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
    const make = async (b: Record<string, unknown>) => {
      const r = (await (await call("POST", "", b)).json()) as { id: string };
      made.push(r.id);
      return r.id;
    };
    try {
      const area = await make({ kind: "building", name: "test group building (D114)" });
      const r1 = await make({ kind: "room", name: "test group room 1 (D114)", parentId: area });
      const r2 = await make({ kind: "room", name: "test group room 2 (D114)", parentId: area });
      const ok = await call("PATCH", "", { ids: [r1, r2], set: { use: "lab", capacity: 30, areaM2: 48 } });
      expect(ok.status).toBe(200);
      const rows = await pg`select use, capacity, area_m2 from buildings.place_details where asset_id in (${r1}, ${r2})`;
      expect(rows.length).toBe(2);
      for (const r of rows) expect([r.use, r.capacity, Number(r.area_m2)]).toEqual(["lab", 30, 48]);
      // the building isn't a space: nothing is written, not even to the rooms
      const bad = await call("PATCH", "", { ids: [r1, area], set: { capacity: 99 } });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toContain("test group building (D114)");
      const [still] = await pg`select capacity from buildings.place_details where asset_id = ${r1}`;
      expect(still.capacity).toBe(30);
      // shared fields work across kinds
      expect((await call("PATCH", "", { ids: [r1, area], set: { areaM2: 50 } })).status).toBe(200);
      // deleting: the building alone is refused (rooms inside), with them it goes (deepest first)
      expect((await call("DELETE", "", { ids: [area] })).status).toBe(409);
      as = { ...as, role: "member" };
      expect((await call("PATCH", "", { ids: [r1], set: { capacity: 5 } })).status).toBe(403);
      expect((await call("DELETE", "", { ids: [r1] })).status).toBe(403);
      as = { ...as, role: "owner" };
      expect((await call("DELETE", "", { ids: [area, r1, r2] })).status).toBe(200);
      expect((await pg`select count(*)::int n from assets where id in (${area}, ${r1}, ${r2})`)[0].n).toBe(0);
    } finally {
      for (const id of made.reverse()) await pg`delete from assets where id = ${id}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
