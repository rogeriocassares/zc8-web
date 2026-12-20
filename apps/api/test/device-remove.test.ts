// D143: one device, one delete -- its Inventory item goes with it (from Devices or from Inventory), and a copy on a network
// server zc8 can't delete on (ThingPark) comes back as a note. Throwaway org; no real network server is ever called (the
// ChirpStack path is covered by the client; here the only mirror row is ThingPark's).
import { describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { randomBytes } from "node:crypto";

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("device delete cascades (local database)", () => {
  test("device + item together; a ThingPark copy is reported, not deleted there", async () => {
    const pg = new SQL(url!, { max: 1 });
    const tag = randomBytes(3).toString("hex");
    const org = Bun.randomUUIDv7();
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz remove', ${`zz-rm-${tag}`}, now())`;
    try {
      const { ownerDb } = await import("../src/db/client");
      const { registerDevice } = await import("../src/devices/register");
      const { removeDevice } = await import("../src/devices/remove");
      const mk = (eui: string) => ownerDb.transaction((tx) => registerDevice(tx as never, { orgId: org, model: "em300_di", via: "devices", createdBy: null, devEui: eui, skipLimit: true }));
      // 1. from Devices: the device and its item
      const a = await mk(`ffff${tag}00d14301`.slice(0, 16));
      expect((await pg`select count(*)::int n from inventory.items where device_id = ${a.id}`)[0].n).toBe(1);
      const ra = await removeDevice(org, a.id);
      expect(ra.ok).toBe(true);
      expect((await pg`select count(*)::int n from devices where id = ${a.id}`)[0].n).toBe(0);
      expect((await pg`select count(*)::int n from inventory.items where organization_id = ${org}`)[0].n).toBe(0);
      // 2. a ThingPark copy: its mirror row goes, the note says to delete it in ThingPark
      const eui = `ffff${tag}00d14302`.slice(0, 16);
      const b = await mk(eui);
      const [srv] = await pg`insert into lns.servers (organization_id, name, provider, api_url, api_key_enc) values (${org}, 'tp test', 'thingpark', 'https://example.invalid', 'x') returning id`;
      const [app] = await pg`insert into lns.applications (organization_id, server_id, external_id, name) values (${org}, ${srv.id}, 'thingpark', 'tp') returning id`;
      const [prof] = await pg`insert into lns.device_profiles (organization_id, server_id, external_id, name) values (${org}, ${srv.id}, 'p', 'p') returning id`;
      await pg`insert into lns.devices (organization_id, server_id, application_id, device_profile_id, dev_eui, name, registry_device_id) values (${org}, ${srv.id}, ${app.id}, ${prof.id}, ${eui}, 'b', ${b.id})`;
      const rb = await removeDevice(org, b.id);
      expect(rb.ok).toBe(true);
      if (rb.ok) expect(rb.removed[0]).toMatchObject({ provider: "thingpark", deleted: false });
      expect((await pg`select count(*)::int n from lns.devices where dev_eui = ${eui}`)[0].n).toBe(0);
      expect((await pg`select count(*)::int n from devices where id = ${b.id}`)[0].n).toBe(0);
      // 3. unknown device
      expect((await removeDevice(org, Bun.randomUUIDv7())).ok).toBe(false);
    } finally {
      await pg`delete from auth.organization where id = ${org}`;
      await pg.close({ timeout: 1 });
    }
  });
});
