// A LoRaWAN device's keys as typed in a form (LorawanKeys.tsx): checks and the API body.
import type { Activation, DeviceKeysBody } from "@/lib/lns";

const hex = (n: number, v: string) => new RegExp(`^[0-9a-fA-F]{${n}}$`).test(v);

export type KeyDraft = { activation: Activation; appKey: string; joinEui: string; devAddr: string; nwkSKey: string; appSKey: string };
export const emptyKeys: KeyDraft = { activation: "otaa", appKey: "", joinEui: "", devAddr: "", nwkSKey: "", appSKey: "" };

export function keysValid(k: KeyDraft) {
  return k.activation === "otaa" ? hex(32, k.appKey) && (!k.joinEui || hex(16, k.joinEui)) : hex(8, k.devAddr) && hex(32, k.nwkSKey) && hex(32, k.appSKey);
}
export function keysBody(k: KeyDraft): DeviceKeysBody {
  return k.activation === "otaa" ? { activation: "otaa", appKey: k.appKey, ...(k.joinEui ? { joinEui: k.joinEui } : {}) } : { activation: "abp", devAddr: k.devAddr, nwkSKey: k.nwkSKey, appSKey: k.appSKey };
}
