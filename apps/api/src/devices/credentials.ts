// Device NATS credentials (apps/docs/src/content/docs/engineering/nats-design.md §6): a random secret, stored only as SHA-256 in
// public.device_credentials, returned exactly once as the device token zd1_{device}_{secret}
// ({device} = 32-hex subject token). services/nats-auth and services/input/upload verify it via
// packages/go-infra/postgres (cached 60s, so a rotation/revocation takes up to a minute).
import { createHash, randomBytes } from "crypto";
import { eq } from "drizzle-orm";
import { subjectToken } from "@zc8/types";
import { db } from "../db/client";
import { deviceCredentials } from "../db/schema";

// A meter that is its own MQTT client (KS-3000 Wi-Fi, D109) takes the same credential as its MQTT password, shaped
// zm1_{device}_{secret}: Kron's token field holds 60 characters, so the secret is 23 hex (92 bits) and services/nats-auth
// gives that login the meter's MQTT topics only.
export const MQTT_METER_MODELS = new Set(["ks3000_wifi"]);

// D111: a LoRaWAN device or gateway never logs into zc8 itself -- its readings come through its network server
// (ChirpStack / ThingPark, services/input/lns, with the server's own credential). A device token for it would only let
// whoever holds it publish readings as that device, so none is issued.
export const viaNetworkServer = (d: { device_type: string; kind?: string | null }) => d.device_type === "lorawan" || d.kind === "gateway";
export async function issueDeviceCredential(deviceId: string, model?: string): Promise<{ token: string; secret: string }> {
  const meter = !!model && MQTT_METER_MODELS.has(model);
  const secret = meter ? randomBytes(12).toString("hex").slice(0, 23) : randomBytes(24).toString("hex");
  const secret_sha256 = createHash("sha256").update(secret).digest("hex");
  await db
    .insert(deviceCredentials)
    .values({ device_id: deviceId, secret_sha256 })
    .onConflictDoUpdate({ target: deviceCredentials.device_id, set: { secret_sha256, rotated_at: new Date(), active: true } });
  return { token: `${meter ? "zm1" : "zd1"}_${subjectToken(deviceId)}_${secret}`, secret };
}

export async function revokeDeviceCredential(deviceId: string): Promise<void> {
  await db.update(deviceCredentials).set({ active: false, rotated_at: new Date() }).where(eq(deviceCredentials.device_id, deviceId));
}
