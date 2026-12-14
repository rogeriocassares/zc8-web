import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2, X } from "lucide-react";
import { COST_CURRENCIES, INSTALL_COST_CATEGORIES, landedCost, type CostCurrency, type InstallCostCategory, type TaxLine } from "@zc8/types";
import { Button } from "@/components/ui/button";
import { fxRate, installCostsQuery, whCall, type Item } from "@/lib/inventory";
import { fmtDate, fmtMoney, fmtNumber, t } from "@/i18n";
import { field, input, label } from "./ItemForm";

// D98: one item's cost as it was bought -- currency, unit price, shipping, tax lines and the exchange rate of the
// acquisition date (PTAX suggested, editable) -- and what installing it cost. The API computes the landed cost with the
// same function this previews (@zc8/types landedCost).

const today = () => new Date().toISOString().slice(0, 10);
const day = (d: string | null) => (d ? fmtDate(`${d}T12:00:00`) : "");
const rateText = (r: number | string) => fmtNumber(Number(r), { maximumFractionDigits: 6 });

// The rate field: PTAX of the currency and date as a suggestion (a cached query) until the user types one; "typed" decides
// whether the API records the rate as manual or fetches PTAX itself.
function useRate(org: string, currency: CostCurrency, base: CostCurrency, date: string, initial: { rate: string; typed: boolean }) {
  const [typedRate, setTypedRate] = useState(initial.typed ? initial.rate : "");
  const [typed, setTyped] = useState(initial.typed);
  const same = currency === base;
  const ptax = useQuery({ queryKey: ["inventory", org, "fx", currency, date], queryFn: () => fxRate(org, currency, date), enabled: !same && !typed && !!date, staleTime: Infinity, retry: false });
  const rate = same ? "1" : typed ? typedRate : ptax.data ? String(ptax.data.rate) : initial.rate;
  const info = same || typed ? null : !date ? null : ptax.isFetching ? t("inventory.cost.fetching") : ptax.data ? t("inventory.cost.ptaxOf", { date: day(ptax.data.date) }) : ptax.error ? (ptax.error as Error).message : null;
  return { rate, typed, info, set: (v: string) => (setTypedRate(v), setTyped(true)), reset: () => setTyped(false) };
}

function RateField({ r, currency, base }: { r: ReturnType<typeof useRate>; currency: CostCurrency; base: CostCurrency }) {
  if (currency === base) return null;
  return (
    <label className={field}>
      <span className={label}>{t("inventory.cost.rate", { from: currency, to: base })}</span>
      <input type="number" min={0} step="any" inputMode="decimal" className={input} value={r.rate} onChange={(e) => r.set(e.target.value)} />
      <span className="text-xs text-muted-foreground">
        {r.typed ? t("inventory.cost.typed") : r.info}
        {r.typed && (
          <button type="button" className="ml-2 text-primary hover:underline" onClick={r.reset}>
            {t("inventory.cost.usePtax")}
          </button>
        )}
      </span>
    </label>
  );
}

