// D107 + D108: lab PCs as Inventory equipment (a trigger keeps buildings.computers in step), and the supply tree
// (fed by, served places, balance, the flow map drawn from it). Throwaway places / equipment / points, deleted after.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";
import { makesLoop } from "../src/routes/supply";

describe("supply loops", () => {
  test("a point can't be fed by itself or by anything it feeds", () => {
    const links = [
      { point: "B", fedBy: "A" },
      { point: "C", fedBy: "B" },
    ];
    expect(makesLoop(links, "A", "C")).toBe(true); // A <- C <- B <- A
    expect(makesLoop(links, "A", "B")).toBe(true);
    expect(makesLoop(links, "C", "A")).toBe(false); // C re-fed by A: fine
    expect(makesLoop(links, "D", "C")).toBe(false);
  });
});

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("PCs and supply on the local database", () => {
  test("a computer equipment keeps its PC row; the supply tree links, refuses mistakes, balances and draws the map", async () => {
    const pg = new SQL(url!, { max: 1 });
    const [org] = await pg`select id, slug from auth.organization limit 1`;
    const [owner] = await pg`select user_id from auth.member where organization_id = ${org.id} and role = 'owner' limit 1`;
    if (!owner) return void (await pg.close({ timeout: 1 }));
    const guard = await import("../src/access/guard");
    mock.module("../src/access/guard", () => ({ ...guard, resolveAccess: async () => ({ kind: "user", userId: owner.user_id, orgId: org.id, orgSlug: org.slug, role: "owner" }) }));
    const { supplyRoutes } = await import("../src/routes/supply");
    const { flowRoutes } = await import("../src/routes/flows");
    const { ownerDb } = await import("../src/db/client");
    const { registerPlace, registerEquipment, registerPoint } = await import("../src/places/register");
    const call = (method: string, path: string, body?: unknown) =>
      supplyRoutes.handle(new Request(`http://localhost/api/registry/v0.1${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
    const made: string[] = [];
    try {
      const building = await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org.id, kind: "building", name: "test supply building (D108)", coords: { latitude: 1, longitude: 2 } }));
      made.push(building.id);
      const room = await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org.id, kind: "room", name: "test supply room (D108)", parentId: building.id }));
      made.push(room.id);

      // D107: a computer is equipment; its PC row follows it
      const pc = await ownerDb.transaction((tx) => registerEquipment(tx as never, { orgId: org.id, name: "test PC 01 (D107)", type: "computer", parentId: room.id, via: "inventory" }));
      made.push(pc.id);
      let [row] = await pg`select name, space_id from buildings.computers where asset_id = ${pc.id}`;
      expect(row).toEqual({ name: "test PC 01 (D107)", space_id: room.id });
      await pg`update assets set asset_name = 'test PC 01b (D107)', parent_asset_id = ${building.id} where id = ${pc.id}`;
      [row] = await pg`select name, space_id from buildings.computers where asset_id = ${pc.id}`;
      expect(row).toEqual({ name: "test PC 01b (D107)", space_id: building.id });
      const [item] = await pg`select id from inventory.items where equipment_id = ${pc.id}`;
      expect(item).toBeTruthy();

      // D108: inlet -> floor panel -> circuit
      const panel = await ownerDb.transaction((tx) => registerEquipment(tx as never, { orgId: org.id, name: "test QGBT (D108)", type: "electrical_panel", parentId: building.id, via: "inventory" }));
      made.push(panel.id);
      const pt = async (name: string) => (await ownerDb.transaction((tx) => registerPoint(tx as never, { orgId: org.id, name, parentId: panel.id }))).id;
      const inlet = await pt("test inlet (D108)");
      const floor = await pt("test floor panel (D108)");
      const circuit = await pt("test circuit (D108)");
      const tap = await pt("test water tap (D108)");
      made.push(inlet, floor, circuit, tap);
      for (const p of [inlet, floor, circuit]) expect((await call("PUT", `/points/${p}/supply`, { utility: "energy" })).status).toBe(200);
      expect((await call("PUT", `/points/${floor}/supply`, { fedBy: inlet })).status).toBe(200);
      expect((await call("PUT", `/points/${circuit}/supply`, { fedBy: floor, serves: [room.id] })).status).toBe(200);
      // a loop and a utility mismatch are refused
      expect((await call("PUT", `/points/${inlet}/supply`, { fedBy: circuit })).status).toBe(400);
      expect((await call("PUT", `/points/${tap}/supply`, { utility: "water", fedBy: inlet })).status).toBe(400);
      // re-linking keeps the history: the circuit straight under the inlet now
      expect((await call("PUT", `/points/${circuit}/supply`, { fedBy: inlet })).status).toBe(200);
      const hist = await pg`select fed_by, valid_to is null as open from public.point_supply where point_id = ${circuit} order by valid_from`;
      expect(hist.map((h: { fed_by: string; open: boolean }) => [h.fed_by, h.open])).toEqual([[floor, false], [inlet, true]]);

      const tree = (await (await call("GET", "/supply?utility=energy")).json()) as { points: { id: string; fedBy: string | null; serves: { id: string }[] }[] };
      const c = tree.points.find((p) => p.id === circuit)!;
      expect(c.fedBy).toBe(inlet);
      expect(c.serves.map((s) => s.id)).toEqual([room.id]);
      const bal = await call("GET", "/supply/balance?utility=energy&from=2026-12-01&to=2026-12-11");
      expect(bal.status).toBe(200);
      const b = (await bal.json()) as { points: { id: string; children: number; value: number | null }[] };
      expect(b.points.find((p) => p.id === inlet)?.children).toBe(2);

      // the flow map is drawn from the supply tree
      const fl = (await (await flowRoutes.handle(new Request(`http://localhost/api/orgs/${org.slug}/flows`))).json()) as { generated: boolean; design: { edges: { from: string; to: string }[] } };
      expect(fl.generated).toBe(true);
      expect(fl.design.edges.some((e) => e.from === inlet && e.to === circuit)).toBe(true);
    } finally {
      await pg`delete from public.point_supply where organization_id = ${org.id} and point_id in (select id from assets where asset_name like 'test % (D108)')`;
      for (const id of made.reverse()) await pg`delete from assets where id = ${id}`;
      const [left] = await pg`select count(*)::int n from buildings.computers where name like 'test PC % (D107)'`;
      expect(left.n).toBe(0); // the PC row went with its equipment
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
