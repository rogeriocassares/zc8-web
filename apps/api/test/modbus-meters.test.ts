// D109: meter profiles on a UC100 -- planning channels from a profile (the workbook's default channels, or chosen
// registers), and the route that writes sensors, channel rows and the desired settings. Throwaway rows, deleted after.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";
import { PROFILES, planMeter, profileByCode, typeWords } from "../src/modbus/profiles";
import vocabulary from "../src/registry/sensor-vocabulary.json";

const known = new Set(Object.keys((vocabulary as { types?: Record<string, unknown> }).types ?? vocabulary));

describe("meter profiles", () => {
  test("every profile's sensor types exist and its defaults fit a UC100", () => {
    expect(PROFILES.map((p) => p.code).sort()).toEqual(["dse8610_mkii", "dse8660_mkii", "kron_multk_ng", "kron_multk_s2", "schneider_pm5500", "schneider_pm810mg"]);
    for (const p of PROFILES) {
      for (const r of p.registers) if (r.sensorType) expect(known.has(r.sensorType)).toBe(true);
      for (const d of p.defaults) {
        if (d.sensorType) expect(known.has(d.sensorType)).toBe(true);
        expect(d.registerType).toBeGreaterThanOrEqual(0);
        expect(d.registerType).toBeLessThanOrEqual(41);
      }
      expect(p.defaults.length).toBeLessThanOrEqual(32);
    }
  });

  test("the Kron defaults: channel per workbook row, the second value of quantity 2, one sensor per type", () => {
    const plan = planMeter(profileByCode("kron_multk_s2")!, 1, new Set());
    expect(plan.map((c) => c.channel)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(plan[1]).toMatchObject({ name: "U0_V", address: 2, registerType: 13, quantity: 2 });
    expect(plan[1]!.values.map((v) => v.sensorType)).toEqual(["voltage_u_ll_avg", "voltage_u12"]);
    // channel 6 (EA+) offset 1 is ER+ -- channel 7's own register: one energy_q_plus sensor, not two
    const types = plan.flatMap((c) => c.values.map((v) => v.sensorType)).filter(Boolean);
    expect(new Set(types).size).toBe(types.length);
    expect(types).toContain("energy_a_minus");
  });

  test("a second meter takes the free channels; PM800 exponent channels follow the renumbering", () => {
    const plan = planMeter(profileByCode("schneider_pm810mg")!, 2, new Set([1, 2, 3, 4, 5, 6, 7, 8, 9]));
    expect(plan.map((c) => c.channel)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18]);
    const p = plan.find((c) => c.name === "P_ativa_total")!;
    expect(p.values[0]).toMatchObject({ sensorType: "power_p_total", scale: 1000, exponentChannel: 18 }); // Escala_F = default channel 9
    expect(plan.find((c) => c.name === "Escala_F")!.values[0]!.sensorType).toBeNull();
  });

  test("chosen registers: adjacent ones share a quantity-2 channel, scale registers come along", () => {
    const kron = planMeter(profileByCode("kron_multk_ng")!, 1, new Set(), ["U1", "U2", "U3", "EA+"]);
    expect(kron.map((c) => [c.address, c.quantity])).toEqual([[10, 2], [14, 1], [200, 1]]);
    const pm = planMeter(profileByCode("schneider_pm810mg")!, 3, new Set(), ["P_total"]);
    expect(pm.map((c) => c.name)).toEqual(["P_total", "Escala_F"]);
    expect(pm[0]!.values[0]!.exponentChannel).toBe(pm[1]!.channel);
    expect(typeWords(13)).toBe(2);
    expect(() => planMeter(profileByCode("kron_multk_ng")!, 1, new Set(), ["nope"])).toThrow();
    expect(() => planMeter(profileByCode("kron_multk_ng")!, 1, new Set(Array.from({ length: 30 }, (_, i) => i + 1)))).toThrow("no free channel");
  });
});

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("meters on a UC100 (local database)", () => {
  test("add from a profile -> sensors at the point, channel rows, desired settings; bus settings must match; remove", async () => {
    const pg = new SQL(url!, { max: 1 });
    const [org] = await pg`select id, slug from auth.organization limit 1`;
    const [owner] = await pg`select user_id from auth.member where organization_id = ${org.id} and role = 'owner' limit 1`;
    if (!owner) return void (await pg.close({ timeout: 1 }));
    const guard = await import("../src/access/guard");
    mock.module("../src/access/guard", () => ({ ...guard, resolveAccess: async () => ({ kind: "user", userId: owner.user_id, orgId: org.id, orgSlug: org.slug, role: "owner" }) }));
    const { modbusMeterRoutes } = await import("../src/routes/modbus-meters");
    const { ownerDb } = await import("../src/db/client");
    const { registerPlace, registerEquipment, registerPoint } = await import("../src/places/register");
    const { registerDevice } = await import("../src/devices/register");
    const made: string[] = [];
    let uc: { id: string } | null = null;
    try {
      const building = await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org.id, kind: "building", name: "test meters building (D109)" }));
      made.push(building.id);
      const panel = await ownerDb.transaction((tx) => registerEquipment(tx as never, { orgId: org.id, name: "test QGBT (D109)", type: "electrical_panel", parentId: building.id, via: "inventory" }));
      made.push(panel.id);
      const inlet = await ownerDb.transaction((tx) => registerPoint(tx as never, { orgId: org.id, name: "test inlet (D109)", parentId: panel.id, type: "energy" }));
      made.push(inlet.id);
      uc = await ownerDb.transaction((tx) => registerDevice(tx as never, { orgId: org.id, model: "uc100", via: "devices", createdBy: null, devEui: "ffff0000d1090001", skipLimit: true }));
      await pg`update devices set asset_id = ${panel.id} where id = ${uc.id}`;
      const call = async (method: string, path: string, body?: unknown) => {
        const r = await modbusMeterRoutes.handle(new Request(`http://localhost/api/orgs/${org.slug}/devices/${uc!.id}${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
        return { status: r.status, body: (await r.json()) as Record<string, unknown> };
      };

      const plan = await call("POST", "/modbus-meters/plan", { profile: "kron_multk_s2", slaveId: 1 });
      expect((plan.body.channels as unknown[]).length).toBe(9);

      const add = await call("POST", "/modbus-meters", { profile: "kron_multk_s2", slaveId: 1, meterName: "test Mult-K (D109)", pointId: inlet.id });
      expect(add.status).toBe(201);
      made.push(add.body.meterId as string);
      const rows = await pg`select mc.modbus_channel ch, mc.register_offset off, mc.scale, s.sensor_type, s.asset_id from modbus_channels mc join device_buses b on b.id = mc.device_bus_id join sensors s on s.id = mc.sensor_id where b.device_id = ${uc.id} order by 1, 2`;
      expect(rows.length).toBe(add.body.sensors as number);
      expect(rows.every((r: { asset_id: string }) => r.asset_id === inlet.id)).toBe(true);
      expect(rows.find((r: { ch: number; off: number }) => r.ch === 2 && r.off === 1)?.sensor_type).toBe("voltage_u12");
      const [cfg] = await pg`select desired from lns.device_configs where registry_device_id = ${uc.id} and kind = 'settings'`;
      expect(cfg.desired.serial_baud_rate).toBe(9600);
      expect(cfg.desired.serial_stop_bits).toBe(2);
      expect(cfg.desired.modbus_channels.length).toBe(9);
      expect(cfg.desired.modbus_channels[0].name).toBe("Erro_KRON");

      // the same slave twice, and a meter whose serial settings differ from the bus's, are refused
      expect((await call("POST", "/modbus-meters", { profile: "kron_multk_ng", slaveId: 1 })).status).toBe(400);
      const pm = await call("POST", "/modbus-meters", { profile: "schneider_pm810mg", slaveId: 2 });
      expect(pm.status).toBe(400);
      expect(String(pm.body.error)).toContain("bus");
      // a second Kron (same serial settings) on slave 2 takes channels 10-18
      expect((await call("POST", "/modbus-meters", { profile: "kron_multk_ng", slaveId: 2 })).status).toBe(201);
      const list = await call("GET", "/modbus-meters");
      const meters = list.body.meters as { slaveId: number; channels: { channel_id: number }[]; meter: { name: string } | null }[];
      expect(meters.map((m) => m.slaveId)).toEqual([1, 2]);
      expect(meters[1]!.channels.map((c) => c.channel_id)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18]);
      expect(meters[0]!.meter?.name).toBe("test Mult-K (D109)");

      // the supply balance sums the meter through its channel sensor (rollups.sensor_days, D109)
      await pg`update assets set utility = 'energy' where id = ${inlet.id}`;
      const [ea] = await pg`select s.id from sensors s join modbus_channels mc on mc.sensor_id = s.id where s.device_id = ${uc.id} and s.sensor_type = 'energy_a_plus' and mc.modbus_slave_id = 1`;
      for (const [day, delta] of [["2026-12-01", 10], ["2026-12-02", 12.5], ["2026-12-03", 7]] as const)
        await pg`insert into rollups.sensor_days (organization_id, sensor_id, sensor_type, day, delta) values (${org.id}, ${ea.id}, 'energy_a_plus', ${day}, ${delta})`;
      const { supplyRoutes } = await import("../src/routes/supply");
      const bal = (await (await supplyRoutes.handle(new Request("http://localhost/api/registry/v0.1/supply/balance?utility=energy&from=2026-12-01&to=2026-12-03"))).json()) as { points: { id: string; value: number | null }[] };
      expect(bal.points.find((p) => p.id === inlet.id)?.value).toBeCloseTo(29.5);

      const del = await call("DELETE", "/modbus-meters/1");
      expect(del.body.channels).toBe(9);
      const [after] = await pg`select desired from lns.device_configs where registry_device_id = ${uc.id} and kind = 'settings'`;
      expect(after.desired.modbus_channels.map((c: { slave_id: number }) => c.slave_id).every((s: number) => s === 2)).toBe(true);
    } finally {
      if (uc) await pg`delete from devices where id = ${uc.id}`;
      for (const id of made.reverse()) await pg`delete from assets where id = ${id}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
