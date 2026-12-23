// D141/D144: where a meter reader (a UC100, a pulse counter) is installed = the METER it reads, never a place: it measures
// where its meters stand. D155: it is attached at the meter's supply point (Places / Energy-Water › Supply › Meters ›
// the meter › Who reads it, MeterReaders); the Devices tab only lists the meters it reads.
import { useQuery } from "@tanstack/react-query";
import { Gauge } from "lucide-react";
import { t } from "@/i18n";
import { metersQuery } from "./meters-api";

// D150: the Devices tab's read-only view of a reader -- the meters it reads; attaching is done at the meter's supply point (D155).
export function ReaderMetersSummary({ deviceId }: { deviceId: string }) {
  const meters = useQuery(metersQuery);
  const mine = (meters.data ?? []).filter((m) => m.readBy.some((r) => r.deviceId === deviceId));
  return (
    <section className="grid gap-2 rounded-lg border p-3 text-sm">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        <Gauge className="size-4 text-muted-foreground" /> {t("reader.installedTitle")}
      </h3>
      {mine.length ? (
        <ul className="grid gap-1 text-xs">
          {mine.map((m) => (
            <li key={m.id} className="rounded border bg-background px-2 py-1.5">
              <span className="font-medium">{m.name}</span>
              <span className="text-muted-foreground"> · {m.at ?? t("reader.meterNotPlaced")}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-amber-700 dark:text-amber-400">{t("reader.none")}</p>
      )}
      <p className="text-xs text-muted-foreground">{t("reader.inPlaces")}</p>
    </section>
  );
}
