// Command engine (DECISIONS.md D33) end to end against a fake ChirpStack (gRPC-web on localhost):
// job -> enqueue -> txack/ack/uplink events (simulated as services/input/lns would write them) ->
// next step / retry / done. Nothing reaches a real network server; every row is removed after.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, desc, eq } from "drizzle-orm";
import * as dev from "@chirpstack/chirpstack-api/api/device_pb";
import { ownerDb as db } from "../src/db/client";
import { organization } from "../src/db/auth/schema";
import { devices } from "../src/db/schema";
import { items } from "../src/db/inventory/schema";
import { commandJobs, deviceConfigs, lnsApplications, lnsDevices, lnsDownlinks, lnsServers, lnsUplinks, meterCommands, meterUplinks, modelCapabilities } from "../src/db/lns/schema";
import { encryptSecret } from "../src/lib/secrets";
import { applySettings, cancelJob, processDeviceForTest, sendCommand, startRotation } from "../src/lns/engine";
import { SEED_ORG } from "../scripts/seed-identity";

// ---- fake ChirpStack ----
const enqueued: { devEui: string; fPort: number; hex: string; confirmed: boolean; id: string }[] = [];
const inQueue = new Set<string>();
function grpcWeb(msg: { serializeBinary(): Uint8Array }) {
  const body = msg.serializeBinary();
  const trailer = new TextEncoder().encode("grpc-status:0\r\n");
  const out = new Uint8Array(5 + body.length + 5 + trailer.length);
  new DataView(out.buffer).setUint32(1, body.length);
  out.set(body, 5);
  out[5 + body.length] = 0x80;
  new DataView(out.buffer).setUint32(5 + body.length + 1, trailer.length);
  out.set(trailer, 10 + body.length);
  return new Response(out, { headers: { "content-type": "application/grpc-web+proto" } });
}
const fake = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    const buf = new Uint8Array(await req.arrayBuffer()).subarray(5);
    if (path === "/api.DeviceService/Enqueue") {
      const item = dev.EnqueueDeviceQueueItemRequest.deserializeBinary(buf).getQueueItem()!;
      const id = `q-${enqueued.length + 1}`;
      enqueued.push({ devEui: item.getDevEui(), fPort: item.getFPort(), hex: Buffer.from(item.getData_asU8()).toString("hex"), confirmed: item.getConfirmed(), id });
      inQueue.add(id);
      const res = new dev.EnqueueDeviceQueueItemResponse();
      res.setId(id);
      return grpcWeb(res);
    }
    if (path === "/api.DeviceService/GetQueue") {
      const res = new dev.GetDeviceQueueItemsResponse();
      res.setResultList([...inQueue].map((id) => {
        const i = new dev.DeviceQueueItem();
        i.setId(id);
        return i;
      }));
      return grpcWeb(res);
    }
    return new Response("not found", { status: 404 });
  },
});

let orgId = "";
let serverId = "";
const created: string[] = [];
let savedFrame: unknown = null;
let savedPort: number | null = null;

async function testDevice(model: string, devEui: string) {
  const [d] = await db.insert(devices).values({ organization_id: orgId, device_model: model, device_type: "lorawan", dev_eui: devEui, serial_number: "engine-test" }).returning();
  created.push(d!.id);
  const [app] = await db.select().from(lnsApplications).where(eq(lnsApplications.serverId, serverId));
  const [l] = await db.insert(lnsDevices).values({ organizationId: orgId, serverId, applicationId: app!.id, devEui, name: `engine-test-${model}`, registryDeviceId: d!.id }).returning();
  return { device: d!, lns: l! };
}
const lastDownlink = async (deviceId: string) => (await db.select().from(lnsDownlinks).where(eq(lnsDownlinks.registryDeviceId, deviceId)).orderBy(desc(lnsDownlinks.createdAt)).limit(1))[0]!;
const job = async (id: string) => (await db.select().from(commandJobs).where(eq(commandJobs.id, id)))[0]!;
// What services/input/lns writes on txack / ack / up.
const markSent = (id: string, at = new Date()) => db.update(lnsDownlinks).set({ status: "sent", sentAt: at }).where(eq(lnsDownlinks.id, id));
const markDelivered = (id: string) => db.update(lnsDownlinks).set({ status: "delivered", ackedAt: new Date() }).where(eq(lnsDownlinks.id, id));
const uplink = (lnsDeviceId: string, devEui: string, sensorTypes: string[]) =>
  db.insert(lnsUplinks).values({ organizationId: orgId, serverId, lnsDeviceId, devEui, receivedAt: new Date(Date.now() + 1000), sensorTypes });

