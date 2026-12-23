// Milesight UC100 / UC300 downlinks, ported byte-for-byte from Milesight's reference encoders
// (github.com/Milesight-IoT/SensorDecoders uc-series/uc100/uc100-encoder.js and
// uc300/uc300-encoder.js). Milesight devices take downlinks on fPort 85 and accept several commands
// concatenated in one frame. test/codecs.test.ts pins every frame to the reference output.
import { type Action, type Codec, type Param, type SettingsCodec, CodecError, i16le, num, u16le, u32le } from "./types";

const yes = (code: number) => () => [0xff, code, 0xff];
const reboot = { name: "reboot", label: "Reboot", params: [], encode: yes(0x10) };

// ---- UC100 (RS485 Modbus controller) ----
export const UC100_REGISTER_TYPES = [
  "COIL", "DISCRETE", "INPUT_AB", "INPUT_BA",
  "INPUT_INT32_ABCD", "INPUT_INT32_BADC", "INPUT_INT32_CDAB", "INPUT_INT32_DCBA", "INPUT_INT32_AB", "INPUT_INT32_CD",
  "INPUT_FLOAT_ABCD", "INPUT_FLOAT_BADC", "INPUT_FLOAT_CDAB", "INPUT_FLOAT_DCBA",
  "HOLD_INT16_AB", "HOLD_INT16_BA",
  "HOLD_INT32_ABCD", "HOLD_INT32_BADC", "HOLD_INT32_CDAB", "HOLD_INT32_DCBA", "HOLD_INT32_AB", "HOLD_INT32_CD",
  "HOLD_FLOAT_ABCD", "HOLD_FLOAT_BADC", "HOLD_FLOAT_CDAB", "HOLD_FLOAT_DCBA",
  // v2 firmware (uc100-v2-encoder.js register_type_map 26-41)
  "INPUT_DOUBLE_ABCDEFGH", "INPUT_DOUBLE_GHEFCDAB", "INPUT_DOUBLE_BADCFEHG", "INPUT_DOUBLE_HGFEDCBA",
  "INPUT_INT64_ABCDEFGH", "INPUT_INT64_GHEFCDAB", "INPUT_INT64_BADCFEHG", "INPUT_INT64_HGFEDCBA",
  "HOLD_DOUBLE_ABCDEFGH", "HOLD_DOUBLE_GHEFCDAB", "HOLD_DOUBLE_BADCFEHG", "HOLD_DOUBLE_HGFEDCBA",
  "HOLD_INT64_ABCDEFGH", "HOLD_INT64_GHEFCDAB", "HOLD_INT64_BADCFEHG", "HOLD_INT64_HGFEDCBA",
] as const;

const channelItem: Param[] = [
  { name: "channel_id", label: "Channel", type: "number", min: 1, max: 32 },
  { name: "slave_id", label: "Slave id", type: "number", min: 0, max: 255 },
  { name: "register_address", label: "Register address", type: "number", min: 0, max: 65535 },
  { name: "register_type", label: "Register type", type: "enum", options: UC100_REGISTER_TYPES.map((l, i) => ({ value: i, label: l })) },
  { name: "quantity", label: "Quantity", type: "number", min: 1, max: 16, default: 1 },
  { name: "sign", label: "Sign", type: "enum", options: [{ value: 0, label: "unsigned" }, { value: 1, label: "signed" }], default: 0 },
  { name: "name", label: "Name", type: "text", maxLength: 16, optional: true },
];

type Channel = { channel_id: number; slave_id: number; register_address: number; register_type: number; quantity: number; sign: number; name?: string };

export function uc100Channel(c: Record<string, unknown>): number[] {
  const id = num(c, "channel_id", 1, 32);
  const slave = num(c, "slave_id", 0, 255);
  const addr = num(c, "register_address", 0, 65535);
  const type = num(c, "register_type", 0, UC100_REGISTER_TYPES.length - 1);
  const qty = num(c, "quantity", 1, 16);
  const sign = num(c, "sign", 0, 1);
  return [0xff, 0xef, 0x01, id, slave, ...u16le(addr), type, (sign << 4) | (qty & 0x0f)];
}

