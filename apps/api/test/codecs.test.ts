// Downlink codecs (DECISIONS.md D33). Expected frames are derived from Milesight's reference
// encoders (Milesight-IoT/SensorDecoders uc-series/uc100/uc100-encoder.js, uc300/uc300-encoder.js):
// field order, little-endian u16/u32, sign<<4 | quantity, as those functions write them.
import { describe, expect, test } from "bun:test";
import { collectionInterval, reportInterval, uc100, uc100Channel, uc100ChannelName, uc100RemoveChannel, uc100Serial, uc300, uc300Output, uc300OutputPulse, uc300TimeZone } from "../src/lns/codecs/milesight";
import { encodeMeasurementPage, planRotation } from "../src/lns/codecs";
import { pack } from "../src/lns/codecs/types";

const hex = (a: number[]) => Buffer.from(a).toString("hex");

describe("milesight frames", () => {
  test("uc100", () => {
    // channel 3, slave 17, register 0x1234, HOLD_FLOAT_ABCD (22), quantity 2, signed
    expect(hex(uc100Channel({ channel_id: 3, slave_id: 17, register_address: 0x1234, register_type: 22, quantity: 2, sign: 1 }))).toBe("ffef01031134121612");
    expect(hex(uc100RemoveChannel(5))).toBe("ffef0005");
    expect(hex(reportInterval(600))).toBe("ff035802");
    expect(hex(uc100.actions.find((a) => a.name === "reboot")!.encode({}))).toBe("ff10ff");
  });
  test("uc300", () => {
    expect(hex(uc300Output(1, 1))).toBe("0701ff");
    expect(hex(uc300Output(2, 0))).toBe("0800ff");
    expect(hex(uc300OutputPulse(2, 1, 90000))).toBe("ff930201905f0100");
    expect(hex(collectionInterval(300))).toBe("ff022c01");
    expect(hex(uc300TimeZone(-30))).toBe("ff17e2ff");
    expect(hex(uc300.actions.find((a) => a.name === "report_status")!.encode({}))).toBe("ff94ff");
    expect(hex(uc300.actions.find((a) => a.name === "sync_time")!.encode({}))).toBe("ff4aff");
  });
  test("parameters are validated", () => {
    expect(() => uc100Channel({ channel_id: 33, slave_id: 1, register_address: 1, register_type: 1, quantity: 1, sign: 0 })).toThrow();
    expect(() => uc300.actions.find((a) => a.name === "gpio_output_1")!.encode({ status: 2 })).toThrow();
  });
});

describe("settings diff", () => {
  const ch = (id: number, addr: number) => ({ channel_id: id, slave_id: 1, register_address: addr, register_type: 14, quantity: 1, sign: 0 });
  test("first apply writes everything, later only changes", () => {
    const desired = { report_interval: 300, modbus_channels: [ch(1, 10), ch(2, 20)] };
    expect(uc100.settings!.diff(null, desired).map((c) => c.label)).toEqual(["report interval 300s", "channel 1", "channel 2"]);
    const next = { report_interval: 300, modbus_channels: [ch(1, 11), ch(3, 30)] };
    expect(uc100.settings!.diff(desired, next).map((c) => c.label)).toEqual(["channel 1", "channel 3", "remove channel 2"]);
    expect(uc100.settings!.diff(next, next)).toEqual([]);
  });
  test("validation", () => {
    expect(uc100.settings!.validate({ modbus_channels: [ch(1, 1), ch(1, 2)] })).toContain("twice");
    expect(uc100.settings!.validate({ report_interval: 600, modbus_channels: [ch(1, 1)] })).toBeNull();
  });
  test("packing fits the downlink limit", () => {
    const chunks = Array.from({ length: 7 }, (_, i) => ({ label: `c${i}`, bytes: uc100Channel(ch(i + 1, i)) }));
    const frames = pack(chunks, 51);
    expect(frames.map((f) => f.bytes.length)).toEqual([45, 18]);
  });
});

