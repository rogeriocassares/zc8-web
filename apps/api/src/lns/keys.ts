// A LoRaWAN device's keys (lns.device_keys), kept so moving it between network servers needs nothing typed again.
// Encrypted with SECRETS_KEY; decrypted only here, server-side, to provision a network server -- never returned by the API
// (status() says what is set, never a value).
import { eq } from "drizzle-orm";
import { db } from "../db/client";
import { lnsDeviceKeys } from "../db/lns/schema";
import { decryptSecret, encryptSecret } from "../lib/secrets";

export type DeviceKeys = { activation: "otaa"; appKey: string; joinEui?: string | null } | { activation: "abp"; devAddr: string; nwkSKey: string; appSKey: string };
type Tx = Pick<typeof db, "insert" | "select">;

export async function saveKeys(tx: Tx, orgId: string, deviceId: string, k: DeviceKeys, userId: string | null) {
  const row =
    k.activation === "otaa"
      ? { activation: "otaa" as const, appKeyEnc: encryptSecret(k.appKey.toLowerCase()), joinEui: k.joinEui?.toLowerCase() || null, devAddr: null, nwkSKeyEnc: null, appSKeyEnc: null }
      : { activation: "abp" as const, appKeyEnc: null, joinEui: null, devAddr: k.devAddr.toLowerCase(), nwkSKeyEnc: encryptSecret(k.nwkSKey.toLowerCase()), appSKeyEnc: encryptSecret(k.appSKey.toLowerCase()) };
  await tx
    .insert(lnsDeviceKeys)
    .values({ registryDeviceId: deviceId, organizationId: orgId, ...row, updatedBy: userId })
    .onConflictDoUpdate({ target: lnsDeviceKeys.registryDeviceId, set: { ...row, updatedAt: new Date(), updatedBy: userId } });
}

export async function loadKeys(deviceId: string): Promise<DeviceKeys | null> {
  const [r] = await db.select().from(lnsDeviceKeys).where(eq(lnsDeviceKeys.registryDeviceId, deviceId));
  if (!r) return null;
  if (r.activation === "otaa" && r.appKeyEnc) return { activation: "otaa", appKey: decryptSecret(r.appKeyEnc), joinEui: r.joinEui };
  if (r.activation === "abp" && r.devAddr && r.nwkSKeyEnc && r.appSKeyEnc) return { activation: "abp", devAddr: r.devAddr, nwkSKey: decryptSecret(r.nwkSKeyEnc), appSKey: decryptSecret(r.appSKeyEnc) };
  return null;
}

// What is set -- never a key value (the JoinEUI and DevAddr are identifiers, not secrets).
export async function keyStatus(deviceId: string) {
  const [r] = await db.select({ activation: lnsDeviceKeys.activation, joinEui: lnsDeviceKeys.joinEui, devAddr: lnsDeviceKeys.devAddr, updatedAt: lnsDeviceKeys.updatedAt }).from(lnsDeviceKeys).where(eq(lnsDeviceKeys.registryDeviceId, deviceId));
  return r ? { activation: r.activation, joinEui: r.joinEui, devAddr: r.devAddr, updatedAt: r.updatedAt } : null;
}
