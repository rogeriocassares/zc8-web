// Codec registry + the measurement-rotation planner (DECISIONS.md D33).
import type { MeasurementFrame } from "../../db/lns/schema";
import ks3000Ids from "./ks3000-ids.json";
import { am103, am308, at101, ct101, em300Di, em300Mcs, em300Sld, em300Th, em320Th, em320Tilt, em400Mud, em400Tld, em400Udl, em410Rdl, em500Smtc, em500Swl, uc100, uc300, uc501, uc511, vs121, vs135, vs370, vs373, ws101, ws101Scene, ws101Sos, ws202, ws301, ws302, ws501, ws513, ws523, ws558, wt201 } from "./milesight";
import { KS3000_ADDRESSES, KS3000_MAX_QUANTITIES, KS3000_RELAY_PARAMS, ks3000LoraRelay, ks3000LoraSelect, ks3000MqttPage, ks3000MqttRelay, validateKS3000Config } from "./kron";
import { type Codec, CodecError, hexBytes } from "./types";

// Kron KS3000 (LoRa): which measurements each uplink carries is selected by downlink. Its ids are
// the decoder's own (ks3000-ids.json, kept in sync by packages/go-parse/devices/kron/
// ks3000_ids_test.go) -- what an uplink proves it carries. The selection is Kron's ASCII command (D109, ./kron.ts):
// "CFG:IA G1..G10 TP TC TL", which also rewrites the meter's send interval and ratios, so those are part of the config.
const ids = ks3000Ids as Record<string, number>;
const ks3000: Codec = {
  model: "ks3000_lora",
  fPort: 0,
  actions: [{ name: "relay", label: "Relay 1 on / off", params: KS3000_RELAY_PARAMS, encode: ks3000LoraRelay }],
  measurementIds: Object.fromEntries(Object.entries(ids).filter(([s]) => s in KS3000_ADDRESSES)),
  selection: {
    maxIds: KS3000_MAX_QUANTITIES,
    fields: [
      { name: "intervalMin", label: "Send interval (min)", min: 1, max: 65535 },
      { name: "tp", label: "TP (voltage transformer ratio)", min: 1, max: 9999.99, step: 0.01, help: "the meter's current value: the command rewrites it" },
      { name: "tc", label: "TC (current transformer ratio)", min: 1, max: 9999.99, step: 0.01, help: "the meter's current value: the command rewrites it" },
      { name: "tl", label: "TL (connection type: 0, 1, 2, 48, 49)", min: 0, max: 49, help: "the meter's current value: the command rewrites it" },
    ],
    validate: (d) => {
      try {
        validateKS3000Config(d as never);
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    },
    encode: (page, d) => ks3000LoraSelect(page, validateKS3000Config(d as never)),
  },
};

// Kron KS3000 (Wi-Fi): the same quantities, selected by JSON on its MQTT command topic (D109, ./kron.ts). Only the G list
// is sent: the meter's ratios and send interval stay as they are (the MQTT command takes each field on its own).
const ks3000Wifi: Codec = {
  model: "ks3000_wifi",
  fPort: 0,
  actions: [{ name: "relay", label: "Relay 1 on / off", params: KS3000_RELAY_PARAMS, encode: () => [], mqtt: ks3000MqttRelay }],
  measurementIds: KS3000_ADDRESSES,
  selection: { maxIds: KS3000_MAX_QUANTITIES, fields: [], validate: () => null },
  mqtt: { pageMessages: ks3000MqttPage },
};

const CODECS = new Map<string, Codec>(
  [uc100, uc300, am103, am308, at101, em300Di, em320Th, em500Smtc, em500Swl, uc501, uc511, vs121, vs135, vs370, vs373, ws101, ws101Scene, ws101Sos, ks3000, ks3000Wifi,
    // D153
    ws558, em320Tilt, ws302, ws301, ws202, ws513, ws523, ws501, em300Th, em300Sld, em300Mcs, wt201, em400Tld, em400Udl, em400Mud, ct101, em410Rdl].map((c) => [c.model, c]),
);
export const codecFor = (model: string) => CODECS.get(model);

// Split the wanted measurements into pages of at most maxIds, every page carrying all pinned ones.
export function planRotation(pinned: string[], rotating: string[], maxIds: number): string[][] {
  const pin = [...new Set(pinned)];
  const rot = [...new Set(rotating)].filter((s) => !pin.includes(s));
  if (pin.length > maxIds) throw new CodecError(`${pin.length} pinned measurements exceed the device's ${maxIds} per uplink`);
  if (!rot.length) return [pin];
  const room = maxIds - pin.length;
  if (room === 0) throw new CodecError("no room left for rotating measurements: unpin some");
  const pages: string[][] = [];
  for (let i = 0; i < rot.length; i += room) pages.push([...pin, ...rot.slice(i, i + room)]);
  return pages;
}

export function encodeMeasurementPage(frame: MeasurementFrame, ids: Record<string, number>, sensorTypes: string[]): number[] {
  if (sensorTypes.length > frame.maxIds) throw new CodecError(`page has ${sensorTypes.length} measurements, the frame takes ${frame.maxIds}`);
  const bytes = sensorTypes.map((s) => {
    const id = ids[s];
    if (id === undefined) throw new CodecError(`${s} is not a measurement this model reports`);
    return id;
  });
  return [...hexBytes(frame.prefixHex), ...(frame.countByte ? [bytes.length] : []), ...bytes, ...hexBytes(frame.suffixHex)];
}

export { CodecError };
