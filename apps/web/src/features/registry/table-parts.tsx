import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { fmtAgo } from "./fmt-ago";
import { fmtDateTime, fmtNumber, sensorTypeLabel, t } from "@/i18n";
import { cn } from "@/lib/utils";
import type { ActivitySource } from "./activity";
import type { SortState } from "./use-sort";

// A sortable column title (features/registry/use-sort.ts).
export function SortTh({ k, sort, onSort, children, className }: { k: string; sort: SortState; onSort: (k: string) => void; children: React.ReactNode; className?: string }) {
  const on = sort?.key === k;
  const Icon = !on ? ArrowUpDown : sort.dir === 1 ? ArrowUp : ArrowDown;
  return (
    <th className={cn("p-2", className)} aria-sort={!on ? "none" : sort.dir === 1 ? "ascending" : "descending"}>
      <button type="button" onClick={() => onSort(k)} className={cn("inline-flex items-center gap-1 uppercase hover:text-foreground", on && "text-foreground")} title={t("registry.sortBy")}>
        {children}
        <Icon className={cn("size-3", !on && "opacity-40")} />
      </button>
    </th>
  );
}

// Last activity: date and time, how long ago, colored by freshness (green < 1 h, amber < 24 h).
export function SeenCell({ seen, now }: { seen: { t: number; source: ActivitySource } | undefined; now: number }) {
  if (!seen) return <td className="p-2 text-xs text-muted-foreground">{t("registry.neverSeen")}</td>;
  const age = now - seen.t;
  const tone = age < 3_600_000 ? "bg-emerald-500" : age < 86_400_000 ? "bg-amber-500" : "bg-muted-foreground/40";
  return (
    <td className="whitespace-nowrap p-2 text-xs" title={t(`registry.seenSource.${seen.source}`)}>
      <span className={cn("mr-1.5 inline-block size-2 rounded-full align-middle", tone)} />
      {fmtDateTime(seen.t)}
      <span className="block pl-3.5 text-muted-foreground">{fmtAgo(age)}</span>
    </td>
  );
}

// A sensor's newest value with its time.
export function ValueCell({ last, now }: { last: { v: number; t: number } | undefined; now: number }) {
  if (!last) return <td className="p-2 text-xs text-muted-foreground">—</td>;
  const digits = Math.abs(last.v) >= 100 ? 1 : Math.abs(last.v) >= 1 ? 2 : 3;
  return (
    <td className="whitespace-nowrap p-2 text-xs" title={fmtDateTime(last.t)}>
      <span className="font-mono text-sm tabular-nums">{fmtNumber(last.v, { maximumFractionDigits: digits })}</span>
      <span className="block text-muted-foreground">{fmtAgo(now - last.t)}</span>
    </td>
  );
}

const fmtV = (v: number) => fmtNumber(v, { maximumFractionDigits: Math.abs(v) >= 100 ? 1 : Math.abs(v) >= 1 ? 2 : 3 });

// D133: a device's decoded sensor types with their newest values (KV LAST, else InfluxDB) -- the first few as chips, the
// rest in the "+n" title; each chip's title is that reading's time.
export function LastValuesCell({ values, max = 4 }: { values: Record<string, { v: number; t: number }> | undefined; max?: number }) {
  const list = Object.entries(values ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (!list.length) return <td className="p-2 text-xs text-muted-foreground">—</td>;
  const rest = list.slice(max);
  return (
    <td className="p-2">
      <div className="flex max-w-80 flex-wrap gap-1">
        {list.slice(0, max).map(([type, x]) => (
          <span key={type} className="inline-flex items-baseline gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px]" title={fmtDateTime(x.t)}>
            <span className="text-muted-foreground">{sensorTypeLabel(type)}</span>
            <span className="font-mono tabular-nums">{fmtV(x.v)}</span>
          </span>
        ))}
        {rest.length > 0 && (
          <span className="rounded px-1 py-0.5 text-[11px] text-muted-foreground" title={rest.map(([type, x]) => `${sensorTypeLabel(type)}: ${fmtV(x.v)}`).join("\n")}>
            {t("registry.moreValues", { n: rest.length })}
          </span>
        )}
      </div>
    </td>
  );
}