beforeAll(async () => {
  const [org] = await db.select().from(organization).where(eq(organization.slug, SEED_ORG));
  orgId = org!.id;
  const [srv] = await db
    .insert(lnsServers)
    .values({ organizationId: orgId, name: "engine-test (fake)", apiUrl: `http://localhost:${fake.port}`, apiKeyEnc: encryptSecret("test-key"), tenantId: "t", mqttUrl: "tcp://fake:1883" })
    .returning();
  serverId = srv!.id;
  await db.insert(lnsApplications).values({ organizationId: orgId, serverId, externalId: "app-1", name: "engine-test" });
  const [cap] = await db.select().from(modelCapabilities).where(eq(modelCapabilities.deviceModel, "ks3000_lora"));
  savedFrame = cap?.measurementFrame ?? null;
  savedPort = cap?.downlinkFPort ?? null;
});

afterAll(async () => {
  await db.delete(lnsServers).where(eq(lnsServers.id, serverId)); // cascades the lns rows
  for (const id of created) {
    await db.delete(items).where(eq(items.deviceId, id)); // the item the database made for it (D86)
    await db.delete(devices).where(eq(devices.id, id)); // cascades configs/jobs
  }
  await db.update(modelCapabilities).set({ measurementFrame: savedFrame as never, downlinkFPort: savedPort }).where(eq(modelCapabilities.deviceModel, "ks3000_lora"));
  fake.stop(true);
});