function CostEdit({ org, item, base, onDone }: { org: string; item: Item; base: CostCurrency; onDone: () => void }) {
  const [currency, setCurrency] = useState<CostCurrency>(item.costCurrency ?? base);
  const [unitPrice, setUnitPrice] = useState(item.unitPrice ?? "");
  const [shipping, setShipping] = useState(item.shipping ?? "");
  const [date, setDate] = useState(item.acquiredAt ?? "");
  const [lines, setLines] = useState<TaxLine[]>(item.taxLines ?? []);
  const r = useRate(org, currency, base, date, { rate: item.fxRate ?? "", typed: item.fxSource === "manual" && item.costCurrency !== base });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const preview = unitPrice === "" ? null : landedCost({ unitPrice: Number(unitPrice), shipping: shipping === "" ? 0 : Number(shipping), taxLines: lines, fxRate: currency === base ? 1 : Number(r.rate) || 0 });
  const setLine = (i: number, patch: Partial<TaxLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await whCall(org, "PUT", `/items/${item.id}/cost`, {
        currency,
        unitPrice: Number(unitPrice),
        shipping: shipping === "" ? null : Number(shipping),
        taxLines: lines.filter((l) => l.name.trim()).map((l) => ({ ...l, name: l.name.trim(), value: Number(l.value) || 0 })),
        acquiredAt: date || null,
        fxRate: currency === base ? null : r.typed ? Number(r.rate) : null,
      });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="grid gap-3 rounded-xl border bg-muted/30 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={field}>
          <span className={label}>{t("inventory.cost.currency")}</span>
          <select className={input} value={currency} onChange={(e) => setCurrency(e.target.value as CostCurrency)}>
            {COST_CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {t(`inventory.cost.cur.${c}`)}
              </option>
            ))}
          </select>
        </label>
        <label className={field}>
          <span className={label}>{t("inventory.f.acquired")}</span>
          <input type="date" className={input} max={today()} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className={field}>
          <span className={label}>{t("inventory.cost.unitPrice")}</span>
          <input type="number" required min={0} step="0.01" inputMode="decimal" className={input} value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} />
        </label>
        <label className={field}>
          <span className={label}>{t("inventory.cost.shipping")}</span>
          <input type="number" min={0} step="0.01" inputMode="decimal" className={input} value={shipping} onChange={(e) => setShipping(e.target.value)} />
        </label>
      </div>

      <div className="grid gap-2">
        <span className={label}>{t("inventory.cost.taxes")}</span>
        {lines.map((l, i) => (
          <div key={i} className="flex items-center gap-2">
            <input className={`${input} flex-1`} placeholder={t("inventory.cost.taxName")} aria-label={t("inventory.cost.taxName")} maxLength={60} value={l.name} onChange={(e) => setLine(i, { name: e.target.value })} />
            <select className={`${input} w-24`} aria-label={t("inventory.cost.taxKind")} value={l.kind} onChange={(e) => setLine(i, { kind: e.target.value as TaxLine["kind"] })}>
              <option value="percent">%</option>
              <option value="amount">{currency}</option>
            </select>
            <input type="number" min={0} step="any" inputMode="decimal" className={`${input} w-28`} aria-label={t("inventory.cost.taxValue")} value={Number.isNaN(l.value) ? "" : l.value} onChange={(e) => setLine(i, { value: e.target.value === "" ? Number.NaN : Number(e.target.value) })} />
            <Button type="button" size="icon" variant="ghost" aria-label={t("inventory.cost.removeTax")} onClick={() => setLines(lines.filter((_, j) => j !== i))}>
              <X />
            </Button>
          </div>
        ))}
        <div>
          <Button type="button" size="sm" variant="outline" onClick={() => setLines([...lines, { name: "", kind: "percent", value: 0 }])}>
            <Plus /> {t("inventory.cost.addTax")}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t("inventory.cost.taxHelp")}</p>
      </div>

      <RateField r={r} currency={currency} base={base} />

      {preview && (
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 rounded-lg border bg-card p-2 text-sm tabular-nums">
          <dt className="text-muted-foreground">{t("inventory.cost.subtotal")}</dt>
          <dd className="text-right">{fmtMoney(preview.subtotal, currency)}</dd>
          {preview.lines.map((l, i) => (
            <div key={i} className="contents">
              <dt className="text-muted-foreground">
                {l.name || "—"}
                {l.kind === "percent" ? ` (${fmtNumber(l.value)}%)` : ""}
              </dt>
              <dd className="text-right">{fmtMoney(l.amount, currency)}</dd>
            </div>
          ))}
          <dt className="font-medium">{t("inventory.cost.total")}</dt>
          <dd className="text-right font-medium">{fmtMoney(preview.total, currency)}</dd>
          {currency !== base && (
            <>
              <dt className="font-medium">{t("inventory.cost.landed", { base })}</dt>
              <dd className="text-right font-semibold">{fmtMoney(preview.base, base)}</dd>
            </>
          )}
        </dl>
      )}
      {error && <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          {t("inventory.cancel")}
        </Button>
        <Button type="submit" size="sm" disabled={busy || unitPrice === ""}>
          {t("inventory.save")}
        </Button>
      </div>
    </form>
  );
}

