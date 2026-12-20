// D106: how an electrical panel is modelled -- the main panel of a building, measuring the building's main inlet.
//
//   Bloco A (place: building)
//   └─ QGBT Bloco A (D129: a supply point -- electrical_panel; a spot of the supply network, no Inventory item)
//      ├─ Entrada principal (a supply point inside the panel -- its history survives meter swaps)
//      ├─ Circuito 1 - Iluminação (a supply point inside the panel, type circuit)
//      ├─ [variant 1] KS3000-LORA (device: sends its own data; an Inventory item) installed AT "Entrada principal"
//      └─ [variant 2] UC100 (device: the Modbus RS485 master; an Inventory item) installed ON the panel,
//            Mult-K #1, Mult-K #2 (meters, D128: the RS485 meters -- they don't send data themselves; Inventory items),
//            each UC100 channel -> a UC100 sensor whose asset is the supply point that meter measures (sensors.asset_id).
//
// Built with the same register functions the app uses, inside a transaction that is always rolled back.
import { describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("electrical panel model", () => {
  test("panel, points, a KS3000 at the main inlet, a UC100 with RS485 meters -- items, installations, attribution", async () => {
    const { ownerDb } = await import("../src/db/client");
    const { assets, devices, sensors, deviceBuses, modbusChannels, deviceInstallations } = await import("../src/db/schema");
    const { items } = await import("../src/db/inventory/schema");
    const { organization } = await import("../src/db/auth/schema");
    const { registerPlace, registerEquipment, registerSupplyPoint } = await import("../src/places/register");
    const { registerDevice } = await import("../src/devices/register");
    class Done extends Error {}
    const [org] = await ownerDb.select({ id: organization.id }).from(organization).limit(1);
    if (!org) return;
    try {
      await ownerDb.transaction(async (tx) => {
        const orgId = org.id;
        const building = await registerPlace(tx as never, { orgId, kind: "building", name: "Bloco A (test D106)", code: "ZZTEST" });
        const panel = await registerEquipment(tx as never, { orgId, name: "QGBT Bloco A", type: "electrical_panel", parentId: building.id, via: "inventory" });
        const inlet = await registerSupplyPoint(tx as never, { orgId, name: "Entrada principal - Bloco A", parentId: panel.id, utility: "energy" });
        const circuit = await registerSupplyPoint(tx as never, { orgId, name: "Circuito 1 - Iluminação", parentId: panel.id, type: "circuit" });

        // D129: the panel is a supply point (a spot of the supply network), not property: no Inventory item
        expect([panel.category, circuit.category, circuit.utility]).toEqual(["supply", "supply", "energy"]);
        const [panelItem] = await tx.select().from(items).where(eq(items.equipmentId, panel.id));
        expect(panelItem).toBeUndefined();
        // the supply point is "in" the building through the panel (one indexed path: everything in Bloco A)
        const [p] = await tx.select({ ancestors: assets.ancestors }).from(assets).where(eq(assets.id, inlet.id));
        expect(p!.ancestors).toEqual([building.id, panel.id]);

        // variant 1: a KS3000-LORA at the main inlet -- a device (its own item), installed at the supply point
        const ks = await registerDevice(tx as never, { orgId, model: "ks3000_lora", via: "devices", createdBy: null, devEui: "ffff0000d1060001", skipLimit: true });
        await tx.update(devices).set({ asset_id: inlet.id }).where(eq(devices.id, ks.id));
        const [ksItem] = await tx.select().from(items).where(eq(items.deviceId, ks.id));
        expect(ksItem).toBeTruthy();
        const inst = await tx.select().from(deviceInstallations).where(and(eq(deviceInstallations.device_id, ks.id), eq(deviceInstallations.asset_id, inlet.id)));
        expect(inst.length).toBe(1);

        // variant 2: a UC100 on the panel reading two RS485 meters (equipment), one per circuit
        const uc = await registerDevice(tx as never, { orgId, model: "uc100", via: "devices", createdBy: null, devEui: "ffff0000d1060002", skipLimit: true });
        await tx.update(devices).set({ asset_id: panel.id }).where(eq(devices.id, uc.id));
        const m1 = await registerEquipment(tx as never, { orgId, name: "Mult-K #1 (entrada)", type: "energy_meter", parentId: panel.id, via: "inventory" });
        const m2 = await registerEquipment(tx as never, { orgId, name: "Mult-K #2 (iluminação)", type: "energy_meter", parentId: panel.id, via: "inventory" });
        const [bus] = await tx.insert(deviceBuses).values({ device_id: uc.id, bus_type: "modbus_rs485", label: "RS485" }).returning();
        // each meter's quantity is a UC100 sensor attributed to the supply point that meter measures
        const [s1] = await tx.insert(sensors).values({ organization_id: orgId, device_id: uc.id, sensor_type: "energy_a_plus", device_index: 1, asset_id: inlet.id }).returning();
        const [s2] = await tx.insert(sensors).values({ organization_id: orgId, device_id: uc.id, sensor_type: "energy_a_plus", device_index: 2, asset_id: circuit.id }).returning();
        await tx.insert(modbusChannels).values([
          { device_bus_id: bus!.id, sensor_id: s1!.id, modbus_channel: 1, modbus_slave_id: 1 },
          { device_bus_id: bus!.id, sensor_id: s2!.id, modbus_channel: 2, modbus_slave_id: 2 },
        ]);
        // where each reading belongs: the sensor's own asset, else its device's (the panel)
        const where = await tx
          .select({ id: sensors.id, at: sensors.asset_id, home: devices.asset_id })
          .from(sensors)
          .innerJoin(devices, eq(devices.id, sensors.device_id))
          .where(eq(sensors.device_id, uc.id));
        const at = new Map(where.map((w) => [w.id, w.at ?? w.home]));
        expect(at.get(s1!.id)).toBe(inlet.id);
        expect(at.get(s2!.id)).toBe(circuit.id);
        // the UC100's catalog sensors (created with it) stay on the panel until each is pointed at its meter's supply point
        const others = where.filter((w) => w.id !== s1!.id && w.id !== s2!.id);
        expect(others.length).toBeGreaterThan(0);
        expect(others.every((w) => (w.at ?? w.home) === panel.id)).toBe(true);
        // the RS485 meters are property too, standing in the panel
        for (const m of [m1, m2]) {
          const [it] = await tx.select().from(items).where(eq(items.equipmentId, m.id));
          expect(it?.assetId).toBe(panel.id);
        }
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    }
  });
});
