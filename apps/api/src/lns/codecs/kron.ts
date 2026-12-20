// Kron KS-3000 commands (D109), from Kron's manuals -- never typed from memory:
//   LoRa: "Manual do Usuário LoRa - Uplink e Downlink" rev 1.5 (jan/2025), §6 (addresses), §8 (HRR), §10 (CFG).
//   Wi-Fi: "Konect/KS-3000 - IoT - Protocolo MQTT" rev 3.2 (nov/2021), §7.3-7.4 (topic ks-01/{serial}/reply, JSON).
// Both select which quantities (at most 10 on the KS-3000) the meter sends; the engine cycles pages of them (D33).
import { CodecError } from "./types";

// Manual §6 "Grandezas enviadas para a nuvem via LoRa": a quantity's LoRa address (its Input Register 3xxxx is 30001 +
// address: U0 = 2 = 30003, the MQTT manual's own example). Only quantities with a zc8 sensor type are listed; address
// 18 (neutral current) is "Reservado" in the LoRa table, so current_in can't be selected.
export const KS3000_ADDRESSES: Record<string, number> = {
  voltage_u_ll_avg: 2, voltage_u12: 4, voltage_u23: 6, voltage_u31: 8, voltage_u1: 10, voltage_u2: 12, voltage_u3: 14,
  current_i_avg: 16, current_i1: 20, current_i2: 22, current_i3: 24, frequency: 26,
  power_p_total: 34, power_p1: 36, power_p2: 38, power_p3: 40, power_q_total: 42, power_q1: 44, power_q2: 46, power_q3: 48,
  power_s_total: 50, power_s1: 52, power_s2: 54, power_s3: 56, power_factor: 58, power_factor1: 60, power_factor2: 62, power_factor3: 64,
  // pulse inputs 1-2 (EDP-n counter, EDPnS state) and output 1's state (OUT1S, the relay): §6, rev 1.6; EDP-3 / OUT2S are
  // the Konect's only (MQTT manual §4)
  c1_count: 94, c2_count: 96, c1_state: 110, c2_state: 111, digital_output: 113,
  horimetre: 160, energy_a_plus: 200, energy_q_plus: 202, energy_a_minus: 204, energy_q_minus: 206, energy_s_total: 224, error_code: 3900,
};
export const KS3000_MAX_QUANTITIES = 10;
export const KS3000_TL = [0, 1, 2, 48, 49]; // connection type (MQTT manual §7.3 table)

const ascii = (s: string) => [...Buffer.from(s, "ascii")];
const addressOf = (sensorType: string) => {
  const a = KS3000_ADDRESSES[sensorType];
  if (a === undefined) throw new CodecError(`${sensorType} can't be selected on a KS-3000`);
  return a;
};
const ratio = (v: unknown, name: string) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 1 || v > 9999.99) throw new CodecError(`${name} must be 1.00-9999.99 (the meter's own ratio)`);
  return v;
};

// The LoRa selection command (manual §10): "CFG:IA G1 ... G10 TP TC TL", unused G = 0. It rewrites the meter's
// transformer ratios (TP, TC) and connection type (TL) too, so they must be the meter's current values.
// Manual example: CFG:15 2 16 200 0 0 0 0 0 0 0 1.0 40.0 0
export type KS3000Config = { intervalMin: number; tp: number; tc: number; tl: number };
export function validateKS3000Config(c: Partial<KS3000Config>): KS3000Config {
  if (!Number.isInteger(c.intervalMin) || c.intervalMin! < 1 || c.intervalMin! > 65535) throw new CodecError("send interval must be 1-65535 minutes");
  if (!KS3000_TL.includes(c.tl as number)) throw new CodecError(`TL (connection type) must be one of ${KS3000_TL.join(", ")}`);
  return { intervalMin: c.intervalMin!, tp: ratio(c.tp, "TP"), tc: ratio(c.tc, "TC"), tl: c.tl! };
}
const decimal = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(Math.round(v * 100) / 100));
export function ks3000LoraSelect(sensorTypes: string[], cfg: KS3000Config): number[] {
  if (sensorTypes.length > KS3000_MAX_QUANTITIES) throw new CodecError(`a KS-3000 sends at most ${KS3000_MAX_QUANTITIES} quantities`);
  const g = [...sensorTypes.map(addressOf), ...Array(KS3000_MAX_QUANTITIES - sensorTypes.length).fill(0)];
  const c = validateKS3000Config(cfg);
  return ascii(`CFG:${c.intervalMin} ${g.join(" ")} ${decimal(c.tp)} ${decimal(c.tc)} ${c.tl}`);
}