describe("measurement rotation", () => {
  test("pages carry the pinned measurements", () => {
    const pages = planRotation(["energy_a_plus", "power_p_total"], ["a", "b", "c", "d", "e"], 4);
    expect(pages).toEqual([
      ["energy_a_plus", "power_p_total", "a", "b"],
      ["energy_a_plus", "power_p_total", "c", "d"],
      ["energy_a_plus", "power_p_total", "e"],
    ]);
    expect(() => planRotation(["a", "b", "c"], ["d"], 2)).toThrow();
  });
  test("frame encoding uses the decoder ids", () => {
    const frame = { fPort: 10, prefixHex: "A0", countByte: true, suffixHex: "", maxIds: 10 };
    expect(hex(encodeMeasurementPage(frame, { power_p_total: 0x10, energy_a_plus: 0x2e }, ["power_p_total", "energy_a_plus"]))).toBe("a002102e");
    expect(() => encodeMeasurementPage(frame, {}, ["nope"])).toThrow();
  });
});

// UC100 v2 (uc100-v2-encoder.js setModbusSerialPortConfig / setModbusChannel / setModbusChannelName). The expected frames
// are also what the UC100 payload workbook generates for the Kron Mult-K NG it configures (D109).
describe("uc100 v2 frames", () => {
  test("serial port, channel, channel name, 64-bit types", () => {
    expect(hex(uc100Serial(9600, 8, 2, 0))).toBe("f97880250000080200");
    expect(hex(uc100Serial(19200, 8, 1, 2))).toBe("f978004b0000080102");
    expect(() => uc100Serial(9601, 8, 1, 0)).toThrow();
    expect(hex(uc100Channel({ channel_id: 1, slave_id: 1, register_address: 3900, register_type: 2, quantity: 1, sign: 1 }))).toBe("ffef0101013c0f0211");
    expect(hex(uc100Channel({ channel_id: 6, slave_id: 1, register_address: 200, register_type: 13, quantity: 2, sign: 0 }))).toBe("ffef010601c8000d02");
    expect(hex(uc100ChannelName(1, "Erro_KRON"))).toBe("ffef0201094572726f5f4b524f4e");
    expect(() => uc100ChannelName(1, "Tensão")).toThrow();
    expect(() => uc100ChannelName(1, "a".repeat(17))).toThrow();
    // HOLD_INT64_ABCDEFGH = 38 (PM5500 64-bit energies)
    expect(hex(uc100Channel({ channel_id: 7, slave_id: 1, register_address: 3203, register_type: 38, quantity: 1, sign: 1 }))).toBe("ffef010701830c2611");
    expect(() => uc100Channel({ channel_id: 7, slave_id: 1, register_address: 1, register_type: 42, quantity: 1, sign: 0 })).toThrow();
  });
  test("settings diff: serial first, then each channel with its name", () => {
    const desired = { serial_baud_rate: 9600, serial_data_bits: 8, serial_stop_bits: 2, serial_parity: 0, report_interval: 900, modbus_channels: [{ channel_id: 1, slave_id: 1, register_address: 3900, register_type: 2, quantity: 1, sign: 1, name: "Erro_KRON" }] };
    expect(uc100.settings!.validate(desired)).toBeNull();
    expect(uc100.settings!.diff(null, desired).map((c) => c.label)).toEqual(["RS-485 9600 8N2", "report interval 900s", "channel 1", "channel 1 name"]);
    expect(uc100.settings!.diff(desired, desired)).toEqual([]);
    expect(uc100.settings!.validate({ serial_baud_rate: 9600 })).toContain("go together");
  });
});

