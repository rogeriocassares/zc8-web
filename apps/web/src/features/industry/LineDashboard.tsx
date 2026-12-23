import { useMemo } from "react";
import { ChartGroup, ChartToolbar, GroupChart } from "@/components/charts/ChartGroup";
import type { Trace } from "@/components/charts/SignalChart";
import { fmtNumber, t, type MessageKey } from "@/i18n";
import { SIM_METRIC_UNIT, simulateLine, type SimMetric } from "./simulate";

// D148: a simulated line's dashboard -- today's OEE (availability x performance x quality), units, energy and stops,
// and its last 24 hours (units per hour, the line's power, each block's process value). Computed by simulate.ts.

// Categorical order (the dataviz reference palette, light steps): blocks keep their slot by position on the line.
const SERIES = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6"];
const HOUR = 3_600_000;

export function LineDashboard({ lineId, blocks, now }: { lineId: string; blocks: { id: string; name: string; type: string | null }[]; now: number }) {
  // The simulator works per minute: recompute once a minute, not on every tick.
  const minute = Math.floor(now / 60_000);
  const sim = useMemo(() => simulateLine(lineId, blocks, minute * 60_000), [lineId, blocks, minute]);
  const k = sim.kpi;
  const nameOf = new Map(blocks.map((b) => [b.id, b.name]));
  const colorOf = new Map(blocks.map((b, i) => [b.id, SERIES[i % SERIES.length]!]));
  const byMetric = new Map<SimMetric, typeof sim.metrics>();
  for (const m of sim.metrics) byMetric.set(m.key, [...(byMetric.get(m.key) ?? []), m]);
  const pct = (v: number) => fmtNumber(v, { style: "percent", maximumFractionDigits: 1 });

  const tiles: { label: string; value: string; help?: string }[] = [
    { label: t("manufacturing.sim.oee"), value: pct(k.oee), help: t("manufacturing.sim.oeeHelp") },
    { label: t("manufacturing.sim.availability"), value: pct(k.availability) },
    { label: t("manufacturing.sim.performance"), value: pct(k.performance) },
    { label: t("manufacturing.sim.quality"), value: pct(k.quality) },
    { label: t("manufacturing.sim.unitsToday"), value: fmtNumber(k.unitsToday), help: t("manufacturing.sim.rejectsToday", { n: fmtNumber(k.rejectsToday) }) },
    { label: t("manufacturing.sim.energyToday"), value: `${fmtNumber(k.energyTodayKwh, { maximumFractionDigits: 0 })} kWh` },
    { label: t("manufacturing.sim.powerNow"), value: `${fmtNumber(k.powerNowKw, { maximumFractionDigits: 1 })} kW` },
    { label: t("manufacturing.sim.stopsToday"), value: fmtNumber(k.stopsToday) },
  ];

  const unitsTraces: Trace[] = [
    { label: t("manufacturing.sim.goodUnits"), key: "good", color: SERIES[0]!, x: sim.hourX, y: sim.units, kind: "bars", width: HOUR * 0.8, unit: "un" },
    { label: t("manufacturing.sim.rejected"), key: "rejected", color: SERIES[1]!, x: sim.hourX, y: sim.rejects, kind: "bars", width: HOUR * 0.8, unit: "un" },
  ];
  const powerTraces: Trace[] = [{ label: t("manufacturing.sim.linePower"), color: SERIES[0]!, x: sim.x, y: sim.powerKw, kind: "area", unit: "kW" }];

  return (
    <div className="flex flex-col gap-3 border-t p-4">
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
        {tiles.map((tile) => (
          <div key={tile.label} className="rounded-md border bg-background px-3 py-2" title={tile.help}>
            <dt className="truncate text-[11px] text-muted-foreground">{tile.label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{tile.value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground">{t("manufacturing.sim.nominal", { n: k.nominal })}</p>
      <ChartGroup full={sim.full} minSpan={10 * 60_000}>
        <ChartToolbar className="justify-end" />
        <GroupChart title={t("manufacturing.sim.unitsPerHour")} unit="un" traces={unitsTraces} time height={130} legend />
        <GroupChart title={t("manufacturing.sim.linePower")} unit="kW" traces={powerTraces} time showX={byMetric.size === 0} height={110} />
        {[...byMetric.entries()].map(([key, ms]) => (
          <GroupChart
            key={key}
            title={t(`manufacturing.sim.metric.${key}` as MessageKey)}
            unit={SIM_METRIC_UNIT[key]}
            traces={ms.map((m) => ({ label: nameOf.get(m.assetId) ?? "", key: m.assetId, color: colorOf.get(m.assetId)!, x: sim.x, y: m.y, unit: SIM_METRIC_UNIT[key] }))}
            time
            showX
            height={110}
          />
        ))}
      </ChartGroup>
    </div>
  );
}
