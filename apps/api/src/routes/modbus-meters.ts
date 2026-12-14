// D109: meters on a UC100's RS-485 bus, applied from a meter profile (src/modbus/profiles.ts). Adding a meter writes, in
// one transaction: one sensor per channel value (its sensor type, attributed to the measurement point the meter measures),
// its modbus_channels rows (offset, scale, exponent, transform for the parser) and the UC100's desired settings (RS-485
// port + channels with names). Nothing is sent: the device's settings are applied from its Commands panel (D33).
//   GET    /api/modbus-profiles                                  the profile catalog
//   GET    /api/orgs/:org/devices/:id/modbus-meters              this UC100's meters (by slave id)
//   POST   /api/orgs/:org/devices/:id/modbus-meters/plan         { profile, slaveId, registers? } -> channels (no write)
//   POST   /api/orgs/:org/devices/:id/modbus-meters              { profile, slaveId, registers?, meterId?, meterName?, pointId? }
//   DELETE /api/orgs/:org/devices/:id/modbus-meters/:slave       its sensors, channel rows and channels in the desired settings
import { Elysia, t } from "elysia";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/client";
import { assets, deviceBuses, modbusChannels, sensors } from "../db/schema";
import { deviceConfigs } from "../db/lns/schema";
import { isDenied, resolveAccess } from "../access/guard";
import { deviceAccess } from "./device-commands";
import { PROFILES, PlanError, planMeter, profileByCode, settingsChannels, type PlannedChannel } from "../modbus/profiles";
import { PlaceError, registerEquipment } from "../places/register";

type Set = { status?: number | string };
const fail = (set: Set, status: number, error: string) => {
  set.status = status;
  return { error };
};
type Doc = Record<string, unknown> & { modbus_channels?: { channel_id: number; slave_id: number; name?: string }[] };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function desiredSettings(tx: Tx | typeof db, deviceId: string) {
  const [row] = await tx.select().from(deviceConfigs).where(and(eq(deviceConfigs.registryDeviceId, deviceId), eq(deviceConfigs.kind, "settings")));
  return row ?? null;
}

async function saveSettings(tx: Tx, orgId: string, deviceId: string, prev: Awaited<ReturnType<typeof desiredSettings>>, desired: Doc, userId: string) {
  const values = { desired, desiredVersion: (prev?.desiredVersion ?? 0) + 1, updatedBy: userId, updatedAt: new Date() };
  if (prev) await tx.update(deviceConfigs).set(values).where(eq(deviceConfigs.id, prev.id));
  else await tx.insert(deviceConfigs).values({ organizationId: orgId, registryDeviceId: deviceId, kind: "settings", ...values });
}

// Channel numbers taken on this UC100: the desired settings' channels and any channel row.
async function usedChannels(tx: Tx | typeof db, deviceId: string) {
  const doc = ((await desiredSettings(tx, deviceId))?.desired ?? {}) as Doc;
  const rows = await tx
    .select({ ch: modbusChannels.modbus_channel, slave: modbusChannels.modbus_slave_id })
    .from(modbusChannels)
    .innerJoin(deviceBuses, eq(deviceBuses.id, modbusChannels.device_bus_id))
    .where(eq(deviceBuses.device_id, deviceId));
  const used = new Set<number>([...(doc.modbus_channels ?? []).map((c) => c.channel_id), ...rows.map((r) => r.ch)]);
  const slaves = new Set<number>([...(doc.modbus_channels ?? []).map((c) => c.slave_id), ...rows.map((r) => r.slave)]);
  return { doc, used, slaves };
}

const isUC100 = (model: string) => model === "uc100";
const PLAN_BODY = { profile: t.String({ maxLength: 60 }), slaveId: t.Integer({ minimum: 1, maximum: 247 }), registers: t.Optional(t.Array(t.String({ maxLength: 60 }), { maxItems: 32 })) };
const idP = t.Object({ org: t.String(), id: t.String({ format: "uuid" }) });

