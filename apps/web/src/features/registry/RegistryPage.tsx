import { useState } from "react";
import { t } from "@/i18n";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { registryFetch } from "./api";
import type { Asset, Device, Sensor, ModbusChannel } from "./types";
import { DevicesTab } from "./DevicesTab";
import { LiveFeed } from "@/features/devices/LiveFeed";
import { ToClassify } from "./Classify";

export type Status = { message: string; kind: "ok" | "error" } | null;

// D101: the Devices app's one table. Everything about a device -- its sensors, Modbus channels, installation, groups,
// commands -- is in its device view (DevicesTab); places are Places' place view, equipment Inventory's.
export function RegistryPage({ org, canAdmin }: { org: string; canAdmin: boolean }) {
  const [status, setStatus] = useState<Status>(null);
  const queryClient = useQueryClient();

  const assetsQuery = useQuery({ queryKey: ["registry", "assets"], queryFn: () => registryFetch<Asset[]>("/assets") });
  const devicesQuery = useQuery({ queryKey: ["registry", "devices"], queryFn: () => registryFetch<Device[]>("/devices") });
  const sensorsQuery = useQuery({ queryKey: ["registry", "sensors"], queryFn: () => registryFetch<Sensor[]>("/sensors") });
  const channelsQuery = useQuery({ queryKey: ["registry", "channels"], queryFn: () => registryFetch<ModbusChannel[]>("/modbus-channels") });

  async function reload() {
    await queryClient.invalidateQueries({ queryKey: ["registry"] });
  }

  const loading = !assetsQuery.data || !devicesQuery.data || !sensorsQuery.data || !channelsQuery.data;

  return (
    <div>
      {status && (
        <div className={`mb-4 rounded-lg px-3 py-2 text-sm ${status.kind === "error" ? "bg-destructive/10 text-destructive" : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"}`}>
          {status.message}
        </div>
      )}
      {loading ? (
        <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
      ) : (
        <>
          {canAdmin && <ToClassify assets={assetsQuery.data!} onDone={reload} setStatus={setStatus} />}
          <LiveFeed org={org} mode="devices" devices={devicesQuery.data!} assets={assetsQuery.data!} sensors={sensorsQuery.data!} />
          <DevicesTab
            org={org}
            canAdmin={canAdmin}
            devices={devicesQuery.data!}
            assets={assetsQuery.data!}
            sensors={sensorsQuery.data!}
            channels={channelsQuery.data!}
            reload={reload}
            setStatus={setStatus}
          />
        </>
      )}
    </div>
  );
}
