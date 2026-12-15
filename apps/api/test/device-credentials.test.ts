// D111: device credentials only for devices that log into zc8 themselves (src/devices/credentials.ts).
import { describe, expect, test } from "bun:test";
import { viaNetworkServer } from "../src/devices/credentials";

describe("device credentials", () => {
  test("a LoRaWAN device or gateway gets none: it sends through its network server", () => {
    expect(viaNetworkServer({ device_type: "lorawan", kind: "end_device" })).toBe(true);
    expect(viaNetworkServer({ device_type: "lorawan", kind: "gateway" })).toBe(true);
    expect(viaNetworkServer({ device_type: "ip", kind: "gateway" })).toBe(true);
  });
  test("a device that logs in itself gets one (NATS, HTTP, KS-3000 Wi-Fi over MQTT)", () => {
    expect(viaNetworkServer({ device_type: "ip", kind: "end_device" })).toBe(false);
    expect(viaNetworkServer({ device_type: "ip" })).toBe(false);
  });
});