// The item's cost in its sheet: the breakdown as paid, the rate and the landed cost; edit / clear for editors.
export function ItemCost({ org, item, base }: { org: string; item: Item; base: CostCurrency }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const done = () => {
    setEditing(false);
    void qc.invalidateQueries({ queryKey: ["inventory", org] });
  };
  const cur = item.costCurrency;
  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("inventory.cost.title")}</h3>
        {item.canEdit && !editing && (
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            <Pencil /> {item.unitPrice ? t("inventory.cost.edit") : t("inventory.cost.set")}
          </Button>
        )}
      </div>
      {editing ? (
        <CostEdit org={org} item={item} base={base} onDone={done} />
      ) : !cur || item.unitPrice === null ? (
        <p className="text-sm text-muted-foreground">{t("inventory.cost.none")}</p>
      ) : (
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 rounded-xl border bg-card p-3 text-sm tabular-nums">
          <dt className="text-muted-foreground">{t("inventory.cost.unitPrice")}</dt>
          <dd className="text-right">{fmtMoney(item.unitPrice, cur)}</dd>
          {item.shipping !== null && (
            <>
              <dt className="text-muted-foreground">{t("inventory.cost.shipping")}</dt>
              <dd className="text-right">{fmtMoney(item.shipping, cur)}</dd>
            </>
          )}
          {landedCost({ unitPrice: Number(item.unitPrice), shipping: Number(item.shipping ?? 0), taxLines: item.taxLines }).lines.map((l, i) => (
            <div key={i} className="contents">
              <dt className="text-muted-foreground">
                {l.name}
                {l.kind === "percent" ? ` (${fmtNumber(l.value)}%)` : ""}
              </dt>
              <dd className="text-right">{fmtMoney(l.amount, cur)}</dd>
            </div>
          ))}
          <dt className="font-medium">{t("inventory.cost.total")}</dt>
          <dd className="text-right font-medium">{fmtMoney(Number(item.unitPrice) + Number(item.shipping ?? 0) + Number(item.taxes ?? 0), cur)}</dd>
          {cur !== base && (
            <>
              <dt className="text-muted-foreground">{t("inventory.cost.rate", { from: cur, to: base })}</dt>
              <dd className="text-right">
                {rateText(item.fxRate ?? 1)}
                <span className="ml-1 text-xs text-muted-foreground">{item.fxSource === "ptax" ? t("inventory.cost.ptaxOf", { date: day(item.fxDate) }) : t("inventory.cost.typed")}</span>
              </dd>
            </>
          )}
          <dt className="font-semibold">{t("inventory.cost.landed", { base })}</dt>
          <dd className="text-right font-semibold">{fmtMoney(item.value, base)}</dd>
        </dl>
      )}
      {item.canEdit && !editing && item.unitPrice !== null && (
        <button type="button" className="mt-1 text-xs text-muted-foreground hover:text-destructive" onClick={() => void whCall(org, "DELETE", `/items/${item.id}/cost`).then(done)}>
          {t("inventory.cost.clear")}
        </button>
      )}
    </section>
  );
}