// Reading the meter's holding registers (manual §8): "HRR:40001,7" (at most 8 registers). 40001-40007 = TP, TC, TL, TI...
export function ks3000LoraRead(register: number, count: number): number[] {
  if (!Number.isInteger(register) || register < 40001 || register > 49999) throw new CodecError("register must be 40001-49999");
  if (!Number.isInteger(count) || count < 1 || count > 8) throw new CodecError("read 1-8 registers at a time");
  return ascii(`HRR:${register},${count}`);
}

// The Wi-Fi (MQTT) selection (manual §7.3): published on ks-01/{serial}/reply. G = the Input Register; 65535 ends the list.
// The meter reboots after a change; Coil 080 then clears its MQTT buffer (§7.4, one coil per message).
export const ks3000MqttTopic = (serial: string) => {
  if (!/^[0-9A-Za-z]{1,20}$/.test(serial)) throw new CodecError("the meter's serial number names its MQTT topic");
  return `ks-01/${serial}/reply`;
};
const MQTT_ID = "999-999"; // "Command ID, deve ter sempre este valor"
const messageId = () => String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
export function ks3000MqttSelect(sensorTypes: string[], messageId: string): Record<string, Record<string, string>> {
  if (sensorTypes.length < 1 || sensorTypes.length > KS3000_MAX_QUANTITIES) throw new CodecError(`select 1-${KS3000_MAX_QUANTITIES} quantities`);
  if (!/^\d{6}$/.test(messageId)) throw new CodecError("message id: 6 digits");
  const body: Record<string, string> = { id: messageId };
  sensorTypes.forEach((s, i) => (body[`G${i + 1}`] = String(30001 + addressOf(s))));
  if (sensorTypes.length < KS3000_MAX_QUANTITIES) body[`G${sensorTypes.length + 1}`] = "65535";
  return { [MQTT_ID]: body };
}
// The relay (digital output 1). LoRa (manual §7): "COIL:031ON" / "COIL:031OFF", answered "COMM":OK. MQTT (§7.2):
// {"999-999": {"id": "123456", "sd1": "1"}}, "0" = off. The meter acts only when the relay is enabled in its
// calibration register ("Os Relés só serão ligados/desligados se estiverem habilitados no registro de calibração").
// Output 2 (COIL:032 / sd2) is the Konect's: the KS-3000 has one output.
const onOff = (p: Record<string, unknown>) => {
  if (p.state !== 1 && p.state !== 0) throw new CodecError("state must be on (1) or off (0)");
  return p.state === 1;
};
export const ks3000LoraRelay = (p: Record<string, unknown>) => ascii(`COIL:031${onOff(p) ? "ON" : "OFF"}`);
export const ks3000MqttRelay = (p: Record<string, unknown>, serial: string) => ({
  topic: ks3000MqttTopic(serial),
  payload: JSON.stringify({ [MQTT_ID]: { id: messageId(), sd1: onOff(p) ? "1" : "0" } }),
});
export const KS3000_RELAY_PARAMS = [{ name: "state", label: "Relay 1", type: "enum" as const, options: [{ value: 1, label: "On" }, { value: 0, label: "Off" }], default: 1 }];

export const ks3000MqttCoil = (coil: "006" | "040" | "062" | "080", messageId: string) => ({ [MQTT_ID]: { id: messageId, COIL: coil } });

// One rotation page over MQTT (§7.3-7.4): the selection (the meter reboots; verified when its next readings carry the
// page), then Coil 080 -- "sempre que alguma grandeza for configurada, deve ser enviado o Coil 80" (resets the MQTT
// buffer and its error code; KS-3000 firmware 2.0+). Message ids: any 6 digits.
export function ks3000MqttPage(page: string[], serial: string) {
  const topic = ks3000MqttTopic(serial);
  return [
    { label: "select", topic, payload: JSON.stringify(ks3000MqttSelect(page, messageId())), expect: page },
    { label: "clear the MQTT buffer (coil 080)", topic, payload: JSON.stringify(ks3000MqttCoil("080", messageId())) },
  ];
}
