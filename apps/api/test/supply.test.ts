// D107 + D108: lab PCs as Inventory equipment (a trigger keeps buildings.computers in step), and the supply tree
// (fed by, served places, balance, the flow map drawn from it). Throwaway places / equipment / supply points, deleted after.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";
import { makesLoop } from "../src/routes/supply";

describe("supply loops", () => {
  test("a supply point can't be fed by itself or by anything it feeds", () => {
    const links = [
      { supply: "B", fedBy: "A" },
      { supply: "C", fedBy: "B" },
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
    const { registerPlace, registerEquipment, registerSupplyPoint } = await import("../src/places/register");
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

      // D108/D129: inlet -> floor panel -> circuit, supply points inside the panel (itself a supply point)
      const panel = await ownerDb.transaction((tx) => registerEquipment(tx as never, { orgId: org.id, name: "test QGBT (D108)", type: "electrical_panel", parentId: building.id, via: "inventory" }));
      made.push(panel.id);
      const pt = async (name: string) => (await ownerDb.transaction((tx) => registerSupplyPoint(tx as never, { orgId: org.id, name, parentId: panel.id }))).id;
      const inlet = await pt("test inlet (D108)");
      const floor = await pt("test floor panel (D108)");
      const circuit = await pt("test circuit (D108)");
      const tap = await pt("test water tap (D108)");
      made.push(inlet, floor, circuit, tap);
      for (const p of [inlet, floor, circuit]) expect((await call("PUT", `/supply-points/${p}/supply`, { utility: "energy" })).status).toBe(200);
      expect((await call("PUT", `/supply-points/${floor}/supply`, { fedBy: inlet })).status).toBe(200);
      expect((await call("PUT", `/supply-points/${circuit}/supply`, { fedBy: floor, serves: [room.id] })).status).toBe(200);
      // a loop and a utility mismatch are refused
      expect((await call("PUT", `/supply-points/${inlet}/supply`, { fedBy: circuit })).status).toBe(400);
      expect((await call("PUT", `/supply-points/${tap}/supply`, { utility: "water", fedBy: inlet })).status).toBe(400);
      // re-linking keeps the history: the circuit straight under the inlet now
      expect((await call("PUT", `/supply-points/${circuit}/supply`, { fedBy: inlet })).status).toBe(200);
      const hist = await pg`select fed_by, valid_to is null as open from public.supply_links where supply_id = ${circuit} order by valid_from`;
      expect(hist.map((h: { fed_by: string; open: boolean }) => [h.fed_by, h.open])).toEqual([[floor, false], [inlet, true]]);

      const tree = (await (await call("GET", "/supply?utility=energy")).json()) as { supplyPoints: { id: string; fedBy: string | null; serves: { id: string }[] }[] };
      const c = tree.supplyPoints.find((p) => p.id === circuit)!;
      expect(c.fedBy).toBe(inlet);
      expect(c.serves.map((s) => s.id)).toEqual([room.id]);
      // D134: drag and drop orders an upstream's children; only its direct children, in that order
      expect((await call("PUT", "/supply/order", { fedBy: inlet, ids: [circuit, floor] })).status).toBe(200);
      expect((await call("PUT", "/supply/order", { fedBy: inlet, ids: [circuit, inlet] })).status).toBe(400);
      const sorted = (await (await call("GET", "/supply?utility=energy")).json()) as { supplyPoints: { id: string; sort: number | null }[] };
      expect([circuit, floor].map((id) => sorted.supplyPoints.find((p) => p.id === id)?.sort)).toEqual([0, 1]);
      // D141: every supply reading per supply point (nothing read here yet: an empty answer, not an error)
      const rd = await call("GET", `/supply/readings?ids=${inlet},${circuit}`);
      expect(rd.status).toBe(200);
      expect(typeof (await rd.json())).toBe("object");
      const bal = await call("GET", "/supply/balance?utility=energy&from=2026-12-01&to=2026-12-11");
      expect(bal.status).toBe(200);
      const b = (await bal.json()) as { supplyPoints: { id: string; children: number; value: number | null }[] };
      expect(b.supplyPoints.find((p) => p.id === inlet)?.children).toBe(2);

      // the flow map is drawn from the supply tree
      // D135: nodes stand at the place tree's position (the building's coordinate here); the energy chips answer
      const flr = await flowRoutes.handle(new Request(`http://localhost/api/orgs/${org.slug}/flows`));
      expect(flr.status).toBe(200);
      const fl = (await flr.json()) as { generated: boolean; design: { nodes: { id: string; lat: number; lng: number }[]; edges: { from: string; to: string }[] } };
      expect(fl.generated).toBe(true);
      expect(fl.design.edges.some((e) => e.from === inlet && e.to === circuit)).toBe(true);
      const at = fl.design.nodes.find((n) => n.id === inlet)!;
      expect(Math.abs(at.lat - 1) < 0.01 && Math.abs(at.lng - 2) < 0.01).toBe(true);
      for (const metric of ["power", "vi"]) expect((await flowRoutes.handle(new Request(`http://localhost/api/orgs/${org.slug}/flows/values?metric=${metric}`))).status).toBe(200);
    } finally {
      await pg`delete from public.supply_links where organization_id = ${org.id} and supply_id in (select id from assets where asset_name like 'test % (D108)')`;
      for (const id of made.reverse()) await pg`delete from assets where id = ${id}`;
      const [left] = await pg`select count(*)::int n from buildings.computers where name like 'test PC % (D107)'`;
      expect(left.n).toBe(0); // the PC row went with its equipment
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
