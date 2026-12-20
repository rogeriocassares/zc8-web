// Moving a LoRaWAN device between network servers (ChirpStack <-> ThingPark): the link moves to the new server's device,
// the old server is never touched, and commands follow the link. No real network server is called: the target already
// mirrors the DevEUI (the "found there" path), and a create without the AppKey is refused before any call.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("LoRaWAN device move between network servers", () => {
  test("relinks to the new server, keeps the downlink port, refuses a create without keys", async () => {
    const pg = new SQL(url!, { max: 1 });
    const org = Bun.randomUUIDv7(), admin = Bun.randomUUIDv7();
    const slug = `zz-lnsmove-${org.slice(-6)}`;
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz lns move', ${slug}, now())`;
    await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${admin}, 'A', ${`${slug}@example.com`}, true, now(), now())`;
    try {
      const orgAdmin = await import("../src/access/org-admin");
      mock.module("../src/access/org-admin", () => ({ ...orgAdmin, requireOrgAdmin: async () => ({ org: { id: org, name: "zz", slug }, userId: admin, isPlatformAdmin: false }) }));
      const { lnsRoutes } = await import("../src/routes/lns");
      const { lnsLink } = await import("../src/lns/engine");
      const { encryptSecret } = await import("../src/lib/secrets");
      const call = async (method: string, path: string, body?: unknown) => {
        const r = await lnsRoutes.handle(new Request(`http://localhost/api/orgs/${slug}/lns${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
        return { status: r.status, body: (await r.json()) as Record<string, unknown> };
      };
      const devEui = `ffee${org.replace(/-/g, "").slice(-12)}`;
      const [cs] = await pg`insert into lns.servers (organization_id, name, provider, api_url, api_key_enc) values (${org}, 'zz ChirpStack (fake)', 'chirpstackv4', 'http://127.0.0.1:9', ${encryptSecret("x")}) returning id`;
      const [tp] = await pg`insert into lns.servers (organization_id, name, provider, api_url, api_key_enc) values (${org}, 'zz ThingPark (fake)', 'thingpark', 'http://127.0.0.1:9', ${encryptSecret("x")}) returning id`;
      const [csApp] = await pg`insert into lns.applications (organization_id, server_id, external_id, name) values (${org}, ${cs.id}, 'app', 'app') returning id`;
      const [tpApp] = await pg`insert into lns.applications (organization_id, server_id, external_id, name) values (${org}, ${tp.id}, 'thingpark', 'tp') returning id`;
      const [dev] = await pg`insert into devices (organization_id, device_model, device_type, dev_eui) values (${org}, 'em320_th', 'lorawan', ${devEui}) returning id, organization_id, dev_eui`;
      const [old] = await pg`insert into lns.devices (organization_id, server_id, application_id, dev_eui, name, registry_device_id, downlink_f_port) values (${org}, ${cs.id}, ${csApp.id}, ${devEui}, 'zz em320', ${dev.id}, 85) returning id`;

      expect(((await call("GET", `/registry-devices/${dev.id}`)).body.link as { serverId: string }).serverId).toBe(cs.id);
      // ThingPark defaults: without a profile and without a default, a create is refused before any call
      const noProfile = await call("POST", `/servers/${tp.id}/thingpark/devices`, { devEui: "ffee000000000099", name: "x", appKey: "00112233445566778899aabbccddeeff" });
      expect(noProfile.status).toBe(400);
      expect(String(noProfile.body.error)).toContain("default");
      expect((await call("PATCH", `/servers/${tp.id}`, { tpDefaultProfileId: "LORA/GenericA.1.0.3a_AU915", tpDefaultProfileName: "Generic A 1.0.3a AU915", tpDefaultConnectionId: "conn-1", tpDefaultConnectionName: "zc8" })).status).toBe(200);
      const [defs] = await pg`select tp_default_profile_id p, tp_default_connection_id c from lns.servers where id = ${tp.id}`;
      expect(defs).toEqual({ p: "LORA/GenericA.1.0.3a_AU915", c: "conn-1" });
      // not on ThingPark yet and no AppKey: refused before calling it
      const noKey = await call("POST", `/registry-devices/${dev.id}/move`, { serverId: tp.id, thingpark: { profileId: "p" } });
      expect(noKey.status).toBe(400);
      expect(String(noKey.body.error)).toContain("AppKey");
      expect((await call("POST", `/registry-devices/${dev.id}/move`, { serverId: cs.id })).status).toBe(409); // already there
      // a copy without keys is refused like a move (no call made)
      expect((await call("POST", `/registry-devices/${dev.id}/move`, { serverId: tp.id, copyOnly: true, thingpark: { profileId: "p" } })).status).toBe(400);

      // keys kept by zc8: write-only (the GET says what is set, never a value), stored encrypted
      expect((await call("PUT", `/registry-devices/${dev.id}/keys`, { activation: "abp", devAddr: "26011234" })).status).toBe(400);
      const abp = await call("PUT", `/registry-devices/${dev.id}/keys`, { activation: "abp", devAddr: "26011234", nwkSKey: "00112233445566778899aabbccddeeff", appSKey: "ffeeddccbbaa99887766554433221100" });
      expect(abp.status).toBe(200);
      const status = (await call("GET", `/registry-devices/${dev.id}`)).body.keys as Record<string, unknown>;
      expect(status).toMatchObject({ activation: "abp", devAddr: "26011234" });
      expect(JSON.stringify(status)).not.toContain("00112233445566778899aabbccddeeff");
      const [stored] = await pg`select nwk_s_key_enc from lns.device_keys where registry_device_id = ${dev.id}`;
      expect(stored.nwk_s_key_enc).not.toContain("00112233445566778899aabbccddeeff");
      // kept ABP keys to ThingPark: refused before any call (its ABP API fields aren't verified)
      const abpTp = await call("POST", `/registry-devices/${dev.id}/move`, { serverId: tp.id, copyOnly: true });
      expect(abpTp.status).toBe(400);
      expect(String(abpTp.body.error)).toContain("ABP");
      // standard profiles are ChirpStack's; ThingPark's MQTT connection needs a public mqtts:// address
      expect((await call("POST", `/servers/${tp.id}/standard-profiles`, {})).status).toBe(400);
      const conn = await call("POST", `/servers/${tp.id}/thingpark/connection`);
      expect(conn.status).toBe(400);
      expect(String(conn.body.error)).toContain("mqtts://");
      // default profiles per version + activation
      expect((await call("PATCH", `/servers/${cs.id}`, { defaultProfiles: { "1.0.3:otaa": { id: "p1", name: "P1" } } })).status).toBe(200);
      expect((await call("PATCH", `/servers/${cs.id}`, { defaultProfiles: { "1.1:otaa": { id: "p1", name: "P1" } } })).status).not.toBe(200);
      const [dp] = await pg`select default_profiles from lns.servers where id = ${cs.id}`;
      expect(dp.default_profiles).toEqual({ "1.0.3:otaa": { id: "p1", name: "P1" } });

      // ThingPark already mirrors the DevEUI (synced from it): the move only relinks; ChirpStack is left as it is
      const [mirror] = await pg`insert into lns.devices (organization_id, server_id, application_id, dev_eui, name) values (${org}, ${tp.id}, ${tpApp.id}, ${devEui}, 'zz em320') returning id`;
      expect((await lnsLink(dev))!.server.id).toBe(cs.id); // before: the linked one, not the other mirror
      // a copy where the device already is: refused (Move switches to it)
      expect((await call("POST", `/registry-devices/${dev.id}/move`, { serverId: tp.id, copyOnly: true })).status).toBe(409);
      const moved = await call("POST", `/registry-devices/${dev.id}/move`, { serverId: tp.id });
      expect(moved.status).toBe(200);
      expect(moved.body.created).toBe(false);
      const rows = await pg`select id, registry_device_id, downlink_f_port from lns.devices where dev_eui = ${devEui} order by id`;
      expect(rows.find((r: { id: string }) => r.id === old.id)).toMatchObject({ registry_device_id: null }); // still there, unlinked
      expect(rows.find((r: { id: string }) => r.id === mirror.id)).toMatchObject({ registry_device_id: dev.id, downlink_f_port: 85 });
      expect((await lnsLink(dev))!.server.id).toBe(tp.id); // commands follow the link
      const after = (await call("GET", `/registry-devices/${dev.id}`)).body as { link: { provider: string }; alsoOn: { serverId: string }[] };
      expect(after.link.provider).toBe("thingpark");
      expect(after.alsoOn.map((x) => x.serverId)).toEqual([cs.id]);
    } finally {
      await pg`delete from devices where organization_id = ${org}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg`delete from auth.user where id = ${admin}`;
      await pg.close({ timeout: 1 });
    }
  });
});
