// D109: meters on a UC100's RS-485 bus, applied from a meter profile (src/modbus/profiles.ts). Adding a meter writes, in
// one transaction: one sensor per channel value (its sensor type, attributed to the supply point the meter stands at),
// its modbus_channels rows (offset, scale, exponent, transform for the parser) and the UC100's desired settings (RS-485
// port + channels with names). Nothing is sent: the device's settings are applied from its Commands panel (D33).
//   GET    /api/modbus-profiles                                  the profile catalog
//   GET    /api/orgs/:org/devices/:id/modbus-meters              this UC100's meters (by slave id)
//   POST   /api/orgs/:org/devices/:id/modbus-meters/plan         { profile, slaveId, registers? } -> channels (no write)
//   POST   /api/orgs/:org/devices/:id/modbus-meters              { profile, slaveId, registers?, meterId?, meterName?, supplyId? }
//   DELETE /api/orgs/:org/devices/:id/modbus-meters/:slave       its sensors, channel rows and channels in the desired settings
// D140: the same from the METER's side -- its RS-485 settings live on the meter (meter_configs: model -> register profile,
// slave id, serial override, ratings); attaching a reader takes them, registers the sensor types (or adopts the channels
// the UC100 already has for that slave id), and sends the settings downlink at once.
//   POST   /api/orgs/:org/meters/:meterId/reader/plan            { deviceId } -> the channels / sensor types it would create
//   POST   /api/orgs/:org/meters/:meterId/reader                 { deviceId, send? } -> attach (+ downlink unless send=false)
//   DELETE /api/orgs/:org/meters/:meterId/reader/:deviceId       detach: its channels and sensors on that UC100
import { Elysia, t } from "elysia";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/client";
import { assets, deviceBuses, modbusChannels, sensors, meterConfigs, meterModels } from "../db/schema";
import { deviceConfigs } from "../db/lns/schema";
import { isDenied, resolveAccess } from "../access/guard";
import { deviceAccess } from "./device-commands";
import { PROFILES, PlanError, planMeter, profileByCode, settingsChannels, type PlannedChannel } from "../modbus/profiles";
import { PlaceError, registerEquipment } from "../places/register";
import { attributeDevice } from "../measure/attribute";
import { CommandError, applySettings } from "../lns/engine";
import { meterSupplyRefusal } from "../measure/supply-fit";
import { readerConflict } from "../measure/meter-reader";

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