// What installing this item cost: labor, materials, travel... each in its own currency with its rate.
export function InstallationCosts({ org, item, base }: { org: string; item: Item; base: CostCurrency }) {
  const qc = useQueryClient();
  const q = useQuery(installCostsQuery(org, item.id));
  const [adding, setAdding] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["inventory", org] });
  const total = (q.data?.costs ?? []).reduce((s, c) => s + Number(c.value), 0);
  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("inventory.install.title")}</h3>
        {item.canEdit && !adding && (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus /> {t("inventory.install.add")}
          </Button>
        )}
      </div>
      {adding && (
        <InstallCostForm
          org={org}
          item={item}
          base={base}
          onDone={() => {
            setAdding(false);
            void refresh();
          }}
        />
      )}
      <ul className="grid gap-1.5">
        {q.data?.costs.map((c) => (
          <li key={c.id} className="flex flex-wrap items-baseline gap-2 rounded-lg border bg-card px-3 py-2 text-sm">
            <span className="rounded bg-muted px-1.5 text-xs">{t(`inventory.install.cat.${c.category}`)}</span>
            <span className="min-w-0 flex-1 truncate">
              {c.description || "—"}
              <span className="block text-xs text-muted-foreground">
                {[day(c.incurredOn), c.assetName, c.currency !== base ? `${fmtMoney(c.amount, c.currency)} × ${rateText(c.fxRate)}` : null].filter(Boolean).join(" · ")}
              </span>
            </span>
            <span className="tabular-nums">{fmtMoney(c.value, base)}</span>
            {c.canEdit && (
              <button type="button" aria-label={t("inventory.install.delete")} className="text-muted-foreground hover:text-destructive" onClick={() => void whCall(org, "DELETE", `/installation-costs/${c.id}`).then(refresh)}>
                <Trash2 className="size-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {q.isSuccess && q.data.costs.length === 0 && !adding && <p className="text-sm text-muted-foreground">{t("inventory.install.none")}</p>}
      {q.isSuccess && q.data.costs.length > 1 && <p className="mt-1 text-right text-sm font-medium tabular-nums">{t("inventory.install.total", { v: fmtMoney(total, base) })}</p>}
    </section>
  );
}

function InstallCostForm({ org, item, base, onDone }: { org: string; item: Item; base: CostCurrency; onDone: () => void }) {
  const [date, setDate] = useState(today());
  const [category, setCategory] = useState<InstallCostCategory>("labor");
  const [description, setDescription] = useState("");
  const [currency, setCurrency] = useState<CostCurrency>(base);
  const [amount, setAmount] = useState("");
  const r = useRate(org, currency, base, date, { rate: "", typed: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="mb-2 grid gap-3 rounded-xl border bg-muted/30 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        whCall(org, "POST", "/installation-costs", {
          itemId: item.id,
          incurredOn: date,
          category,
          description: description || null,
          currency,
          amount: Number(amount),
          fxRate: currency === base ? null : r.typed ? Number(r.rate) : null,
        })
          .then(onDone)
          .catch((err: Error) => setError(err.message))
          .finally(() => setBusy(false));
      }}
    >
      {!item.assetId && <p className="text-xs text-amber-700 dark:text-amber-300">{t("inventory.install.notInstalled")}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={field}>
          <span className={label}>{t("inventory.install.category")}</span>
          <select className={input} value={category} onChange={(e) => setCategory(e.target.value as InstallCostCategory)}>
            {INSTALL_COST_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {t(`inventory.install.cat.${c}`)}
              </option>
            ))}
          </select>
        </label>
        <label className={field}>
          <span className={label}>{t("inventory.install.date")}</span>
          <input type="date" required max={today()} className={input} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className={`${field} sm:col-span-2`}>
          <span className={label}>{t("inventory.install.description")}</span>
          <input className={input} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label className={field}>
          <span className={label}>{t("inventory.cost.currency")}</span>
          <select className={input} value={currency} onChange={(e) => setCurrency(e.target.value as CostCurrency)}>
            {COST_CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {t(`inventory.cost.cur.${c}`)}
              </option>
            ))}
          </select>
        </label>
        <label className={field}>
          <span className={label}>{t("inventory.install.amount")}</span>
          <input type="number" required min={0} step="0.01" inputMode="decimal" className={input} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
      </div>
      <RateField r={r} currency={currency} base={base} />
      {amount !== "" && currency !== base && Number(r.rate) > 0 && <p className="text-sm tabular-nums">{t("inventory.cost.landed", { base })}: {fmtMoney(Math.round(Number(amount) * Number(r.rate) * 100) / 100, base)}</p>}
      {error && <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          {t("inventory.cancel")}
        </Button>
        <Button type="submit" size="sm" disabled={busy || amount === ""}>
          {t("inventory.save")}
        </Button>
      </div>
    </form>
  );
}
