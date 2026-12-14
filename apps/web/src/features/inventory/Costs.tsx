import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { costsQuery, reportCsvUrl, reportQuery, type Costs as CostsData, type Overview } from "@/lib/inventory";
import { withTeam } from "@/lib/team-search";
import { fmtDate, fmtMoney, fmtNumber, t } from "@/i18n";
import { input } from "./ItemForm";

// D98: the Costs tab -- KPIs computed from the items' costs (items.value) and the documents
// (apps/api/src/routes/inventory-costs.ts). Every breakdown is one series in one hue with its numbers written
// out, so each list is its own table.

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "warn" }) {
  return (
    <div className="rounded-2xl border bg-card p-4 shadow-xs">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${tone === "warn" ? "text-amber-700 dark:text-amber-300" : ""}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

type Bar = { key: string; label: string; cost: number; n: number; priced?: number };
function Bars({ title, rows, currency, empty }: { title: string; rows: Bar[]; currency: string; empty?: string }) {
  const max = Math.max(0, ...rows.map((r) => r.cost));
  return (
    <section className="rounded-2xl border bg-card p-4 shadow-xs">
      <h3 className="mb-3 text-sm font-semibold">{title}</h3>
      {rows.length === 0 && <p className="text-sm text-muted-foreground">{empty ?? t("inventory.costs.none")}</p>}
      <ul className="grid gap-2">
        {rows.map((r) => (
          <li key={r.key} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 text-sm" title={`${r.label}: ${fmtMoney(r.cost, currency)} · ${t("inventory.costs.items", { n: r.n })}`}>
            <span className="truncate">{r.label}</span>
            <span className="h-2.5 overflow-hidden rounded-full bg-muted">
              <span className="block h-full rounded-full bg-primary" style={{ width: max > 0 ? `${Math.max(r.cost > 0 ? 2 : 0, (r.cost / max) * 100)}%` : "0%" }} />
            </span>
            <span className="text-right tabular-nums">
              {fmtMoney(r.cost, currency, { maximumFractionDigits: 0 })}
              <span className="ml-1.5 text-xs text-muted-foreground">
                {r.priced !== undefined && r.priced < r.n ? `${fmtNumber(r.priced)}/` : ""}
                {fmtNumber(r.n)}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Months({ rows, currency }: { rows: CostsData["byMonth"]; currency: string }) {
  const max = Math.max(0, ...rows.map((r) => r.cost));
  return (
    <section className="rounded-2xl border bg-card p-4 shadow-xs">
      <h3 className="mb-3 text-sm font-semibold">{t("inventory.costs.byMonth")}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("inventory.costs.noMonths")}</p>
      ) : (
        <div className="flex h-36 items-end gap-1 border-b">
          {rows.map((r) => {
            const label = fmtDate(`${r.month}-15T12:00:00`, { month: "short", year: "2-digit" });
            return (
              <div key={r.month} className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end" title={`${label}: ${fmtMoney(r.cost, currency)} · ${t("inventory.costs.items", { n: r.n })}`}>
                <div className="w-full max-w-8 rounded-t bg-primary group-hover:opacity-80" style={{ height: `${max > 0 ? Math.max(r.cost > 0 ? 2 : 0, (r.cost / max) * 100) : 0}%` }} />
                <span className="mt-1 hidden truncate text-[10px] text-muted-foreground sm:block">{label}</span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

// Items without a cost yet: each is priced on its own (open it, Cost › Set).
function Unpriced({ k, onOpenItem }: { k: CostsData; onOpenItem: (id: string) => void }) {
  return (
    <section className="rounded-2xl border bg-card p-4 shadow-xs">
      <h3 className="text-sm font-semibold">
        {t("inventory.costs.unpriced")} <span className="font-normal text-muted-foreground">({fmtNumber(k.unpricedTotal)})</span>
      </h3>
      <p className="mb-3 text-xs text-muted-foreground">{t("inventory.costs.unpricedHelp")}</p>
      {k.unpriced.length === 0 && <p className="text-sm text-muted-foreground">{t("inventory.costs.allPriced")}</p>}
      <ul className="flex flex-wrap gap-1.5">
        {k.unpriced.map((u) => (
          <li key={u.id}>
            <button type="button" className="rounded-lg border px-2 py-1 text-left text-xs hover:bg-muted" onClick={() => onOpenItem(u.id)} title={[u.category, u.model].filter(Boolean).join(" · ")}>
              {u.code && <span className="mr-1 font-mono text-muted-foreground">{u.code}</span>}
              {u.name}
            </button>
          </li>
        ))}
      </ul>
      {k.unpricedTotal > k.unpriced.length && <p className="mt-2 text-xs text-muted-foreground">{t("inventory.costs.moreUnpriced", { n: fmtNumber(k.unpricedTotal - k.unpriced.length) })}</p>}
    </section>
  );
}

// The installation report: one line per place (what is installed there + what installing cost), or one place in
// detail -- every item's cost as paid and its rate, every installation cost -- with a CSV of it.
function InstallationReport({ org, ov, team, onOpenItem }: { org: string; ov: Overview; team?: string; onOpenItem: (id: string) => void }) {
  const [place, setPlace] = useState("");
  const q = useQuery(reportQuery(org, place, team));
  const r = q.data;
  const c = r?.currency ?? ov.settings.currency;
  const places = [...ov.places, ...ov.equipment].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <section className="grid gap-3 rounded-2xl border bg-card p-4 shadow-xs">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex-1 text-sm font-semibold">{t("inventory.report.title")}</h3>
        <select className={`${input} h-9 w-auto max-w-xs`} aria-label={t("inventory.report.place")} value={place} onChange={(e) => setPlace(e.target.value)}>
          <option value="">{t("inventory.report.allPlaces")}</option>
          {places.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <a className="inline-flex h-9 items-center gap-1 rounded-lg border px-3 text-sm hover:bg-muted" href={withTeam(reportCsvUrl(org, place), team)}>
          <Download className="size-4" /> CSV
        </a>
      </div>
      <p className="text-xs text-muted-foreground">{t("inventory.report.help")}</p>
      {r && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Tile label={t("inventory.report.itemsValue")} value={fmtMoney(r.totals.itemsValue, c)} sub={t("inventory.report.itemsN", { n: fmtNumber(r.totals.items), unpriced: fmtNumber(r.totals.unpriced) })} />
            <Tile label={t("inventory.report.installValue")} value={fmtMoney(r.totals.installValue, c)} sub={t("inventory.report.linesN", { n: fmtNumber(r.installationCosts.length) })} />
            <Tile label={t("inventory.report.total")} value={fmtMoney(r.totals.total, c)} />
            <Tile label={t("inventory.report.places")} value={fmtNumber(r.byPlace.length)} />
          </div>
          {!place && (
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 font-medium">{t("inventory.report.place")}</th>
                  <th className="py-1 text-right font-medium">{t("inventory.report.itemsCol")}</th>
                  <th className="py-1 text-right font-medium">{t("inventory.report.itemsValue")}</th>
                  <th className="py-1 text-right font-medium">{t("inventory.report.installValue")}</th>
                  <th className="py-1 text-right font-medium">{t("inventory.report.total")}</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {r.byPlace.map((p) => (
                  <tr key={p.assetId ?? p.place} className="cursor-pointer border-t hover:bg-muted/40" onClick={() => p.assetId && setPlace(p.assetId)}>
                    <td className="py-1.5">{p.place}</td>
                    <td className="py-1.5 text-right">
                      {fmtNumber(p.items)}
                      {p.unpriced > 0 && <span className="ml-1 text-xs text-amber-700 dark:text-amber-300">({t("inventory.report.unpricedN", { n: p.unpriced })})</span>}
                    </td>
                    <td className="py-1.5 text-right">{fmtMoney(p.itemsValue, c)}</td>
                    <td className="py-1.5 text-right">{fmtMoney(p.installValue, c)}</td>
                    <td className="py-1.5 text-right font-medium">{fmtMoney(p.itemsValue + p.installValue, c)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {place && (
            <div className="grid gap-3 overflow-x-auto">
              <table className="w-full min-w-[40rem] text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="py-1 font-medium">{t("inventory.f.name")}</th>
                    <th className="py-1 text-right font-medium">{t("inventory.cost.total")}</th>
                    <th className="py-1 text-right font-medium">{t("inventory.cost.rateShort")}</th>
                    <th className="py-1 text-right font-medium">{t("inventory.cost.landed", { base: c })}</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {r.items.map((it) => (
                    <tr key={it.id} className="cursor-pointer border-t hover:bg-muted/40" onClick={() => onOpenItem(it.id)}>
                      <td className="py-1.5">
                        {it.code && <span className="mr-1 font-mono text-xs text-muted-foreground">{it.code}</span>}
                        {it.name}
                        <span className="block text-xs text-muted-foreground">{it.place}</span>
                      </td>
                      <td className="py-1.5 text-right">{it.currency && it.unitPrice !== null ? fmtMoney(it.unitPrice + (it.shipping ?? 0) + (it.taxes ?? 0), it.currency) : "—"}</td>
                      <td className="py-1.5 text-right text-xs text-muted-foreground">{it.currency && it.currency !== c && it.fxRate ? fmtNumber(it.fxRate, { maximumFractionDigits: 6 }) : ""}</td>
                      <td className="py-1.5 text-right">{it.value === null ? <span className="text-amber-700 dark:text-amber-300">{t("inventory.report.noCost")}</span> : fmtMoney(it.value, c)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {r.installationCosts.length > 0 && (
                <table className="w-full min-w-[40rem] text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1 font-medium">{t("inventory.install.title")}</th>
                      <th className="py-1 text-right font-medium">{t("inventory.install.amount")}</th>
                      <th className="py-1 text-right font-medium">{t("inventory.cost.rateShort")}</th>
                      <th className="py-1 text-right font-medium">{t("inventory.cost.landed", { base: c })}</th>
                    </tr>
                  </thead>
                  <tbody className="tabular-nums">
                    {r.installationCosts.map((ic) => (
                      <tr key={ic.id} className="border-t">
                        <td className="py-1.5">
                          <span className="mr-1 rounded bg-muted px-1.5 text-xs">{t(`inventory.install.cat.${ic.category}`)}</span>
                          {ic.description || ic.item?.name || "—"}
                          <span className="block text-xs text-muted-foreground">{[fmtDate(`${ic.incurredOn}T12:00:00`), ic.assetName].filter(Boolean).join(" · ")}</span>
                        </td>
                        <td className="py-1.5 text-right">{fmtMoney(ic.amount, ic.currency)}</td>
                        <td className="py-1.5 text-right text-xs text-muted-foreground">{ic.currency !== c ? fmtNumber(Number(ic.fxRate), { maximumFractionDigits: 6 }) : ""}</td>
                        <td className="py-1.5 text-right">{fmtMoney(ic.value, c)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function CostsTab({ org, ov, team, onOpenItem }: { org: string; ov: Overview; team?: string; onOpenItem: (id: string) => void }) {
  const q = useQuery(costsQuery(org, team));
  if (q.isError) return <p className="text-sm text-destructive">{(q.error as Error).message}</p>;
  if (!q.data) return <p className="text-sm text-muted-foreground">{t("inventory.loading")}</p>;
  const k = q.data;
  const c = k.currency;
  const pct = k.totals.items ? Math.round((k.totals.priced / k.totals.items) * 100) : 0;
  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">{t("inventory.costs.lead")}</p>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <Tile label={t("inventory.costs.total")} value={fmtMoney(k.totals.cost, c, { maximumFractionDigits: 0 })} />
        <Tile label={t("inventory.costs.coverage")} value={`${pct}%`} sub={t("inventory.costs.coverageOf", { priced: fmtNumber(k.totals.priced), n: fmtNumber(k.totals.items) })} tone={pct < 100 ? "warn" : undefined} />
        <Tile label={t("inventory.costs.inService")} value={fmtMoney(k.inService, c, { maximumFractionDigits: 0 })} />
        <Tile label={t("inventory.costs.writtenOff")} value={fmtMoney(k.writtenOff, c, { maximumFractionDigits: 0 })} />
        <Tile label={t("inventory.costs.average")} value={fmtMoney(k.totals.average, c)} />
        <Tile
          label={t("inventory.costs.noInvoice")}
          value={fmtMoney(k.documents.pricedWithoutInvoice.cost, c, { maximumFractionDigits: 0 })}
          sub={`${t("inventory.costs.noInvoiceSub", { n: fmtNumber(k.documents.pricedWithoutInvoice.n) })} · ${t("inventory.costs.invoiced")}: ${fmtMoney(k.documents.invoiced, c, { maximumFractionDigits: 0 })}`}
          tone={k.documents.pricedWithoutInvoice.n > 0 ? "warn" : undefined}
        />
      </div>
      {/* what the landed cost is made of, what was paid in each currency, what installing cost */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label={t("inventory.costs.partPrice")} value={fmtMoney(k.parts.price, c, { maximumFractionDigits: 0 })} />
        <Tile label={t("inventory.costs.partShipping")} value={fmtMoney(k.parts.shipping, c, { maximumFractionDigits: 0 })} />
        <Tile label={t("inventory.costs.partTaxes")} value={fmtMoney(k.parts.taxes, c, { maximumFractionDigits: 0 })} />
        <Tile label={t("inventory.costs.installation")} value={fmtMoney(k.installation.total, c, { maximumFractionDigits: 0 })} sub={k.installation.byCategory.filter((x) => x.n > 0).map((x) => `${t(`inventory.install.cat.${x.category}`)} ${fmtMoney(x.value, c, { maximumFractionDigits: 0 })}`).join(" · ") || undefined} />
      </div>
      {k.byCurrency.length > 0 && (
        <section className="rounded-2xl border bg-card p-4 shadow-xs">
          <h3 className="mb-2 text-sm font-semibold">{t("inventory.costs.byCurrency")}</h3>
          <table className="w-full text-sm tabular-nums">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1 font-medium">{t("inventory.cost.currency")}</th>
                <th className="py-1 text-right font-medium">{t("inventory.report.itemsCol")}</th>
                <th className="py-1 text-right font-medium">{t("inventory.costs.paid")}</th>
                <th className="py-1 text-right font-medium">{t("inventory.cost.landed", { base: c })}</th>
              </tr>
            </thead>
            <tbody>
              {k.byCurrency.map((r) => (
                <tr key={r.currency} className="border-t">
                  <td className="py-1.5">{t(`inventory.cost.cur.${r.currency}`)}</td>
                  <td className="py-1.5 text-right">{fmtNumber(r.n)}</td>
                  <td className="py-1.5 text-right">{fmtMoney(r.paid, r.currency)}</td>
                  <td className="py-1.5 text-right">{fmtMoney(r.cost, c)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <InstallationReport org={org} ov={ov} team={team} onOpenItem={onOpenItem} />
      <Unpriced k={k} onOpenItem={onOpenItem} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Bars title={t("inventory.costs.byStatus")} currency={c} rows={k.byStatus.filter((r) => r.n > 0).map((r) => ({ key: r.status, label: t(`inventory.status.${r.status}`), cost: r.cost, n: r.n, priced: r.priced }))} />
        <Bars title={t("inventory.costs.byKind")} currency={c} rows={k.byKind.filter((r) => r.n > 0).map((r) => ({ key: r.kind, label: t(`inventory.costs.kind.${r.kind}`), cost: r.cost, n: r.n, priced: r.priced }))} />
        <Bars title={t("inventory.costs.byCategory")} currency={c} rows={k.byCategory.map((r) => ({ key: r.category ?? "-", label: r.category ?? t("inventory.costs.uncategorized"), cost: r.cost, n: r.n, priced: r.priced }))} />
        {ov.teams.length > 0 && <Bars title={t("inventory.costs.byTeam")} currency={c} rows={k.byTeam.map((r) => ({ key: r.teamId ?? "org", label: r.name ?? t("inventory.costs.orgStock"), cost: r.cost, n: r.n, priced: r.priced }))} />}
        <Bars title={t("inventory.costs.byPlace")} currency={c} rows={k.byPlace.map((r) => ({ key: r.assetId, label: r.name, cost: r.cost, n: r.n }))} />
        <Months rows={k.byMonth} currency={c} />
      </div>
    </div>
  );
}
