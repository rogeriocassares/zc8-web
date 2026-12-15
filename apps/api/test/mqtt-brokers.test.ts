// D112: a broker input's topic must name the device in exactly one "+" level (src/routes/mqtt-brokers.ts).
import { describe, expect, test } from "bun:test";
import { validBrokerTopic } from "../src/routes/mqtt-brokers";

describe("MQTT broker topics", () => {
  test("one + level, the device id", () => {
    expect(validBrokerTopic("device/+/telemetry")).toBe(true);
    expect(validBrokerTopic("site/a/+/up")).toBe(true);
  });
  test("no wildcard sprawl", () => {
    for (const bad of ["device/#", "device/+/+", "device/telemetry", "#", "device/x+/telemetry", "device//+"]) expect(validBrokerTopic(bad)).toBe(false);
  });
});
