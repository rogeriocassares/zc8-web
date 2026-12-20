// D144: a meter is read by ONE device. On RS-485 the UC100 is the Modbus master and the meters are its slaves: a second
// master polling the same meter collides on the bus. A device may read many meters; a meter has at most one reader.
// Every path that makes a device read a meter checks this first: the UC100's Add meter, the meter's Attach a reader,
// a pulse input wired to it (src/routes/modbus-meters.ts, src/routes/registry.ts).
import { and, eq, isNotNull, ne } from "drizzle-orm";
import { db } from "../db/client";
import { deviceBuses, devices, modbusChannels, sensors } from "../db/schema";

type Reader = Pick<typeof db, "selectDistinct">;

// the devices (other than `except`) that read this meter now -- through RS-485 channels or a wired input
export async function otherReaders(tx: Reader, meterId: string, except: string) {
  const bus = await tx
    .selectDistinct({ id: devices.id, eui: devices.dev_eui, serial: devices.serial_number, model: devices.device_model })
    .from(modbusChannels)
    .innerJoin(deviceBuses, eq(deviceBuses.id, modbusChannels.device_bus_id))
    .innerJoin(devices, eq(devices.id, deviceBuses.device_id))
    .where(and(eq(modbusChannels.meter_asset_id, meterId), ne(devices.id, except)));
  const wired = await tx
    .selectDistinct({ id: devices.id, eui: devices.dev_eui, serial: devices.serial_number, model: devices.device_model })
    .from(sensors)
    .innerJoin(devices, eq(devices.id, sensors.device_id))
    .where(and(eq(sensors.meter_id, meterId), isNotNull(sensors.meter_id), ne(devices.id, except)));
  return [...new Map([...bus, ...wired].map((d) => [d.id, d])).values()];
}

// null when `deviceId` may read the meter, else why not (the 409 message)
export async function readerConflict(tx: Reader, meterId: string, deviceId: string) {
  const others = await otherReaders(tx, meterId, deviceId);
  if (!others.length) return null;
  const who = others.map((d) => `${d.model.toUpperCase()} ${d.eui ?? d.serial ?? d.id}`).join(", ");
  return `this meter is already read by ${who}: a meter has one reader (one Modbus master on its bus) -- detach it first`;
}
