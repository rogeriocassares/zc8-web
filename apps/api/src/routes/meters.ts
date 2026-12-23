// D130: meters and their catalog. A meter (assets.category = 'meter') measures and sends nothing; its MODEL (meter_models:
// vendor, model, utility, interface, default serial settings, UC100 register profile) and its own settings (meter_configs:
// serial number, Modbus slave id, serial override, ratings) say how a device reads it; a pulse model fixes its litres per pulse.
//
//   GET /api/registry/v0.1/meter-models            the platform's meter catalog
//   GET /api/registry/v0.1/meters                  the org's meters: item number, model, settings, supply point, who reads them
//   PUT /api/registry/v0.1/meters/:id/config       { model?, serialNumber?, slaveId?, serial?, ratings? } (litres per pulse: the model's)
import { Elysia, t } from "elysia";
import { utilityOfEquipmentType } from "@zc8/types";
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { db } from "../db/client";
import { assets, devices, deviceVendors, meterConfigs, meterModels, modbusChannels, sensors, type SerialSettings } from "../db/schema";
import { items } from "../db/inventory/schema";
import { isDenied, resolveAccess } from "../access/guard";
import { canEditTeamRow, teamRights } from "../access/team-rights";
import { attributeMeter } from "../measure/attribute";
import { profileByCode, ratingKinds } from "../modbus/profiles";

type Set = { status?: number | string };
const fail = (set: Set, status: number, error: string) => ((set.status = status), { error });
const APPS = ["devices", "inventory", "places", "energy", "water"] as const;
async function access(request: Request, set: Set) {
  const a = await resolveAccess(request, [...APPS]);
  if (isDenied(a)) return fail(set, a.status, a.error);
  if (a.kind !== "user") return fail(set, 403, "users only");
  return a;
}

export async function meterModelList() {
  const rows = await db
    .select({ code: meterModels.code, vendor: deviceVendors.name, vendorCode: deviceVendors.code, model: meterModels.model, equipmentType: meterModels.equipment_type, utility: meterModels.utility, interface: meterModels.interface, modbusProfile: meterModels.modbus_profile, serial: meterModels.serial, litersPerPulse: meterModels.liters_per_pulse, note: meterModels.note })
    .from(meterModels)
    .innerJoin(deviceVendors, eq(deviceVendors.id, meterModels.vendor_id))
    .orderBy(deviceVendors.name, meterModels.model);
  // D130: the ratings its register profile needs set per meter (ABB ETE-30: primary current, voltage, power), with what each means
  return rows.map((r) => {
    const p = r.modbusProfile ? profileByCode(r.modbusProfile) : undefined;
    return { ...r, litersPerPulse: r.litersPerPulse === null ? null : Number(r.litersPerPulse), ratings: p ? ratingKinds(p).map((k) => ({ kind: k, help: p.ratings?.[k] ?? k })) : [] };
  });
}

const SERIAL = t.Object({ baudRate: t.Integer({ minimum: 1200, maximum: 115200 }), dataBits: t.Integer({ minimum: 7, maximum: 8 }), stopBits: t.Integer({ minimum: 1, maximum: 2 }), parity: t.Integer({ minimum: 0, maximum: 2 }) });