describe("command engine", () => {
  test("a confirmed command waits for the device's ack", async () => {
    const { device } = await testDevice("uc300", "fffe000000000001");
    const r = await sendCommand({ device, userId: null, source: "manual", name: "reboot" });
    expect(r.kind).toBe("job");
    const sent = enqueued.at(-1)!;
    expect(sent).toMatchObject({ devEui: "fffe000000000001", fPort: 85, hex: "ff10ff", confirmed: true });
    const dl = await lastDownlink(device.id);
    expect(dl.status).toBe("queued");
    expect(dl.queueItemId).toBe(sent.id);

    await markSent(dl.id);
    await processDeviceForTest(device.id);
    if (r.kind !== "job") throw new Error("unreachable");
    expect((await job(r.job.id)).status).toBe("running"); // transmitted, not yet acknowledged

    await markDelivered(dl.id);
    await processDeviceForTest(device.id);
    expect((await job(r.job.id)).status).toBe("done");
  });

  test("settings send only the diff, packed, and record the applied version", async () => {
    const { device } = await testDevice("uc300", "fffe000000000002");
    await db.insert(deviceConfigs).values({ organizationId: orgId, registryDeviceId: device.id, kind: "settings", desired: { collection_interval: 300, report_interval: 600 } });
    const j = await applySettings({ device, userId: null, source: "manual" });
    expect(j!.steps).toHaveLength(1); // two commands, one downlink
    expect(enqueued.at(-1)!.hex).toBe("ff022c01ff035802");
    await markDelivered((await lastDownlink(device.id)).id);
    await processDeviceForTest(device.id);
    expect((await job(j!.id)).status).toBe("done");
    const [cfg] = await db.select().from(deviceConfigs).where(eq(deviceConfigs.registryDeviceId, device.id));
    expect(cfg!.appliedVersion).toBe(1);
    // Nothing changed since: applying again sends nothing.
    expect(await applySettings({ device, userId: null, source: "manual" })).toBeNull();
  });

  test("a rotation advances when the uplink carries the page, retries when it doesn't", async () => {
    // D109: the KS-3000's selection is Kron's ASCII CFG command, 10 quantities per page, on the model's downlink port
    const [cap] = await db.select().from(modelCapabilities).where(eq(modelCapabilities.deviceModel, "ks3000_lora"));
    if (cap) await db.update(modelCapabilities).set({ downlinkFPort: 7 }).where(eq(modelCapabilities.deviceModel, "ks3000_lora"));
    else await db.insert(modelCapabilities).values({ deviceModel: "ks3000_lora", downlinkFPort: 7 });
    const { device, lns } = await testDevice("ks3000_lora", "fffe000000000003");
    const rotating = ["current_i1", "current_i2", "current_i3", "voltage_u1", "voltage_u2", "voltage_u3", "power_p1", "power_p2", "power_p3", "current_i_avg"];
    await db.insert(deviceConfigs).values({ organizationId: orgId, registryDeviceId: device.id, kind: "measurements", desired: { pinned: ["power_p_total"], rotating, intervalMin: 15, tp: 1, tc: 40, tl: 0 } });
    const j = await startRotation({ device, userId: null, source: "manual" });
    expect(j.steps.map((s) => s.expect)).toEqual([["power_p_total", ...rotating.slice(0, 9)], ["power_p_total", "current_i_avg"]]);
    const ascii = (h: string) => Buffer.from(h, "hex").toString("ascii");
    expect(enqueued.at(-1)).toMatchObject({ fPort: 7, confirmed: false });
    expect(ascii(enqueued.at(-1)!.hex)).toBe("CFG:15 34 20 22 24 10 12 14 36 38 40 1.0 40.0 0");

    const p1 = await lastDownlink(device.id);
    await markSent(p1.id, new Date(Date.now() - 500));
    await uplink(lns.id, lns.devEui, ["power_p_total", ...rotating.slice(0, 9)]);
    await processDeviceForTest(device.id); // verified -> step 2
    expect((await job(j.id)).step).toBe(1);
    await processDeviceForTest(device.id); // enqueue page 2
    expect(ascii(enqueued.at(-1)!.hex)).toBe("CFG:15 34 16 0 0 0 0 0 0 0 0 1.0 40.0 0");

    const p2 = await lastDownlink(device.id);
    await markSent(p2.id, new Date(Date.now() - 500));
    await uplink(lns.id, lns.devEui, ["power_p_total", ...rotating.slice(0, 9)]); // still the old page
    await uplink(lns.id, lns.devEui, ["power_p_total", ...rotating.slice(0, 9)]);
    await processDeviceForTest(device.id);
    const after = await job(j.id);
    expect(after.step).toBe(1);
    expect(after.attempts).toBe(1);
    expect(after.error).toContain("current_i_avg");
    await processDeviceForTest(device.id); // re-sends page 2
    const resent = await db.select().from(lnsDownlinks).where(and(eq(lnsDownlinks.jobId, j.id), eq(lnsDownlinks.jobStep, 1)));
    expect(resent).toHaveLength(2);
  });

  test("a KS-3000 Wi-Fi rotation: each page's selection, verified by the meter's next message, then coil 080 (D109)", async () => {
    const [d] = await db.insert(devices).values({ organization_id: orgId, device_model: "ks3000_wifi", device_type: "ip" }).returning();
    created.push(d!.id);
    await db.insert(deviceConfigs).values({ organizationId: orgId, registryDeviceId: d!.id, kind: "measurements", desired: { pinned: ["energy_a_plus"], rotating: ["voltage_u1", "voltage_u2", "voltage_u3", "current_i1", "current_i2", "current_i3", "power_p1", "power_p2", "power_p3", "power_factor"] } });
    // no serial number: no command topic
    await expect(startRotation({ device: d!, userId: null, source: "manual" })).rejects.toThrow("serial number");
    const [device] = await db.update(devices).set({ serial_number: "0000123" }).where(eq(devices.id, d!.id)).returning();
    const j = await startRotation({ device: device!, userId: null, source: "manual" });
    expect(j.steps.map((s) => s.label)).toEqual(["page 1/2: select", "page 1/2: clear the MQTT buffer (coil 080)", "page 2/2: select", "page 2/2: clear the MQTT buffer (coil 080)"]);
    const queued = async () => (await db.select().from(meterCommands).where(eq(meterCommands.registryDeviceId, device!.id)).orderBy(desc(meterCommands.createdAt)).limit(1))[0]!;
    // What services/input/lns does: publish after the meter's message, then record the meter's next readings.
    const bridgeSends = (id: string) => db.update(meterCommands).set({ status: "sent", sentAt: new Date() }).where(eq(meterCommands.id, id));
    const meterSends = (types: string[]) => db.insert(meterUplinks).values({ organizationId: orgId, registryDeviceId: device!.id, receivedAt: new Date(Date.now() + 1000), sensorTypes: types });

    let c = await queued();
    expect(c).toMatchObject({ topic: "ks-01/0000123/reply", status: "queued", jobStep: 0 });
    expect(JSON.parse(c.payload)["999-999"]).toMatchObject({ G1: "30201" }); // EA+ pinned first (address 200)
    await bridgeSends(c.id);
    await processDeviceForTest(device!.id);
    expect((await job(j.id)).step).toBe(0); // sent, not yet seen in a message
    await meterSends(j.steps[0]!.expect!);
    await processDeviceForTest(device!.id);
    expect((await job(j.id)).step).toBe(1);
    await processDeviceForTest(device!.id);
    c = await queued();
    expect(JSON.parse(c.payload)["999-999"].COIL).toBe("080");
    await bridgeSends(c.id);
    await processDeviceForTest(device!.id);
    expect((await job(j.id)).step).toBe(2); // the coil needs no verification

    // a cancelled rotation's waiting messages are never sent
    await processDeviceForTest(device!.id);
    expect((await queued()).status).toBe("queued");
    await cancelJob(orgId, j.id);
    expect((await queued()).status).toBe("cancelled");

    // the relay: one MQTT message on the same topic, queued for after the meter's next message (never sent here)
    const r = await sendCommand({ device: device!, userId: null, source: "manual", name: "relay", params: { state: 0 } });
    expect(r.kind).toBe("job");
    c = await queued();
    expect(c).toMatchObject({ topic: "ks-01/0000123/reply", status: "queued" });
    expect(JSON.parse(c.payload)["999-999"].sd1).toBe("0");
    await cancelJob(orgId, (r as { job: { id: string } }).job.id);
    expect((await queued()).status).toBe("cancelled");
  });
});