// Kron KS-3000 (D109): the manuals' own examples.
describe("kron ks-3000 commands", () => {
  test("LoRa CFG / HRR (LoRa - Uplink e Downlink rev 1.5, §8 and §10)", async () => {
    const { ks3000LoraSelect, ks3000LoraRead } = await import("../src/lns/codecs/kron");
    const txt = (b: number[]) => Buffer.from(b).toString("ascii");
    // "intervalo de envio a cada 15 minutos, grandezas U0, I0 e EA, TP = 1, TC = 40 e TL00"
    expect(txt(ks3000LoraSelect(["voltage_u_ll_avg", "current_i_avg", "energy_a_plus"], { intervalMin: 15, tp: 1, tc: 40, tl: 0 }))).toBe("CFG:15 2 16 200 0 0 0 0 0 0 0 1.0 40.0 0");
    expect(Buffer.from(ks3000LoraRead(40001, 7)).toString("base64")).toBe("SFJSOjQwMDAxLDc="); // the manual's Everynet example
    expect(() => ks3000LoraSelect(["current_in"], { intervalMin: 15, tp: 1, tc: 40, tl: 0 })).toThrow(); // address 18 is "Reservado"
    expect(() => ks3000LoraSelect(["voltage_u1"], { intervalMin: 15, tp: 0, tc: 40, tl: 0 })).toThrow();
    expect(() => ks3000LoraSelect(["voltage_u1"], { intervalMin: 15, tp: 1, tc: 40, tl: 3 })).toThrow();
    expect(() => ks3000LoraRead(40001, 9)).toThrow();
  });
  test("MQTT selection and coil (Protocolo MQTT rev 3.2, §7.3-7.4)", async () => {
    const { ks3000MqttSelect, ks3000MqttCoil, ks3000MqttTopic } = await import("../src/lns/codecs/kron");
    expect(ks3000MqttSelect(["voltage_u_ll_avg"], "123456")).toEqual({ "999-999": { id: "123456", G1: "30003", G2: "65535" } });
    const ten = ["voltage_u_ll_avg", "voltage_u12", "voltage_u23", "voltage_u31", "voltage_u1", "voltage_u2", "voltage_u3", "current_i_avg", "current_i1", "current_i2"];
    const all = ks3000MqttSelect(ten, "000001")["999-999"]!;
    expect(all.G10).toBe("30023");
    expect(all.G11).toBeUndefined(); // ten fill the list: no terminator
    expect(ks3000MqttCoil("080", "123456")).toEqual({ "999-999": { id: "123456", COIL: "080" } });
    expect(ks3000MqttTopic("0000001")).toBe("ks-01/0000001/reply");
  });
  test("the KS-3000 codec pages a selection into CFG commands", async () => {
    const { codecFor, planRotation } = await import("../src/lns/codecs");
    const c = codecFor("ks3000_lora")!;
    expect(Object.keys(c.measurementIds!)).not.toContain("current_in");
    const cfg = { intervalMin: 15, tp: 1, tc: 40, tl: 0 };
    expect(c.selection!.validate({ ...cfg })).toBeNull();
    expect(c.selection!.validate({ intervalMin: 15 })).not.toBeNull();
    const pages = planRotation(["energy_a_plus"], ["voltage_u1", "voltage_u2", "voltage_u3", "current_i1", "current_i2", "current_i3", "power_p1", "power_p2", "power_p3", "power_factor"], 10);
    expect(pages.length).toBe(2);
    for (const p of pages) expect(c.selection!.encode!(p, cfg).length).toBeLessThanOrEqual(51);
  });

  test("KS-3000 Wi-Fi: a page = the selection on ks-01/{serial}/reply, then coil 080 (D109)", async () => {
    const { codecFor } = await import("../src/lns/codecs");
    const c = codecFor("ks3000_wifi")!;
    expect(Object.keys(c.measurementIds!)).not.toContain("current_in");
    const msgs = c.mqtt!.pageMessages(["voltage_u_ll_avg", "current_i_avg"], "0000123");
    expect(msgs.map((m) => m.topic)).toEqual(["ks-01/0000123/reply", "ks-01/0000123/reply"]);
    const sel = JSON.parse(msgs[0]!.payload)["999-999"];
    // manual §7.3: G = the Input Register (30001 + address), 65535 ends the list
    expect({ G1: sel.G1, G2: sel.G2, G3: sel.G3 }).toEqual({ G1: "30003", G2: "30017", G3: "65535" });
    expect(sel.id).toMatch(/^\d{6}$/);
    expect(msgs[0]!.expect).toEqual(["voltage_u_ll_avg", "current_i_avg"]);
    expect(JSON.parse(msgs[1]!.payload)["999-999"].COIL).toBe("080");
    expect(msgs[1]!.expect).toBeUndefined();
    expect(() => c.mqtt!.pageMessages(["voltage_u1"], "a/b")).toThrow();
  });
});
