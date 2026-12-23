// D128/D129: the measurement model. A thing's type decides its tree category (supply point / meter / vehicle /
// equipment); the sensor type decides supply; the SENSOR is attributed to a supply point -- built in: where the device
// is; through an input: where the meter wired to it stands. A supply point is "measured" while sensors are attributed to
// it (no separate measurement-point node). History by trigger; a swap keeps the supply point's history.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("measurement model (D128/D129)", () => {
  test("categories by type, attribution to supply points, wiring, swaps, option B", async () => {
    const pg = new SQL(url!, { max: 1 });
    const org = Bun.randomUUIDv7(), owner = Bun.randomUUIDv7();
    const slug = `zz-meas-${org.slice(-6)}`;
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz measure', ${slug}, now())`;
    await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${owner}, 'O', ${`${slug}@example.com`}, true, now(), now())`;
    await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${org}, ${owner}, 'owner', now())`;
    try {
      const guard = await import("../src/access/guard");
      mock.module("../src/access/guard", () => ({ ...guard, resolveAccess: async () => ({ kind: "user", userId: owner, orgId: org, orgSlug: slug, role: "owner" }) }));
      const { ownerDb } = await import("../src/db/client");
      const { registerPlace, registerEquipment } = await import("../src/places/register");
      const tx = <T,>(f: (t: never) => Promise<T>) => ownerDb.transaction((t) => f(t as never));
      const site = (await tx((t) => registerPlace(t, { orgId: org, kind: "site", name: "Campus" } as never))) as { id: string };
      const bldg = (await tx((t) => registerPlace(t, { orgId: org, kind: "building", name: "Block W", parentId: site.id } as never))) as { id: string };
      const thing = (name: string, type: string, parentId: string | null) => tx((t) => registerEquipment(t, { orgId: org, name, type, parentId, via: "registry" } as never)) as Promise<{ id: string; category: string; mobile: boolean; utility: string | null }>;

      // the type decides the category; supply points get no Inventory item and take their type's utility
      const panel = await thing("Panel W", "electrical_panel", bldg.id);
      const entrance = await thing("Entrance W", "water_entrance", bldg.id);
      const hydro = await thing("Hydrometer W", "hydrometer", entrance.id);
      const car = await thing("Car 1", "vehicle", site.id);
      const valve = await thing("Valve 1", "valve", bldg.id);
      expect([panel.category, entrance.category, hydro.category, car.category, valve.category]).toEqual(["supply", "supply", "meter", "vehicle", "equipment"]);
      expect([panel.utility, entrance.utility]).toEqual(["energy", "water"]);
      expect(car.mobile).toBe(true);
      const items = await pg`select equipment_id from inventory.items where organization_id = ${org}`;
      const withItem = new Set(items.map((r: { equipment_id: string }) => r.equipment_id));
      expect([withItem.has(panel.id), withItem.has(hydro.id), withItem.has(car.id), withItem.has(valve.id)]).toEqual([false, true, true, true]);
      // a supply point stands in a place, never in a vehicle; a supply point can't stand without one
      await expect(thing("Panel X", "electrical_panel", car.id)).rejects.toThrow();
      await expect(thing("Panel Y", "electrical_panel", null)).rejects.toThrow();

      const { registry } = await import("../src/routes/registry");
      const call = (path: string, method: string, body?: unknown) =>
        registry.handle(new Request(`http://localhost/api/registry/v0.1${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
      const device = async (model: string, types: string[]) => {
        const [d] = await pg`insert into devices (organization_id, device_model, device_type) values (${org}, ${model}, 'lorawan') returning id`;
        for (const st of types) await pg`insert into sensors (organization_id, device_id, sensor_type) values (${org}, ${d.id}, ${st})`;
        return d.id as string;
      };
      const attributed = (dev: string) => pg`select s.sensor_type, s.asset_id from sensors s where s.device_id = ${dev} order by s.sensor_type`;
      const of = (rows: { sensor_type: string; asset_id: string | null }[], type: string) => rows.find((r) => r.sensor_type === type)?.asset_id ?? null;

      // a KS3000 (built-in energy) at the panel: its energy and voltage are the panel's; a non-supply type stays the device's
      const ks = await device("ks3000_lora", ["energy_a_plus", "voltage_u1", "horimetre"]);
      expect((await call(`/devices/${ks}/installation`, "PUT", { asset_id: panel.id })).status).toBe(200);
      const ksRows = await attributed(ks);
      expect([of(ksRows, "energy_a_plus"), of(ksRows, "voltage_u1"), of(ksRows, "horimetre")]).toEqual([panel.id, panel.id, null]);
      expect((await pg`select count(*)::int n from assets where parent_asset_id = ${panel.id}`)[0].n).toBe(0); // no child points

      // an EM300-DI in the building (a place): its pulse input with nothing wired to it measures nothing
      const em = await device("em300_di", ["pulse_count", "water_flow"]);
      expect((await call(`/devices/${em}/installation`, "PUT", { asset_id: bldg.id })).status).toBe(200);
      expect((await attributed(em)).every((r: { asset_id: string | null }) => r.asset_id === null)).toBe(true);
      // D150: a pulse counter reads meters -- never installed at a supply point itself; a supply point takes meters of its
      // utility only (a KS3000 is energy, a hydrometer water); a pipe size only on water / gas supply points
      const atPoint = await call(`/devices/${em}/installation`, "PUT", { asset_id: entrance.id });
      expect(atPoint.status).toBe(409);
      expect(((await atPoint.json()) as { code: string }).code).toBe("reader_reads_meters");
      expect((await call(`/devices/${ks}/installation`, "PUT", { asset_id: entrance.id })).status).toBe(409);
      const wrong = await call(`/assets/${hydro.id}/placement`, "PUT", { parent_id: panel.id });
      expect(wrong.status).toBe(409);
      expect(((await wrong.json()) as { code: string }).code).toBe("wrong_utility");
      expect((await call(`/assets/${entrance.id}`, "PATCH", { pipe_dn: 50 })).status).toBe(200);
      expect((await call(`/assets/${panel.id}`, "PATCH", { pipe_dn: 50 })).status).toBe(400);
      // the pickers filter by what a device measures by itself: the KS3000 energy, the EM300-DI nothing (its pulses are an input's)
      const listed = (await (await call(`/devices`, "GET")).json()) as { id: string; utilities: string[] }[];
      expect(listed.find((x) => x.id === ks)!.utilities).toEqual(["energy"]);
      expect(listed.find((x) => x.id === em)!.utilities).toEqual([]);
      // D150: the catalog says what a model is -- a KS3000 an energy meter with two pulse inputs, an EM300-DI a reader
      const catalog = (await (await call(`/device-models`, "GET")).json()) as { code: string; utilities: string[]; inputs: { input: string; kind: string }[] }[];
      const ksModel = catalog.find((c) => c.code === "ks3000_lora")!;
      expect(ksModel.utilities).toEqual(["energy"]);
      expect(ksModel.inputs.filter((i) => i.kind === "pulse").map((i) => i.input).sort()).toEqual(["edp1", "edp2"]);
      expect(catalog.find((c) => c.code === "em300_di")!.utilities).toEqual([]);
      // D152: the KS3000's relay switches an energy supply point or a valve -- never a water point; one switch per thing
      const outs = (await (await call(`/devices/${ks}/outputs`, "GET")).json()) as { output: string; command: string; target: { id: string } | null }[];
      expect(outs.map((o) => [o.output, o.command])).toEqual([["out1", "relay"]]);
      expect((await call(`/devices/${ks}/outputs/out1`, "PUT", { target_id: entrance.id })).status).toBe(400);
      expect((await call(`/devices/${ks}/outputs/out1`, "PUT", { target_id: panel.id })).status).toBe(200);
      expect((await call(`/devices/${ks}/outputs/out1`, "PUT", { target_id: valve.id })).status).toBe(200);
      const other = await device("ks3000_lora", ["energy_a_plus"]);
      expect((await call(`/devices/${other}/outputs/out1`, "PUT", { target_id: valve.id })).status).toBe(409);
      const sw = (await (await call(`/assets/${valve.id}/switches`, "GET")).json()) as { deviceId: string; output: string }[];
      expect(sw.map((x) => [x.deviceId, x.output])).toEqual([[ks, "out1"]]);
      expect((await call(`/devices/${ks}/outputs/out1`, "PUT", { target_id: null })).status).toBe(200);
      // a pulse input never counts an RS-485 meter
      const rs = await thing("Mult-K W", "energy_meter", panel.id);
      await pg`insert into meter_configs (meter_id, organization_id, model_code) values (${rs.id}, ${org}, 'kron_multk_ng')`;
      expect((await call(`/devices/${ks}/inputs/edp1`, "PUT", { meter_id: rs.id })).status).toBe(400);
      // a hydrometer takes a hydrometer's model, never an energy meter's
      const { meterRoutes } = await import("../src/routes/meters");
      const cfg = (model: string) => meterRoutes.handle(new Request(`http://localhost/api/registry/v0.1/meters/${hydro.id}/config`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ model }) }));
      expect((await cfg("kron_multk_ng")).status).toBe(409);
      expect((await cfg("elster_v170")).status).toBe(200);
      // wired to the hydrometer standing at the entrance: its pulses are WATER at the entrance
      expect((await call(`/devices/${em}/inputs/pulse`, "PUT", { meter_id: hydro.id })).status).toBe(200);
      expect((await attributed(em)).every((r: { asset_id: string | null }) => r.asset_id === entrance.id)).toBe(true);
      const measures = (await (await call(`/devices/${em}/measures`, "GET")).json()) as { sensors: { type: string; input: string; meter: { id: string } | null; supplyPoint: { path: string } | null }[] };
      expect(measures.sensors.find((s) => s.type === "pulse_count")).toMatchObject({ input: "pulse", meter: { id: hydro.id } });
      expect(measures.sensors[0]!.supplyPoint!.path).toContain("Entrance W");

      // a swap: the KS3000 leaves, a new one comes -- the panel's history has both
      expect((await call(`/devices/${ks}/installation`, "PUT", { asset_id: null })).status).toBe(200);
      expect((await attributed(ks)).every((r: { asset_id: string | null }) => r.asset_id === null)).toBe(true);
      const ks2 = await device("ks3000_lora", ["energy_a_plus"]);
      expect((await call(`/devices/${ks2}/installation`, "PUT", { asset_id: panel.id })).status).toBe(200);
      const hist = await pg`select sa.removed_at from sensor_attributions sa join sensors s on s.id = sa.sensor_id where sa.supply_id = ${panel.id} and s.sensor_type = 'energy_a_plus' order by sa.attributed_at`;
      expect(hist.map((h: { removed_at: Date | null }) => h.removed_at === null)).toEqual([false, true]);

      // the KS-3000's pulse input EDP-1 (c1_count) wired to the hydrometer: water at the entrance; its energy stays at the panel
      await pg`insert into sensors (organization_id, device_id, sensor_type) values (${org}, ${ks2}, 'c1_count')`;
      // D144: a meter has ONE reader -- the EM300's pulse input still counts it: refused until that one is unwired
      expect((await call(`/devices/${ks2}/inputs/edp1`, "PUT", { meter_id: hydro.id })).status).toBe(409);
      expect((await call(`/devices/${em}/inputs/pulse`, "PUT", { meter_id: null })).status).toBe(200);
      expect((await call(`/devices/${ks2}/inputs/edp1`, "PUT", { meter_id: hydro.id })).status).toBe(200);
      const ks2Rows = await attributed(ks2);
      expect([of(ks2Rows, "c1_count"), of(ks2Rows, "energy_a_plus")]).toEqual([entrance.id, panel.id]);

      // the hydrometer moves to another entrance: what reads it follows
      const entrance2 = await thing("Entrance W2", "water_entrance", bldg.id);
      expect((await call(`/assets/${hydro.id}/placement`, "PUT", { parent_id: entrance2.id })).status).toBe(200);
      expect(of(await attributed(ks2), "c1_count")).toBe(entrance2.id);

      // option B: a device that measures energy by itself never goes straight into a place -- a supply point is made
      // there (with its code) and the device installed at it; a sensor with no supply of its own may go anywhere
      const ks3 = await device("ks3000_lora", ["energy_a_plus", "voltage_u1"]);
      const refused = await call(`/devices/${ks3}/installation`, "PUT", { asset_id: bldg.id });
      expect(refused.status).toBe(409);
      expect(((await refused.json()) as { code: string }).code).toBe("needs_supply_point");
      expect((await call(`/devices/${ks3}/installation`, "PUT", { asset_id: bldg.id, supply: { name: "Lab panel", type: "hydrometer" } })).status).toBe(400);
      expect((await call(`/devices/${ks3}/installation`, "PUT", { asset_id: bldg.id, supply: { name: "Lab panel", type: "electrical_panel", code: "qd w1" } })).status).toBe(200);
      const [lab] = await pg`select id, category, code, parent_asset_id from assets where organization_id = ${org} and asset_name = 'Lab panel'`;
      expect(lab).toMatchObject({ category: "supply", code: "QD-W1", parent_asset_id: bldg.id });
      expect((await attributed(ks3)).every((r: { asset_id: string | null }) => r.asset_id === lab.id)).toBe(true);
      const am = await device("am103", ["air_temp"]);
      expect((await call(`/devices/${am}/installation`, "PUT", { asset_id: bldg.id })).status).toBe(200);
    } finally {
      await pg`delete from devices where organization_id = ${org}`;
      await pg`delete from inventory.items where organization_id = ${org}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg`delete from auth.user where id = ${owner}`;
      await pg.close({ timeout: 1 });
    }
  });
});
