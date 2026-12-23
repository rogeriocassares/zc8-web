// The device catalog as New device reads it (GET /api/registry/v0.1/device-models): vendor, model, connectivity, kind and,
// D150, what a model is -- its equipment type, the utilities it measures by itself (a device that is a meter) and its
// inputs (pulse, analog, RS-485: the meters it can read).
import { registryFetch } from "@/features/registry/api";

export type ModelVideo = { profile: string; streams: { key: "main" | "sub"; subtype: number; note?: string }[]; live: "main" | "sub"; channels: number; push: boolean; rtspPort: number; httpPort: number; events?: string[] };
export type ModelInput = { input: string; kind: "pulse" | "analog" | "digital" | "rs485" | "can"; types: string[]; note: string | null };
export type CatalogModel = {
  code: string;
  name: string;
  description: string | null;
  device_type: "lorawan" | "ip" | "other";
  kind: "end_device" | "gateway" | "camera" | "recorder";
  video: ModelVideo | null;
  equipment_type: string | null;
  vendor_code: string;
  vendor: string;
  aircraft: boolean;
  sensors: string[];
  utilities: ("energy" | "water" | "gas")[];
  inputs: ModelInput[];
  outputs: { output: string; kind: string; note: string | null }[]; // D152: relays, and what they may switch
};
export const deviceModelsQuery = { queryKey: ["registry", "device-models"], queryFn: () => registryFetch<CatalogModel[]>("/device-models"), staleTime: 5 * 60_000 };
