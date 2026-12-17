// "It measures": pick where in a place / equipment a device goes -- directly in it, one of its points, a preset or a
// name (measures.ts). Shown wherever a device is installed into a place or equipment.
import { pointPresetsOf, type PointMeasure, type PointPreset } from "@zc8/types";
import { t } from "@/i18n";
import type { TreeNode } from "./install";
import { presetName, type Measures } from "./measures";

export function MeasuresPicker({ target, points, value, onChange, className }: { target: TreeNode; points: TreeNode[]; value: Measures; onChange: (m: Measures) => void; className?: string }) {
  const offered = pointPresetsOf(target.category === "equipment" ? target.asset_type : null);
  const sel = value.kind === "here" ? "here" : value.kind === "point" ? `p:${value.id}` : value.kind === "preset" ? `s:${value.preset}` : "other";
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <select
        aria-label={t("install.measures.label")}
        title={t("install.measures.help")}
        className={className}
        value={sel}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "here") onChange({ kind: "here" });
          else if (v === "other") onChange({ kind: "other", name: "", measure: "consumption" });
          else if (v.startsWith("p:")) onChange({ kind: "point", id: v.slice(2) });
          else onChange({ kind: "preset", preset: v.slice(2) as PointPreset, n: "1" });
        }}
      >
        <option value="here">{target.category === "equipment" ? t("install.measures.onIt") : t("install.measures.here")}</option>
        {points.length > 0 && (
          <optgroup label={t("install.measures.existing")}>
            {points.map((p) => (
              <option key={p.id} value={`p:${p.id}`}>
                ● {p.asset_name}
              </option>
            ))}
          </optgroup>
        )}
        <optgroup label={t("install.measures.newPoint")}>
          {offered.map((p) => (
            <option key={p} value={`s:${p}`}>
              + {presetName(p, p === "circuit" ? "n" : undefined).replace(" n", " …")}
            </option>
          ))}
          <option value="other">+ {t("install.measures.other")}</option>
        </optgroup>
      </select>
      {value.kind === "preset" && value.preset === "circuit" && (
        <input inputMode="numeric" maxLength={4} value={value.n} onChange={(e) => onChange({ ...value, n: e.target.value.replace(/[^0-9A-Za-z]/g, "") })} aria-label={t("install.measures.number")} className={`${className ?? ""} w-16`} />
      )}
      {value.kind === "other" && (
        <>
          <input value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} maxLength={120} placeholder={t("install.measures.name")} aria-label={t("install.measures.name")} className={`${className ?? ""} w-44`} />
          <select value={value.measure} onChange={(e) => onChange({ ...value, measure: e.target.value as PointMeasure })} aria-label={t("supply.measure.label")} className={className}>
            <option value="consumption">{t("supply.measure.consumption")}</option>
            <option value="condition">{t("supply.measure.condition")}</option>
          </select>
        </>
      )}
    </span>
  );
}