export const meterRoutes = new Elysia()
  .get("/api/registry/v0.1/meter-models", async ({ request, set }) => {
    const a = await access(request, set);
    if ("error" in a) return a;
    return meterModelList();
  }, { detail: { summary: "The meter catalog (D130)", tags: ["registry"] } })
  .get(
    "/api/registry/v0.1/meters",
    async ({ request, set }) => {
      const a = await access(request, set);
      if ("error" in a) return a;
      const rows = await db
        .select({
          id: assets.id,
          name: assets.asset_name,
          type: assets.asset_type,
          parent: assets.parent_asset_id,
          teamId: assets.team_id,
          itemCode: items.code,
          itemId: items.id,
          model: meterConfigs.model_code,
          serialNumber: meterConfigs.serial_number,
          slaveId: meterConfigs.slave_id,
          serial: meterConfigs.serial,
          litersPerPulse: meterModels.liters_per_pulse,
          ratings: meterConfigs.ratings,
          at: sql<string | null>`(select case when p.category = 'supply' then coalesce(p.code || ' · ', '') || p.asset_name end from public.assets p where p.id = ${assets.parent_asset_id})`,
        })
        .from(assets)
        .leftJoin(meterConfigs, eq(meterConfigs.meter_id, assets.id))
        .leftJoin(meterModels, eq(meterModels.code, meterConfigs.model_code))
        .leftJoin(items, eq(items.equipmentId, assets.id))
        .where(and(eq(assets.organization_id, a.orgId), eq(assets.category, "meter")))
        .orderBy(assets.asset_name);
      const ids = rows.map((r) => r.id);
      // who reads each meter: devices whose sensors are wired to it (an input, or a Modbus channel and its slave id)
      const readers = ids.length
        ? await db
            .selectDistinct({ meter: sql<string>`coalesce(${sensors.meter_id}, ${modbusChannels.meter_asset_id})`, deviceId: devices.id, model: devices.device_model, label: sql<string>`coalesce(${devices.serial_number}, ${devices.dev_eui}, left(${devices.id}::text, 8))`, input: sensors.input, slaveId: modbusChannels.modbus_slave_id })
            .from(sensors)
            .innerJoin(devices, eq(devices.id, sensors.device_id))
            .leftJoin(modbusChannels, eq(modbusChannels.sensor_id, sensors.id))
            .where(and(eq(sensors.organization_id, a.orgId), or(inArray(sensors.meter_id, ids), and(isNotNull(modbusChannels.meter_asset_id), inArray(modbusChannels.meter_asset_id, ids)))))
        : [];
      return rows.map((r) => ({
        ...r,
        litersPerPulse: r.litersPerPulse === null ? null : Number(r.litersPerPulse),
        readBy: readers.filter((x) => x.meter === r.id).map((x) => ({ deviceId: x.deviceId, model: x.model, label: x.label, input: x.input, slaveId: x.slaveId })),
      }));
    },
    { detail: { summary: "The organization's meters with their model and settings (D130)", tags: ["registry"] } },
  )
  .put(
    "/api/registry/v0.1/meters/:id/config",
    async ({ request, set, params, body }) => {
      const a = await access(request, set);
      if ("error" in a) return a;
      const [m] = await db.select({ id: assets.id, category: assets.category, teamId: assets.team_id, type: assets.asset_type, parent: assets.parent_asset_id }).from(assets).where(and(eq(assets.organization_id, a.orgId), eq(assets.id, params.id)));
      if (!m || m.category !== "meter") return fail(set, 404, "meter not found");
      if (!canEditTeamRow(await teamRights(a), m.teamId)) return fail(set, 403, "only org owners/admins and the meter's team leads change its settings");
      let model: { code: string; equipmentType: string } | undefined;
      if (body.model) {
        [model] = await db.select({ code: meterModels.code, equipmentType: meterModels.equipment_type }).from(meterModels).where(eq(meterModels.code, body.model));
        if (!model) return fail(set, 400, "unknown meter model");
        // D150: a hydrometer takes a hydrometer's model, an energy meter an energy meter's -- the model's utility must be the
        // meter's (its type's), and that of the supply point it stands at
        const mu = utilityOfEquipmentType(model.equipmentType);
        const own = utilityOfEquipmentType(m.type);
        if (own && mu && own !== mu) return fail(set, 409, `this meter is a ${m.type}: a ${model.equipmentType} model doesn't fit it`);
        const [at] = m.parent ? await db.select({ category: assets.category, utility: assets.utility }).from(assets).where(eq(assets.id, m.parent)) : [];
        if (at?.category === "supply" && at.utility && mu && at.utility !== mu) return fail(set, 409, `this meter stands at a ${at.utility} supply point: a ${model.equipmentType} model doesn't fit it`);
      }
      const [cur] = await db.select().from(meterConfigs).where(eq(meterConfigs.meter_id, m.id));
      const next = {
        model_code: body.model !== undefined ? body.model : (cur?.model_code ?? null),
        serial_number: body.serialNumber !== undefined ? body.serialNumber?.trim() || null : (cur?.serial_number ?? null),
        slave_id: body.slaveId !== undefined ? body.slaveId : (cur?.slave_id ?? null),
        serial: body.serial !== undefined ? (body.serial as SerialSettings | null) : (cur?.serial ?? null),
        ratings: body.ratings !== undefined ? body.ratings : (cur?.ratings ?? null),
        updated_at: new Date(),
        updated_by: a.userId,
      };
      await db.transaction(async (tx) => {
        await tx
          .insert(meterConfigs)
          .values({ meter_id: m.id, organization_id: a.orgId, ...next })
          .onConflictDoUpdate({ target: meterConfigs.meter_id, set: next });
        // the model says what the meter is (a hydrometer, an energy meter): its type follows, and what reads it is re-attributed
        if (model && model.equipmentType !== m.type) {
          await tx.update(assets).set({ asset_type: model.equipmentType, updated_at: new Date() }).where(eq(assets.id, m.id));
          await attributeMeter(tx as never, a.orgId, m.id);
        }
      });
      return { ok: true };
    },
    {
      params: t.Object({ id: t.String({ format: "uuid" }) }),
      body: t.Object({
        model: t.Optional(t.Union([t.String({ maxLength: 60 }), t.Null()])),
        serialNumber: t.Optional(t.Union([t.String({ maxLength: 80 }), t.Null()])),
        slaveId: t.Optional(t.Union([t.Integer({ minimum: 1, maximum: 247 }), t.Null()])),
        serial: t.Optional(t.Union([SERIAL, t.Null()])),
        // D130: the meter's primary current (A, CT ratio included), voltage (V) and power (W) -- scales relative readings
        ratings: t.Optional(t.Union([t.Object({ current: t.Optional(t.Number({ exclusiveMinimum: 0 })), voltage: t.Optional(t.Number({ exclusiveMinimum: 0 })), power: t.Optional(t.Number({ exclusiveMinimum: 0 })) }), t.Null()])),
      }),
      detail: { summary: "A meter's model and settings: serial number, slave id, serial settings, litres per pulse (D130)", tags: ["registry"] },
    },
  );
