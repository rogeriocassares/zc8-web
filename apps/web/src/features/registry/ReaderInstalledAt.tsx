// D141/D144: where a meter reader (a UC100, a pulse counter) is installed = the METER it reads, never a place: it measures
// where its meters stand. A reader may read many meters (the UC100 is the Modbus master, its meters the slaves); a meter
// has one reader, so only meters nobody reads are offered. Picking one shows what attaching registers and sends it
// (MeterReaders, the same flow as Inventory › the meter › Read by).
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Gauge } from "lucide-react";
import { t } from "@/i18n";
import { meterModelsQuery, metersQuery } from "./meters-api";
import { MeterReaders } from "./MeterReaders";

export function ReaderInstalledAt({ deviceId, rs485 }: { deviceId: string; rs485: boolean }) {
  const meters = useQuery(metersQuery);
  const models = useQuery(meterModelsQuery);
  const [meterId, setMeterId] = useState("");
  const mine = (meters.data ?? []).filter((m) => m.readBy.some((r) => r.deviceId === deviceId));
  const iface = (code: string | null) => models.data?.find((x) => x.code === code)?.interface;
  const free = (meters.data ?? []).filter((m) => !m.readBy.length && (rs485 ? iface(m.model) === "rs485" : iface(m.model) === "pulse"));
  return (
    <section className="grid gap-2 rounded-lg border p-3 text-sm">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        <Gauge className="size-4 text-muted-foreground" /> {t("reader.installedTitle")}
      </h3>
      {mine.length ? (
        <ul className="grid gap-1 text-xs">
          {mine.map((m) => {
            const r = m.readBy.find((x) => x.deviceId === deviceId);
            return (
              <li key={m.id} className="rounded border bg-background px-2 py-1.5">
                <span className="font-medium">{m.name}</span>
                {r?.slaveId ? <span className="text-muted-foreground"> · {t("meterReaders.slave", { n: r.slaveId })}</span> : r?.input ? <span className="text-muted-foreground"> · {r.input}</span> : null}
                <span className="text-muted-foreground"> · {m.at ?? t("reader.meterNotPlaced")}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">{t("reader.none")}</p>
      )}
      <label className="grid gap-0.5 text-xs">
        <span className="text-muted-foreground">{rs485 ? t("reader.addMeter") : t("reader.addPulseMeter")}</span>
        <select className="h-8 rounded border bg-background px-2" value={meterId} onChange={(e) => setMeterId(e.target.value)}>
          <option value="">{free.length ? "—" : t("reader.noFreeMeter")}</option>
          {free.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
              {m.slaveId ? ` · ${t("meterReaders.slave", { n: m.slaveId })}` : ""}
              {m.at ? ` · ${m.at}` : ""}
            </option>
          ))}
        </select>
      </label>
      {meterId && <MeterReaders key={meterId} meterId={meterId} canEdit fixedDevice={deviceId} />}
    </section>
  );
}