export const modbusMeterRoutes = new Elysia()
  .get(
    "/api/modbus-profiles",
    async ({ request, set }) => {
      const a = await resolveAccess(request, ["devices"]);
      if (isDenied(a)) return fail(set, a.status, a.error);
      return PROFILES;
    },
    { detail: { summary: "Meter profiles: what a UC100 can read from each RS-485 meter model", tags: ["devices"] } },
  )
  .get(
    "/api/orgs/:org/devices/:id/modbus-meters",
    async ({ request, set, params }) => {
      const ctx = await deviceAccess(request, set, params.org, params.id, false);
      if ("error" in ctx) return ctx;
      const doc = ((await desiredSettings(db, ctx.device.id))?.desired ?? {}) as Doc;
      const rows = await db
        .select({
          channel: modbusChannels.modbus_channel,
          offset: modbusChannels.register_offset,
          slave: modbusChannels.modbus_slave_id,
          profile: modbusChannels.profile,
          registerKey: modbusChannels.register_key,
          meterId: modbusChannels.meter_asset_id,
          sensorId: sensors.id,
          sensorType: sensors.sensor_type,
          pointId: sensors.asset_id,
        })
        .from(modbusChannels)
        .innerJoin(deviceBuses, eq(deviceBuses.id, modbusChannels.device_bus_id))
        .innerJoin(sensors, eq(sensors.id, modbusChannels.sensor_id))
        .where(eq(deviceBuses.device_id, ctx.device.id));
      const ids = [...new Set(rows.flatMap((r) => [r.meterId, r.pointId]).filter((x): x is string => !!x))];
      const names = new Map((ids.length ? await db.select({ id: assets.id, name: assets.asset_name }).from(assets).where(inArray(assets.id, ids)) : []).map((a) => [a.id, a.name]));
      const slaves = [...new Set([...rows.map((r) => r.slave), ...(doc.modbus_channels ?? []).map((c) => c.slave_id)])].sort((x, y) => x - y);
      return {
        canSend: ctx.canSend,
        serial: { baudRate: doc.serial_baud_rate ?? null, dataBits: doc.serial_data_bits ?? null, stopBits: doc.serial_stop_bits ?? null, parity: doc.serial_parity ?? null },
        meters: slaves.map((slave) => {
          const mine = rows.filter((r) => r.slave === slave);
          const meterId = mine.find((r) => r.meterId)?.meterId ?? null;
          return {
            slaveId: slave,
            profile: mine.find((r) => r.profile)?.profile ?? null,
            meter: meterId ? { id: meterId, name: names.get(meterId) ?? "" } : null,
            channels: (doc.modbus_channels ?? []).filter((c) => c.slave_id === slave),
            values: mine
              .map((r) => ({ channel: r.channel, offset: r.offset, registerKey: r.registerKey, sensorId: r.sensorId, sensorType: r.sensorType, point: r.pointId ? { id: r.pointId, name: names.get(r.pointId) ?? "" } : null }))
              .sort((x, y) => x.channel - y.channel || x.offset - y.offset),
          };
        }),
      };
    },
    { params: idP, detail: { summary: "A UC100's meters", tags: ["devices"] } },
  )
  .post(
    "/api/orgs/:org/devices/:id/modbus-meters/plan",
    async ({ request, set, params, body }) => {
      const ctx = await deviceAccess(request, set, params.org, params.id, false);
      if ("error" in ctx) return ctx;
      if (!isUC100(ctx.device.device_model)) return fail(set, 400, "meters are read by a UC100");
      const p = profileByCode(body.profile);
      if (!p) return fail(set, 400, "unknown profile");
      const { used } = await usedChannels(db, ctx.device.id);
      try {
        return { channels: planMeter(p, body.slaveId, used, body.registers) };
      } catch (e) {
        if (e instanceof PlanError) return fail(set, 400, e.message);
        throw e;
      }
    },
    { params: idP, body: t.Object(PLAN_BODY), detail: { summary: "Plan a meter's UC100 channels (nothing is written)", tags: ["devices"] } },
  )
  .post(
    "/api/orgs/:org/devices/:id/modbus-meters",
    async ({ request, set, params, body }) => {
      const ctx = await deviceAccess(request, set, params.org, params.id, true);
      if ("error" in ctx) return ctx;
      const { a, device } = ctx;
      if (!isUC100(device.device_model)) return fail(set, 400, "meters are read by a UC100");
      const p = profileByCode(body.profile);
      if (!p) return fail(set, 400, "unknown profile");
      try {
        return await db.transaction(async (tx) => {
          const prev = await desiredSettings(tx, device.id);
          const { doc, used, slaves } = await usedChannels(tx, device.id);
          if (slaves.has(body.slaveId)) throw new PlanError(`slave id ${body.slaveId} is already read on this bus`);
          // one RS-485 port: every meter on the bus must use the same serial settings
          const serial = { serial_baud_rate: p.serial.baudRate, serial_data_bits: p.serial.dataBits, serial_stop_bits: p.serial.stopBits, serial_parity: p.serial.parity };
          if (doc.serial_baud_rate !== undefined && (doc.modbus_channels ?? []).length && Object.entries(serial).some(([k, v]) => doc[k] !== v))
            throw new PlanError(`this bus runs at ${doc.serial_baud_rate} ${doc.serial_data_bits}/${doc.serial_stop_bits}/${doc.serial_parity}; ${p.model} is set to ${p.serial.baudRate} ${p.serial.dataBits}/${p.serial.stopBits}/${p.serial.parity} -- set the meter to the bus's settings first`);
          const plan: PlannedChannel[] = planMeter(p, body.slaveId, used, body.registers);

          // the point it measures (a measurement point) and the meter itself (equipment, an Inventory item)
          if (body.pointId) {
            const [pt] = await tx.select({ c: assets.category }).from(assets).where(and(eq(assets.id, body.pointId), eq(assets.organization_id, a.orgId)));
            if (pt?.c !== "point") throw new PlanError("pointId must be a measurement point");
          }
          let meterId = body.meterId ?? null;
          if (meterId) {
            const [m] = await tx.select({ c: assets.category }).from(assets).where(and(eq(assets.id, meterId), eq(assets.organization_id, a.orgId)));
            if (m?.c !== "equipment") throw new PlanError("meterId must be equipment");
          } else if (body.meterName?.trim()) {
            const m = await registerEquipment(tx as never, { orgId: a.orgId, name: body.meterName, type: p.equipmentType, parentId: device.asset_id ?? null, via: "registry", createdBy: a.userId, note: `${p.model} on ${device.dev_eui ?? device.id} (slave ${body.slaveId})` });
            meterId = m.id;
          }

          let [bus] = await tx.select({ id: deviceBuses.id }).from(deviceBuses).where(and(eq(deviceBuses.device_id, device.id), eq(deviceBuses.bus_type, "modbus_rs485")));
          if (!bus) [bus] = await tx.insert(deviceBuses).values({ device_id: device.id, bus_type: "modbus_rs485", label: "RS-485" }).returning({ id: deviceBuses.id });
          let created = 0;
          for (const c of plan)
            for (const v of c.values) {
              if (!v.sensorType) continue; // a scale register: read for the others, no sensor of its own
              const [s] = await tx
                .insert(sensors)
                .values({ organization_id: a.orgId, device_id: device.id, sensor_type: v.sensorType, device_index: c.channel * 10 + v.offset, sensor_name: `${p.model} #${body.slaveId} ${v.registerKey}`, asset_id: body.pointId ?? null })
                .returning({ id: sensors.id });
              await tx.insert(modbusChannels).values({
                device_bus_id: bus!.id,
                sensor_id: s!.id,
                modbus_channel: c.channel,
                modbus_slave_id: body.slaveId,
                register_offset: v.offset,
                scale: v.scale ?? null,
                exponent_channel: v.exponentChannel ?? null,
                transform: v.transform ?? null,
                profile: p.code,
                register_key: v.registerKey,
                meter_asset_id: meterId,
              });
              created++;
            }
          const next: Doc = { ...doc, ...serial, modbus_channels: [...(doc.modbus_channels ?? []), ...settingsChannels(plan)].sort((x, y) => x.channel_id - y.channel_id) };
          await saveSettings(tx, a.orgId, device.id, prev, next, a.userId);
          set.status = 201;
          return { channels: plan, sensors: created, meterId };
        });
      } catch (e) {
        if (e instanceof PlanError || e instanceof PlaceError) return fail(set, 400, e.message);
        throw e;
      }
    },
    {
      params: idP,
      body: t.Object({ ...PLAN_BODY, meterId: t.Optional(t.String({ format: "uuid" })), meterName: t.Optional(t.String({ maxLength: 120 })), pointId: t.Optional(t.String({ format: "uuid" })) }),
      detail: { summary: "Add a meter to a UC100 from a profile (writes the desired settings; sends nothing)", tags: ["devices"] },
    },
  )
  .delete(
    "/api/orgs/:org/devices/:id/modbus-meters/:slave",
    async ({ request, set, params }) => {
      const ctx = await deviceAccess(request, set, params.org, params.id, true);
      if ("error" in ctx) return ctx;
      const slave = Number(params.slave);
      return db.transaction(async (tx) => {
        const rows = await tx
          .select({ sensorId: modbusChannels.sensor_id })
          .from(modbusChannels)
          .innerJoin(deviceBuses, eq(deviceBuses.id, modbusChannels.device_bus_id))
          .where(and(eq(deviceBuses.device_id, ctx.device.id), eq(modbusChannels.modbus_slave_id, slave)));
        if (rows.length) await tx.delete(sensors).where(inArray(sensors.id, rows.map((r) => r.sensorId))); // cascades to the channel rows
        const prev = await desiredSettings(tx, ctx.device.id);
        const doc = (prev?.desired ?? {}) as Doc;
        const left = (doc.modbus_channels ?? []).filter((c) => c.slave_id !== slave);
        if (prev && left.length !== (doc.modbus_channels ?? []).length) await saveSettings(tx, ctx.a.orgId, ctx.device.id, prev, { ...doc, modbus_channels: left }, ctx.a.userId);
        return { sensors: rows.length, channels: (doc.modbus_channels ?? []).length - left.length };
      });
    },
    { params: t.Object({ org: t.String(), id: t.String({ format: "uuid" }), slave: t.Numeric({ minimum: 1, maximum: 247 }) }), detail: { summary: "Remove a meter from a UC100", tags: ["devices"] } },
  );