// Channel name (v2: setModbusChannelName): ff ef 02 <channel> <length> <ASCII>. 1-16 printable ASCII characters.
export function uc100ChannelName(id: number, name: string): number[] {
  if (!Number.isInteger(id) || id < 1 || id > 32) throw new CodecError("channel_id must be an integer in [1, 32]");
  if (!/^[\x20-\x7e]{1,16}$/.test(name)) throw new CodecError("a channel name is 1-16 ASCII characters (no accents)");
  return [0xff, 0xef, 0x02, id, name.length, ...Buffer.from(name, "ascii")];
}

// RS-485 serial port (v2: setModbusSerialPortConfig): f9 78 <baud u32 LE> <data bits> <stop bits> <parity 0 none/1 odd/2 even>.
export const UC100_BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];
export function uc100Serial(baud: number, dataBits: number, stopBits: number, parity: number): number[] {
  if (!UC100_BAUD_RATES.includes(baud)) throw new CodecError(`baud rate must be one of ${UC100_BAUD_RATES.join(", ")}`);
  if (![7, 8, 9].includes(dataBits)) throw new CodecError("data bits must be 7, 8 or 9");
  if (![1, 2, 3].includes(stopBits)) throw new CodecError("stop bits must be 1, 2 or 3");
  if (![0, 1, 2].includes(parity)) throw new CodecError("parity must be 0 (none), 1 (odd) or 2 (even)");
  return [0xf9, 0x78, ...u32le(baud), dataBits, stopBits, parity];
}

export const uc100RemoveChannel = (id: number) => [0xff, 0xef, 0x00, id];
export const reportInterval = (s: number) => [0xff, 0x03, ...u16le(s)];

const SERIAL = ["serial_baud_rate", "serial_data_bits", "serial_stop_bits", "serial_parity"] as const;
type UC100Doc = { report_interval?: number; modbus_channels?: Channel[]; serial_baud_rate?: number; serial_data_bits?: number; serial_stop_bits?: number; serial_parity?: number };