type AddBody = { profile: string; slaveId: number; registers?: string[]; meterId?: string; meterName?: string; supplyId?: string };
type Ctx = { a: { orgId: string; userId: string }; device: { id: string; asset_id: string | null; dev_eui: string | null } };
// D109/D140: put one meter on a UC100's bus inside a transaction -- sensors, channel rows, the meter's slave id and model,
// the UC100's desired settings (RS-485 port + channels). Shared by the UC100's Add meter and the meter's Attach a reader.
async function addMeterTx(tx: Tx, ctx: Ctx, body: AddBody, p: NonNullable<ReturnType<typeof profileByCode>>) {
  const { a, device } = ctx;
  const prev = await desiredSettings(tx, device.id);
  const { doc, used, slaves } = await usedChannels(tx, device.id);
  if (slaves.has(body.slaveId)) throw new PlanError(`slave id ${body.slaveId} is already read on this bus`);
  // D130: an existing meter brings its own settings (meter_configs, else its model's, else the profile's)
  const [cfg] = body.meterId ? await tx.select({ serial: meterConfigs.serial, model: meterConfigs.model_code, ratings: meterConfigs.ratings }).from(meterConfigs).where(eq(meterConfigs.meter_id, body.meterId)) : [];
  const [mm] = cfg?.model ? await tx.select({ serial: meterModels.serial }).from(meterModels).where(eq(meterModels.code, cfg.model)) : [];
  const ser = cfg?.serial ?? mm?.serial ?? p.serial;
  // one RS-485 port: every meter on the bus must use the same serial settings
  const serial = { serial_baud_rate: ser.baudRate, serial_data_bits: ser.dataBits, serial_stop_bits: ser.stopBits, serial_parity: ser.parity };
  if (doc.serial_baud_rate !== undefined && (doc.modbus_channels ?? []).length && Object.entries(serial).some(([k, v]) => doc[k] !== v))
    throw new PlanError(`this bus runs at ${doc.serial_baud_rate} ${doc.serial_data_bits}/${doc.serial_stop_bits}/${doc.serial_parity}; ${p.model} is set to ${ser.baudRate} ${ser.dataBits}/${ser.stopBits}/${ser.parity} -- set the meter to the bus's settings first`);
  const plan: PlannedChannel[] = planMeter(p, body.slaveId, used, body.registers, cfg?.ratings ?? {});

  // the supply point it measures and the meter itself (an Inventory item)
  if (body.supplyId) {
    const [pt] = await tx.select({ c: assets.category }).from(assets).where(and(eq(assets.id, body.supplyId), eq(assets.organization_id, a.orgId)));
    if (pt?.c !== "supply") throw new PlanError("supplyId must be a supply point");
  }
  let meterId = body.meterId ?? null;
  if (meterId) {
    const [m] = await tx.select({ c: assets.category }).from(assets).where(and(eq(assets.id, meterId), eq(assets.organization_id, a.orgId)));
    if (m?.c !== "meter" && m?.c !== "equipment") throw new PlanError("meterId must be a meter");
    const busy = await readerConflict(tx, meterId, device.id);
    if (busy) throw new PlanError(busy);
  } else if (body.meterName?.trim()) {
    // D128: a meter (its type from the profile), standing at the supply point it measures, else where the UC100 is
    const m = await registerEquipment(tx as never, { orgId: a.orgId, name: body.meterName, type: p.equipmentType, parentId: body.supplyId ?? device.asset_id ?? null, via: "registry", createdBy: a.userId, note: `${p.model} on ${device.dev_eui ?? device.id} (slave ${body.slaveId})` });
    meterId = m.id;
  }
  if (meterId && body.supplyId) {
    // D150: a meter stands only at a supply point of its utility
    const no = await meterSupplyRefusal(tx as never, a.orgId, meterId, body.supplyId);
    if (no) throw new PlanError(no.error);
  }
  if (meterId && body.supplyId) await tx.update(assets).set({ parent_asset_id: body.supplyId, updated_at: new Date() }).where(and(eq(assets.id, meterId), eq(assets.category, "meter")));
  // D130: the meter remembers its slave id on this bus and, when it had none, its model (the one with this profile)
  if (meterId) {
    const [byProfile] = await tx.select({ code: meterModels.code }).from(meterModels).where(eq(meterModels.modbus_profile, p.code)).limit(1);
    const model = cfg?.model ?? byProfile?.code ?? null;
    await tx
      .insert(meterConfigs)
      .values({ meter_id: meterId, organization_id: a.orgId, model_code: model, slave_id: body.slaveId, updated_by: a.userId })
      .onConflictDoUpdate({ target: meterConfigs.meter_id, set: { slave_id: body.slaveId, model_code: model, updated_at: new Date(), updated_by: a.userId } });
  }

  let [bus] = await tx.select({ id: deviceBuses.id }).from(deviceBuses).where(and(eq(deviceBuses.device_id, device.id), eq(deviceBuses.bus_type, "modbus_rs485")));
  if (!bus) [bus] = await tx.insert(deviceBuses).values({ device_id: device.id, bus_type: "modbus_rs485", label: "RS-485" }).returning({ id: deviceBuses.id });
  let created = 0;
  for (const c of plan)
    for (const v of c.values) {
      if (!v.sensorType) continue; // a scale register: read for the others, no sensor of its own
      const [s] = await tx
        .insert(sensors)
        .values({ organization_id: a.orgId, device_id: device.id, sensor_type: v.sensorType, device_index: c.channel * 10 + v.offset, sensor_name: `${p.model} #${body.slaveId} ${v.registerKey}`, asset_id: body.supplyId ?? null, meter_id: meterId, input: "rs485" })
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
  await attributeDevice(tx as never, a.orgId, device.id); // D128
  return { channels: plan, sensors: created, meterId };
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
          supplyId: sensors.asset_id,
        })
        .from(modbusChannels)
        .innerJoin(deviceBuses, eq(deviceBuses.id, modbusChannels.device_bus_id))
        .innerJoin(sensors, eq(sensors.id, modbusChannels.sensor_id))
        .where(eq(deviceBuses.device_id, ctx.device.id));
      const ids = [...new Set(rows.flatMap((r) => [r.meterId, r.supplyId]).filter((x): x is string => !!x))];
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
              .map((r) => ({ channel: r.channel, offset: r.offset, registerKey: r.registerKey, sensorId: r.sensorId, sensorType: r.sensorType, supplyPoint: r.supplyId ? { id: r.supplyId, name: names.get(r.supplyId) ?? "" } : null }))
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
      // D130: a meter's own ratings scale the models that report relative values (ABB ETE-30)
      const [rt] = body.meterId ? await db.select({ ratings: meterConfigs.ratings }).from(meterConfigs).where(eq(meterConfigs.meter_id, body.meterId)) : [];
      try {
        return { channels: planMeter(p, body.slaveId, used, body.registers, rt?.ratings ?? {}) };
      } catch (e) {
        if (e instanceof PlanError) return fail(set, 400, e.message);
        throw e;
      }
    },
    { params: idP, body: t.Object({ ...PLAN_BODY, meterId: t.Optional(t.String({ format: "uuid" })) }), detail: { summary: "Plan a meter's UC100 channels (nothing is written)", tags: ["devices"] } },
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
          const r = await addMeterTx(tx, { a, device }, body, p);
          set.status = 201;
          return r;
        });
      } catch (e) {
        if (e instanceof PlanError || e instanceof PlaceError) return fail(set, 400, e.message);
        throw e;
      }
    },
    {
      params: idP,
      body: t.Object({ ...PLAN_BODY, meterId: t.Optional(t.String({ format: "uuid" })), meterName: t.Optional(t.String({ maxLength: 120 })), supplyId: t.Optional(t.String({ format: "uuid" })) }),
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

// D140: what a meter brings to a reader: its RS-485 profile (from its model), slave id, where it stands
async function meterForReader(orgId: string, meterId: string) {
  const [m] = await db
    .select({ id: assets.id, category: assets.category, parent: assets.parent_asset_id, slave: meterConfigs.slave_id, model: meterConfigs.model_code })
    .from(assets)
    .leftJoin(meterConfigs, eq(meterConfigs.meter_id, assets.id))
    .where(and(eq(assets.id, meterId), eq(assets.organization_id, orgId)));
  if (!m || m.category !== "meter") return { error: "meter not found" } as const;
  const [mm] = m.model ? await db.select({ profile: meterModels.modbus_profile, iface: meterModels.interface }).from(meterModels).where(eq(meterModels.code, m.model)) : [];
  if (!mm) return { error: "give the meter its model first (Inventory › the meter › Settings): the model decides its register map" } as const;
  if (mm.iface !== "rs485" || !mm.profile) return { error: "this meter's model isn't read over RS-485 (Modbus): wire it to a pulse input instead" } as const;
  if (!m.slave) return { error: "set the meter's Modbus slave id first (Inventory › the meter › Settings)" } as const;
  const p = profileByCode(mm.profile);
  if (!p) return { error: `unknown register profile ${mm.profile}` } as const;
  const [up] = m.parent ? await db.select({ c: assets.category }).from(assets).where(eq(assets.id, m.parent)) : [];
  return { meter: m, slave: m.slave, profile: p, supplyId: up?.c === "supply" ? m.parent : null };
}

const readerP = t.Object({ org: t.String(), meterId: t.String({ format: "uuid" }) });
export const meterReaderRoutes = new Elysia()
  .post(
    "/api/orgs/:org/meters/:meterId/reader/plan",
    async ({ request, set, params, body }) => {
      const ctx = await deviceAccess(request, set, params.org, body.deviceId, false);
      if ("error" in ctx) return ctx;
      if (!isUC100(ctx.device.device_model)) return fail(set, 400, "RS-485 meters are read by a UC100");
      const m = await meterForReader(ctx.a.orgId, params.meterId);
      if ("error" in m) return fail(set, 400, m.error!);
      const rows = await db
        .select({ meterId: modbusChannels.meter_asset_id, sensorType: sensors.sensor_type })
        .from(modbusChannels)
        .innerJoin(deviceBuses, eq(deviceBuses.id, modbusChannels.device_bus_id))
        .innerJoin(sensors, eq(sensors.id, modbusChannels.sensor_id))
        .where(and(eq(deviceBuses.device_id, ctx.device.id), eq(modbusChannels.modbus_slave_id, m.slave)));
      const busy = await readerConflict(db, params.meterId, ctx.device.id);
      if (busy) return fail(set, 409, busy);
      if (rows.some((r) => r.meterId && r.meterId !== params.meterId)) return fail(set, 409, `slave id ${m.slave} on this UC100 is another meter: change this meter's slave id or detach that one`);
      if (rows.length) return { mode: "adopt", slaveId: m.slave, profile: m.profile.code, sensorTypes: [...new Set(rows.map((r) => r.sensorType))] };
      const [cfg] = await db.select({ ratings: meterConfigs.ratings }).from(meterConfigs).where(eq(meterConfigs.meter_id, params.meterId));
      const { used, doc } = await usedChannels(db, ctx.device.id);
      // channels typed into the UC100's settings for this slave, with no sensors: replaced by the meter's map
      const typed = (doc.modbus_channels ?? []).filter((c) => c.slave_id === m.slave).map((c) => c.channel_id);
      typed.forEach((c) => used.delete(c));
      try {
        const plan = planMeter(m.profile, m.slave, used, undefined, cfg?.ratings ?? {});
        return { mode: typed.length ? "replace" : "new", slaveId: m.slave, profile: m.profile.code, replaced: typed.length, channels: plan.length, sensorTypes: [...new Set(plan.flatMap((c) => c.values.map((v) => v.sensorType).filter((x): x is string => !!x)))] };
      } catch (e) {
        if (e instanceof PlanError) return fail(set, 400, e.message);
        throw e;
      }
    },
    { params: readerP, body: t.Object({ deviceId: t.String({ format: "uuid" }) }), detail: { summary: "What attaching a UC100 to this meter would register (D140)", tags: ["devices"] } },
  )
  .post(
    "/api/orgs/:org/meters/:meterId/reader",
    async ({ request, set, params, body }) => {
      const ctx = await deviceAccess(request, set, params.org, body.deviceId, true);
      if ("error" in ctx) return ctx;
      const { a, device } = ctx;
      if (!isUC100(device.device_model)) return fail(set, 400, "RS-485 meters are read by a UC100");
      const m = await meterForReader(a.orgId, params.meterId);
      if ("error" in m) return fail(set, 400, m.error!);
      let result: { mode: "adopt" | "new"; sensors: number };
      try {
        result = await db.transaction(async (tx) => {
          const busy = await readerConflict(tx, params.meterId, device.id);
          if (busy) throw new PlanError(busy);
          const rows = await tx
            .select({ id: modbusChannels.id, sensorId: modbusChannels.sensor_id, meterId: modbusChannels.meter_asset_id })
            .from(modbusChannels)
            .innerJoin(deviceBuses, eq(deviceBuses.id, modbusChannels.device_bus_id))
            .where(and(eq(deviceBuses.device_id, device.id), eq(modbusChannels.modbus_slave_id, m.slave)));
          if (rows.some((r) => r.meterId && r.meterId !== params.meterId)) throw new PlanError(`slave id ${m.slave} on this UC100 is another meter: change this meter's slave id or detach that one`);
          if (rows.length) {
            // adopt: the channels already read for this slave id become this meter's (and measure where it stands)
            await tx.update(modbusChannels).set({ meter_asset_id: params.meterId }).where(inArray(modbusChannels.id, rows.map((r) => r.id)));
            await tx.update(sensors).set({ meter_id: params.meterId, ...(m.supplyId ? { asset_id: m.supplyId } : {}) }).where(inArray(sensors.id, rows.map((r) => r.sensorId)));
            await attributeDevice(tx as never, a.orgId, device.id);
            return { mode: "adopt" as const, sensors: rows.length };
          }
          // channels typed into the UC100's settings for this slave id (no sensors): replaced by the meter's map
          const prev = await desiredSettings(tx, device.id);
          const doc = (prev?.desired ?? {}) as Doc;
          const left = (doc.modbus_channels ?? []).filter((c) => c.slave_id !== m.slave);
          if (prev && left.length !== (doc.modbus_channels ?? []).length) await saveSettings(tx, a.orgId, device.id, prev, { ...doc, modbus_channels: left }, a.userId);
          const r = await addMeterTx(tx, { a, device }, { profile: m.profile.code, slaveId: m.slave, meterId: params.meterId, ...(m.supplyId ? { supplyId: m.supplyId } : {}) }, m.profile);
          return { mode: "new" as const, sensors: r.sensors };
        });
      } catch (e) {
        if (e instanceof PlanError || e instanceof PlaceError) return fail(set, 400, e.message);
        throw e;
      }
      // the settings go out now: one downlink job (frames for what changed), verified by the device's next uplinks
      let job: { id: string; status: string; label: string } | null = null;
      let warning: string | null = null;
      if (body.send !== false) {
        try {
          const j = await applySettings({ device, userId: a.userId, source: "manual" });
          job = j ? { id: j.id, status: j.status, label: j.label } : null;
        } catch (e) {
          if (!(e instanceof CommandError)) throw e;
          warning = e.message;
        }
      }
      set.status = 201;
      return { ...result, slaveId: m.slave, job, warning };
    },
    { params: readerP, body: t.Object({ deviceId: t.String({ format: "uuid" }), send: t.Optional(t.Boolean()) }), detail: { summary: "Attach a UC100 to this meter: its settings, sensor types and the downlink (D140)", tags: ["devices"] } },
  )
  .delete(
    "/api/orgs/:org/meters/:meterId/reader/:deviceId",
    async ({ request, set, params }) => {
      const ctx = await deviceAccess(request, set, params.org, params.deviceId, true);
      if ("error" in ctx) return ctx;
      const rows = await db
        .select({ slave: modbusChannels.modbus_slave_id })
        .from(modbusChannels)
        .innerJoin(deviceBuses, eq(deviceBuses.id, modbusChannels.device_bus_id))
        .where(and(eq(deviceBuses.device_id, ctx.device.id), eq(modbusChannels.meter_asset_id, params.meterId)));
      const slaves = [...new Set(rows.map((r) => r.slave))];
      await db.transaction(async (tx) => {
        for (const slave of slaves) {
          const ids = await tx
            .select({ sensorId: modbusChannels.sensor_id })
            .from(modbusChannels)
            .innerJoin(deviceBuses, eq(deviceBuses.id, modbusChannels.device_bus_id))
            .where(and(eq(deviceBuses.device_id, ctx.device.id), eq(modbusChannels.modbus_slave_id, slave)));
          if (ids.length) await tx.delete(sensors).where(inArray(sensors.id, ids.map((r) => r.sensorId)));
          const prev = await desiredSettings(tx, ctx.device.id);
          const doc = (prev?.desired ?? {}) as Doc;
          const left = (doc.modbus_channels ?? []).filter((c) => c.slave_id !== slave);
          if (prev && left.length !== (doc.modbus_channels ?? []).length) await saveSettings(tx, ctx.a.orgId, ctx.device.id, prev, { ...doc, modbus_channels: left }, ctx.a.userId);
        }
      });
      return { slaves };
    },
    { params: t.Object({ org: t.String(), meterId: t.String({ format: "uuid" }), deviceId: t.String({ format: "uuid" }) }), detail: { summary: "Detach a UC100 from this meter (D140)", tags: ["devices"] } },
  );
