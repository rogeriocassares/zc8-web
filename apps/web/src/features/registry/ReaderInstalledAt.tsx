// D141: where a meter reader (a UC100, a pulse counter) is -- with the meters it reads, at their supply points. It isn't
// installed by hand: attach it to a meter (Inventory › the meter › Read by) and it measures where that meter stands.
import { useQuery } from "@tanstack/react-query";
import { MapPin } from "lucide-react";
import { t } from "@/i18n";
import { metersQuery } from "./meters-api";

export function ReaderInstalledAt({ deviceId }: { deviceId: string }) {
  const meters = useQuery(metersQuery);
  const mine = (meters.data ?? []).filter((m) => m.readBy.some((r) => r.deviceId === deviceId));
  return (
    <section className="rounded-lg border p-3 text-sm">
      <h3 className="mb-1 flex items-center gap-1.5 text-sm font-semibold">
        <MapPin className="size-4 text-muted-foreground" /> {t("reader.installedTitle")}
      </h3>
      {mine.length ? (
        <ul className="grid gap-0.5 text-xs">
          {mine.map((m) => (
            <li key={m.id}>
              <span className="font-medium">{m.name}</span>
              <span className="text-muted-foreground"> · {m.at ?? t("reader.meterNotPlaced")}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">{t("reader.none")}</p>
      )}
    </section>
  );
}