const uc100Settings: SettingsCodec = {
  fields: [
    { name: "report_interval", label: "Report interval", type: "number", min: 60, max: 64800, unit: "s" },
    { name: "serial_baud_rate", label: "RS-485 baud rate", type: "number", min: 1200, max: 115200 },
    { name: "serial_data_bits", label: "RS-485 data bits", type: "number", min: 7, max: 9 },
    { name: "serial_stop_bits", label: "RS-485 stop bits", type: "number", min: 1, max: 3 },
    { name: "serial_parity", label: "RS-485 parity (0 none, 1 odd, 2 even)", type: "number", min: 0, max: 2 },
    { name: "modbus_channels", label: "Modbus channels", type: "list", item: channelItem, maxItems: 32, key: "channel_id" },
  ],
  validate(doc) {
    const d = doc as UC100Doc & Record<string, unknown>;
    try {
      if (d.report_interval !== undefined) num(d, "report_interval", 60, 64800);
      const serial = SERIAL.filter((k) => d[k] !== undefined);
      if (serial.length && serial.length !== SERIAL.length) return "the RS-485 settings go together: baud rate, data bits, stop bits and parity";
      if (serial.length) uc100Serial(d.serial_baud_rate!, d.serial_data_bits!, d.serial_stop_bits!, d.serial_parity!);
      const chans = (d.modbus_channels ?? []) as Record<string, unknown>[];
      if (!Array.isArray(chans) || chans.length > 32) return "modbus_channels: up to 32";
      const ids = new Set<number>();
      for (const c of chans) {
        uc100Channel(c);
        if (c.name !== undefined && c.name !== "") uc100ChannelName(c.channel_id as number, String(c.name));
        if (ids.has(c.channel_id as number)) return `channel ${c.channel_id} appears twice`;
        ids.add(c.channel_id as number);
      }
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  },
  // In the order Milesight recommends: serial port, report interval, channels (+ names), removals.
  diff(applied, desired) {
    const out: { label: string; bytes: number[] }[] = [];
    const a = (applied ?? {}) as UC100Doc;
    const d = desired as UC100Doc;
    if (d.serial_baud_rate !== undefined && SERIAL.some((k) => d[k] !== a[k]))
      out.push({ label: `RS-485 ${d.serial_baud_rate} ${d.serial_data_bits}${["N", "O", "E"][d.serial_parity!]}${d.serial_stop_bits}`, bytes: uc100Serial(d.serial_baud_rate, d.serial_data_bits!, d.serial_stop_bits!, d.serial_parity!) });
    if (d.report_interval !== undefined && d.report_interval !== a.report_interval) out.push({ label: `report interval ${d.report_interval}s`, bytes: reportInterval(d.report_interval) });
    const before = new Map((a.modbus_channels ?? []).map((c) => [c.channel_id, c]));
    const after = new Map((d.modbus_channels ?? []).map((c) => [c.channel_id, c]));
    // With nothing applied yet we can't know what the device holds: write every channel.
    for (const [id, c] of after) {
      const prev = before.get(id);
      if (!prev || JSON.stringify(uc100Channel(prev)) !== JSON.stringify(uc100Channel(c))) out.push({ label: `channel ${id}`, bytes: uc100Channel(c) });
      if (c.name && (!prev || prev.name !== c.name)) out.push({ label: `channel ${id} name`, bytes: uc100ChannelName(id, c.name) });
    }
    for (const id of before.keys()) if (!after.has(id)) out.push({ label: `remove channel ${id}`, bytes: uc100RemoveChannel(id) });
    return out;
  },
};

export const uc100: Codec = {
  model: "uc100",
  fPort: 85,
  actions: [
    reboot,
    { name: "report_interval", label: "Set report interval", params: [{ name: "seconds", label: "Interval", type: "number", min: 60, max: 64800, unit: "s", default: 600 }], encode: (p) => reportInterval(num(p, "seconds", 60, 64800)) },
    { name: "clear_history", label: "Clear stored history", params: [], encode: () => [0xff, 0x27, 0x01] },
  ],
  settings: uc100Settings,
};

// ---- UC300 (I/O controller) ----
const onOff = [{ value: 0, label: "off" }, { value: 1, label: "on" }];
export const uc300Output = (gpio: number, status: number) => [gpio === 1 ? 0x07 : 0x08, status, 0xff];
export const uc300OutputPulse = (gpio: number, status: number, ms: number) => [0xff, 0x93, gpio, status, ...u32le(ms)];
export const collectionInterval = (s: number) => [0xff, 0x02, ...u16le(s)];
export const uc300TimeZone = (tenths: number) => [0xff, 0x17, ...i16le(tenths)];

export const uc300: Codec = {
  model: "uc300",
  fPort: 85,
  actions: [
    reboot,
    { name: "report_status", label: "Report status now", params: [], encode: yes(0x94) },
    { name: "sync_time", label: "Sync time", params: [], encode: yes(0x4a) },
    ...[1, 2].map((g) => ({
      name: `gpio_output_${g}`,
      label: `Output ${g}`,
      params: [{ name: "status", label: "State", type: "enum" as const, options: onOff }],
      encode: (p: Record<string, unknown>) => uc300Output(g, num(p, "status", 0, 1)),
    })),
    ...[1, 2].map((g) => ({
      name: `gpio_output_${g}_pulse`,
      label: `Output ${g} for a duration`,
      params: [
        { name: "status", label: "State", type: "enum" as const, options: onOff },
        { name: "duration_ms", label: "Duration", type: "number" as const, min: 100, max: 86_400_000, unit: "ms", default: 1000 },
      ],
      encode: (p: Record<string, unknown>) => uc300OutputPulse(g, num(p, "status", 0, 1), num(p, "duration_ms", 100, 86_400_000)),
    })),
  ],
  settings: {
    fields: [
      { name: "collection_interval", label: "Collection interval", type: "number", min: 10, max: 64800, unit: "s" },
      { name: "report_interval", label: "Report interval", type: "number", min: 60, max: 64800, unit: "s" },
      { name: "time_zone", label: "Time zone (tenths of an hour, UTC-3 = -30)", type: "number", min: -120, max: 140 },
    ],
    validate(doc) {
      const d = doc as Record<string, unknown>;
      try {
        if (d.collection_interval !== undefined) num(d, "collection_interval", 10, 64800);
        if (d.report_interval !== undefined) num(d, "report_interval", 60, 64800);
        if (d.time_zone !== undefined) num(d, "time_zone", -120, 140);
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    },
    diff(applied, desired) {
      const a = (applied ?? {}) as Record<string, number>;
      const d = desired as Record<string, number>;
      const out: { label: string; bytes: number[] }[] = [];
      if (d.collection_interval !== undefined && d.collection_interval !== a.collection_interval) out.push({ label: `collection interval ${d.collection_interval}s`, bytes: collectionInterval(d.collection_interval) });
      if (d.report_interval !== undefined && d.report_interval !== a.report_interval) out.push({ label: `report interval ${d.report_interval}s`, bytes: reportInterval(d.report_interval) });
      if (d.time_zone !== undefined && d.time_zone !== a.time_zone) out.push({ label: `time zone ${d.time_zone}`, bytes: uc300TimeZone(d.time_zone) });
      return out;
    },
  },
};

export { CodecError };

// ---- Every other Milesight model zc8 decodes (D133) ----
// Ported from each model's reference encoder in github.com/Milesight-IoT/SensorDecoders (<series>/<model>/<model>-encoder.js):
// the same command bytes and ranges; where the encoders differ between models (the sync-time byte, clear-history byte,
// a report interval in seconds (ff 03) or in minutes (ff 8e)), each model takes its own. test/codecs.test.ts pins them.
const ms = {
  reboot,
  reportStatus: (last = 0xff): Action => ({ name: "report_status", label: "Report status now", params: [], encode: () => [0xff, 0x28, last] }),
  syncTime: (last = 0x00): Action => ({ name: "sync_time", label: "Sync time", params: [], encode: () => [0xff, 0x4a, last] }),
  reportSeconds: (min: number, max: number, def = 600): Action => ({
    name: "report_interval",
    label: "Set report interval",
    params: [{ name: "seconds", label: "Interval", type: "number", min, max, unit: "s", default: def }],
    encode: (p) => reportInterval(num(p, "seconds", min, max)),
  }),
  // ff 8e <sub> <minutes u16 LE> (AT101, VS370, VS373)
  reportMinutes: (sub: number, def = 20): Action => ({
    name: "report_interval",
    label: "Set report interval",
    params: [{ name: "minutes", label: "Interval", type: "number", min: 1, max: 1440, unit: "min", default: def }],
    encode: (p) => [0xff, 0x8e, sub, ...u16le(num(p, "minutes", 1, 1440))],
  }),
  collection: (min: number, max: number, def = 300): Action => ({
    name: "collection_interval",
    label: "Set collection interval",
    params: [{ name: "seconds", label: "Interval", type: "number", min, max, unit: "s", default: def }],
    encode: (p) => collectionInterval(num(p, "seconds", min, max)),
  }),
  clearHistory: (last = 0x01): Action => ({ name: "clear_history", label: "Clear stored history", params: [], encode: () => [0xff, 0x27, last] }),
  stopTransmit: { name: "stop_transmit", label: "Stop sending stored history", params: [], encode: () => [0xfd, 0x6d, 0xff] } as Action,
  fixed: (name: string, label: string, bytes: number[]): Action => ({ name, label, params: [], encode: () => [...bytes] }),
};
const milesight = (model: string, actions: Action[]): Codec => ({ model, fPort: 85, actions });

export const am103 = milesight("am103", [ms.reboot, ms.reportSeconds(60, 64800), ms.clearHistory(), ms.stopTransmit]);
export const am308 = milesight("am308", [ms.reboot, ms.fixed("query_status", "Report status now", [0xff, 0x2c, 0x00]), ms.reportSeconds(60, 64800), ms.fixed("stop_buzzer", "Stop the buzzer", [0xff, 0x3d, 0x00]), ms.clearHistory(), ms.stopTransmit]);
export const at101 = milesight("at101", [ms.reboot, ms.reportStatus(), ms.syncTime(), ms.reportMinutes(0x00)]);
export const em300Di = milesight("em300_di", [
  ms.reboot,
  ms.reportStatus(),
  ms.syncTime(),
  ms.reportSeconds(60, 64800),
  ms.collection(60, 64800),
  ms.fixed("clear_counter", "Clear the pulse counter", [0xff, 0x4e, 0x01, 0x00]),
  ms.fixed("stop_counter", "Stop the pulse counter", [0xff, 0x4e, 0x01, 0x01]),
  ms.fixed("start_counter", "Start the pulse counter", [0xff, 0x4e, 0x01, 0x02]),
  {
    name: "set_counter",
    label: "Set the pulse counter",
    params: [{ name: "value", label: "Pulses", type: "number", min: 0, max: 4294967295 }],
    encode: (p) => [0xff, 0x92, 0x01, ...u32le(num(p, "value", 0, 4294967295))],
  },
  ms.clearHistory(),
  ms.stopTransmit,
]);
export const em320Th = milesight("em320_th", [ms.reboot, ms.reportStatus(), ms.reportSeconds(60, 64800), ms.collection(60, 64800), ms.clearHistory(), ms.stopTransmit]);
const em500 = (model: string) => milesight(model, [ms.reboot, ms.reportStatus(), ms.syncTime(), ms.reportSeconds(60, 64800), ms.collection(60, 64800), ms.clearHistory(), ms.stopTransmit]);
export const em500Smtc = em500("em500_smtc");
export const em500Swl = em500("em500_swl");

// UC501: GPIO outputs are <channel 03|04> <0 off|1 on> ff ff (controlOutputStatus).
export const uc501 = milesight("uc501", [
  ms.reboot,
  ms.reportStatus(),
  ms.syncTime(),
  ms.reportSeconds(1, 64800),
  ms.collection(1, 64800),
  ...[1, 2].map((g) => ({
    name: `gpio_output_${g}`,
    label: `Output ${g}`,
    params: [{ name: "status", label: "State", type: "enum" as const, options: onOff }],
    encode: (p: Record<string, unknown>) => [g === 1 ? 0x03 : 0x04, num(p, "status", 0, 1), 0xff, 0xff],
  })),
  ms.clearHistory(),
  ms.stopTransmit,
]);

// UC511 valve task (setValveTask, normal mode): ff 1d <ctrl> <sequence> <duration u24 LE> <pulses u32 LE>;
// ctrl = valve index (0 valve 1, 1 valve 2: the decoder reads (ctrl & 7) + 1) | open << 5 | time rule << 7.
// Sequence 0 = force execute. A duration > 0 turns the time rule on (close after it); 0 = stay in that state.
export function uc511Valve(valve: number, open: number, seconds: number): number[] {
  if (valve !== 1 && valve !== 2) throw new CodecError("valve must be 1 or 2");
  if (open !== 0 && open !== 1) throw new CodecError("state must be 0 (close) or 1 (open)");
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 0xffffff) throw new CodecError("duration must be an integer in [0, 16777215]");
  const ctrl = (valve - 1) | (open << 5) | ((seconds > 0 ? 1 : 0) << 7);
  return [0xff, 0x1d, ctrl, 0x00, seconds & 0xff, (seconds >> 8) & 0xff, (seconds >> 16) & 0xff, ...u32le(0)];
}
export const uc511 = milesight("uc511", [
  ms.reboot,
  ms.reportStatus(),
  ms.syncTime(),
  ms.reportSeconds(10, 64800),
  ms.collection(10, 64800),
  ...[1, 2].map((v) => ({
    name: `valve_${v}`,
    label: `Valve ${v}`,
    params: [
      { name: "status", label: "State", type: "enum" as const, options: [{ value: 0, label: "close" }, { value: 1, label: "open" }] },
      { name: "duration", label: "For (0 = until changed)", type: "number" as const, min: 0, max: 0xffffff, unit: "s", default: 0 },
    ],
    encode: (p: Record<string, unknown>) => uc511Valve(v, num(p, "status", 0, 1), num(p, "duration", 0, 0xffffff)),
  })),
  ...[1, 2].map((v) => ms.fixed(`clear_valve_${v}_pulse`, `Clear valve ${v} pulse count`, [0xff, 0x4e, v, 0x00])),
  ms.clearHistory(0xff),
  ms.stopTransmit,
]);

// VS121: report interval "from now on" = ff 03 <seconds u24 LE>, 5-86400 (setFromNowOnReportInterval).
export const vs121 = milesight("vs121", [
  ms.reboot,
  {
    name: "report_interval",
    label: "Set report interval",
    params: [{ name: "seconds", label: "Interval", type: "number", min: 5, max: 86400, unit: "s", default: 600 }],
    encode: (p) => {
      const s = num(p, "seconds", 5, 86400);
      return [0xff, 0x03, s & 0xff, (s >> 8) & 0xff, (s >> 16) & 0xff];
    },
  },
  ms.fixed("clear_cumulative_count", "Clear the cumulative count", [0xff, 0x51, 0xff]),
  ms.fixed("clear_all_cumulative_count", "Clear every cumulative count", [0xf9, 0xd8, 0x01]),
]);
export const vs135 = milesight("vs135", [ms.reboot, ms.reportSeconds(1, 64800), ms.fixed("clear_total_count", "Clear the total count", [0xff, 0x51, 0xff]), ms.clearHistory(), ms.stopTransmit]);
// VS370: report_status takes the report type (0 plan, 1 periodic); sync time ends ff.
export const vs370 = milesight("vs370", [ms.reboot, ms.reportStatus(0x01), ms.syncTime(0xff), ms.reportMinutes(0x01)]);
export const vs373 = milesight("vs373", [
  ms.reboot,
  ms.reportStatus(),
  ms.reportMinutes(0x00),
  { name: "digital_output", label: "Digital output", params: [{ name: "status", label: "Level", type: "enum", options: [{ value: 0, label: "low" }, { value: 1, label: "high" }] }], encode: (p) => [0xf9, 0x4e, num(p, "status", 0, 1)] },
  ms.fixed("release_alarm", "Release the alarm", [0xff, 0x64, 0xff]),
  ms.stopTransmit,
]);
const ws101Actions = [ms.reboot, ms.reportStatus(), ms.reportSeconds(60, 64800, 1080)];
export const ws101 = milesight("ws101", ws101Actions);
export const ws101Scene = milesight("ws101_scene", ws101Actions);
export const ws101Sos = milesight("ws101_sos", ws101Actions);

// ---- Models added from the GMS cabinet (D153) ----
// Ported from each model's encoder.js in github.com/Milesight-IoT/SensorDecoders; test/codecs.test.ts pins every frame
// to what that encoder writes. A switched output takes `state` (0 off, 1 on): the shape SwitchControl sends (D152).
const stateParam: Param = { name: "state", label: "State", type: "enum", options: onOff };
const switchAction = (name: string, label: string, encode: (s: number) => number[]): Action => ({ name, label, params: [stateParam], encode: (p) => encode(num(p, "state", 0, 1)) });
// ff 8e 00 <minutes u16 LE>, 1-1440 (WT201, CT101, EM410-RDL)
const reportMinutes1440 = ms.reportMinutes(0x00, 10);

// WS558: 08 <mask> <states>, one bit per line (controlSwitch).
export const ws558Switch = (line: number, state: number) => [0x08, 1 << (line - 1), state << (line - 1)];
export const ws558 = milesight("ws558", [
  ms.reboot,
  ms.reportStatus(),
  ms.reportSeconds(1, 64800, 1200),
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((l) => switchAction(`switch_${l}`, `Line ${l} on / off`, (s) => ws558Switch(l, s))),
  ms.fixed("clear_power_consumption", "Clear the energy counter", [0xff, 0x27, 0xff]),
]);
export const em320Tilt = milesight("em320_tilt", [
  ms.reboot,
  ms.reportStatus(),
  ms.syncTime(),
  ms.reportSeconds(1, 64800),
  ms.fixed("zero_plane", "Take the current plane as zero", [0xff, 0x62, 0xff]),
]);
export const ws302 = milesight("ws302", [ms.reboot]);
export const ws301 = milesight("ws301", [ms.reboot, ms.reportStatus(), ms.reportSeconds(60, 64800, 1080)]);
export const ws202 = milesight("ws202", [ms.reboot, ms.reportSeconds(1, 64800, 1080)]);
// WS513 / WS523: socket = 08 <state> ff ff (socketStatus); reset the energy counter = ff 27 ff.
export const socketFrame = (state: number) => [0x08, state, 0xff, 0xff];
const socketActions = [
  ms.reboot,
  ms.reportStatus(),
  ms.reportSeconds(1, 64800, 1200),
  switchAction("socket", "Socket on / off", socketFrame),
  ms.fixed("reset_power_consumption", "Clear the energy counter", [0xff, 0x27, 0xff]),
];
export const ws513 = milesight("ws513", socketActions);
export const ws523 = milesight("ws523", socketActions);
// WS501: ff 29 <change bit 4 | state bit 0> (switch_1).
export const ws501 = milesight("ws501", [ms.reboot, ms.reportStatus(), ms.reportSeconds(60, 64800, 1200), switchAction("switch", "Switch on / off", (s) => [0xff, 0x29, 0x10 | s])]);
const em300 = (model: string) => milesight(model, [ms.reboot, ms.reportStatus(), ms.reportSeconds(1, 64800), ms.collection(1, 64800), ms.clearHistory(), ms.stopTransmit]);
export const em300Th = em300("em300_th");
export const em300Sld = em300("em300_sld");
export const em300Mcs = em300("em300_mcs");
// WT201: target = ff b7 <mode> <°C & 0x7f> (setTemperatureControl, celsius); mode ff fb; system ff c5; fan ff b6.
const hvacModes = [{ value: 0, label: "heat" }, { value: 1, label: "emergency heat" }, { value: 2, label: "cool" }, { value: 3, label: "auto" }];
export const wt201 = milesight("wt201", [
  ms.reboot,
  ms.reportStatus(0x01),
  ms.syncTime(0xff),
  reportMinutes1440,
  {
    name: "target_temperature",
    label: "Set the target temperature",
    params: [
      { name: "mode", label: "Mode", type: "enum", options: hvacModes, default: 2 },
      { name: "celsius", label: "Target", type: "number", min: 5, max: 35, unit: "°C", default: 23 },
    ],
    encode: (p) => [0xff, 0xb7, num(p, "mode", 0, 3), num(p, "celsius", 5, 35) & 0x7f],
  },
  { name: "control_mode", label: "Set the mode", params: [{ name: "mode", label: "Mode", type: "enum", options: hvacModes }], encode: (p) => [0xff, 0xfb, num(p, "mode", 0, 3)] },
  switchAction("system", "Thermostat on / off", (s) => [0xff, 0xc5, s]),
  {
    name: "fan_mode",
    label: "Set the fan mode",
    params: [{ name: "mode", label: "Fan", type: "enum", options: [{ value: 0, label: "auto" }, { value: 1, label: "on" }, { value: 2, label: "circulate" }] }],
    encode: (p) => [0xff, 0xb6, num(p, "mode", 0, 2)],
  },
]);
const em400 = (model: string) => milesight(model, [ms.reboot, ms.reportStatus(), ms.syncTime(), ms.reportSeconds(60, 64800, 1200), ms.collection(60, 64800)]);
export const em400Tld = em400("em400_tld");
export const em400Udl = em400("em400_udl");
export const em400Mud = em400("em400_mud");
export const ct101 = milesight("ct101", [ms.reboot, ms.reportStatus(), reportMinutes1440, ms.fixed("clear_current_total", "Clear the total current", [0xff, 0x27, 0x01])]);
// EM410-RDL: collection interval in minutes = f9 39 <u16 LE>.
export const em410Rdl = milesight("em410_rdl", [
  ms.reboot,
  ms.reportStatus(0x01),
  ms.syncTime(0xff),
  reportMinutes1440,
  {
    name: "collection_interval",
    label: "Set collection interval",
    params: [{ name: "minutes", label: "Interval", type: "number", min: 1, max: 1440, unit: "min", default: 5 }],
    encode: (p) => [0xf9, 0x39, ...u16le(num(p, "minutes", 1, 1440))],
  },
  ms.clearHistory(),
  ms.stopTransmit,
]);
