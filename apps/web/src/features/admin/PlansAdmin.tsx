import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { APP_SLUGS } from "@zc8/types";
import { Button } from "@/components/ui/button";
import { adminCall, platformOrgsQuery } from "@/lib/admin-api";
import { appLabel } from "@/lib/apps";
import { t } from "@/i18n";

// D124: the plan editor (platform admins) -- every limit (-1 = no limit), the apps each plan includes, its monthly price
// and whether it is sold by card. Changing the apps reinstalls them on every org of that plan.
export type PlanEdit = {
  code: string;
  name: string;
  priceMonthlyCents: number | null;
  selfService: boolean;
  stripePriceId: string | null;
  includedApps: string[] | null;
} & Record<(typeof LIMITS)[number], number>;

const LIMITS = ["maxTeams", "maxMembers", "maxDevices", "maxDeviceGroups", "maxPlaces", "maxItems", "maxDashboards", "maxAlertRules", "maxPlayers", "maxStreams", "maxDomains", "maxCustomers", "maxPerOwner"] as const;
const input = "w-full rounded border bg-background px-2 py-1 text-sm";

export function PlansAdmin({ plans }: { plans: PlanEdit[] }) {
  return (
    <div className="space-y-4">
      <p className="max-w-3xl text-sm text-muted-foreground">{t("planEditor.help")}</p>
      {plans.map((p) => (
        <PlanForm key={p.code} plan={p} />
      ))}
    </div>
  );
}

function PlanForm({ plan }: { plan: PlanEdit }) {
  const qc = useQueryClient();
  const [limits, setLimits] = useState(() => Object.fromEntries(LIMITS.map((k) => [k, String(plan[k] ?? -1)])) as Record<(typeof LIMITS)[number], string>);
  const [allApps, setAllApps] = useState(plan.includedApps === null);
  const [apps, setApps] = useState<Set<string>>(new Set(plan.includedApps ?? APP_SLUGS));
  const [price, setPrice] = useState(plan.priceMonthlyCents != null ? String(plan.priceMonthlyCents / 100) : "");
  const [selfService, setSelfService] = useState(plan.selfService);
  const [stripePriceId, setStripePriceId] = useState(plan.stripePriceId ?? "");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const n = (v: string) => (v.trim() === "" ? -1 : Math.trunc(Number(v)));
      await adminCall("PATCH", `/api/platform/plans/${plan.code}`, {
        limits: Object.fromEntries(LIMITS.map((k) => [k, n(limits[k])])),
        includedApps: allApps ? null : [...apps],
        priceMonthlyCents: price.trim() === "" ? null : Math.round(Number(price.replace(",", ".")) * 100),
        selfService,
        stripePriceId: stripePriceId || null,
      });
      setMsg(t("orgKeys.saved"));
      void qc.invalidateQueries({ queryKey: platformOrgsQuery.queryKey });
    } catch (err) {
      setMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} className="space-y-3 rounded-xl border bg-card p-4 shadow-xs">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">
          {plan.name} <span className="text-xs font-normal text-muted-foreground">({plan.code})</span>
        </h3>
        <span className="text-xs text-muted-foreground">{t("planEditor.unlimitedHint")}</span>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        {LIMITS.map((k) => (
          <label key={k} className="flex flex-col gap-1 text-xs text-muted-foreground">
            {t(`planEditor.limit.${k}`)}
            <input type="number" min={-1} step={1} value={limits[k]} onChange={(e) => setLimits({ ...limits, [k]: e.target.value })} className={input} />
          </label>
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          {t("planEditor.price")}
          <input inputMode="decimal" placeholder={t("planEditor.noPrice")} value={price} onChange={(e) => setPrice(e.target.value)} className={input} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          {t("planEditor.stripePrice")}
          <input value={stripePriceId} onChange={(e) => setStripePriceId(e.target.value)} placeholder="price_…" className={input} />
        </label>
        <label className="flex items-center gap-2 self-end pb-1 text-sm">
          <input type="checkbox" checked={selfService} onChange={(e) => setSelfService(e.target.checked)} /> {t("planEditor.selfService")}
        </label>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t("planEditor.apps")}</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={allApps} onChange={(e) => setAllApps(e.target.checked)} /> {t("planEditor.allApps")}
        </label>
        {!allApps && (
          <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-5">
            {APP_SLUGS.map((a) => (
              <label key={a} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={apps.has(a)}
                  onChange={(e) => {
                    const next = new Set(apps);
                    if (e.target.checked) next.add(a);
                    else next.delete(a);
                    setApps(next);
                  }}
                />
                {appLabel(a)} <span className="text-xs text-muted-foreground">{a}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <div className="flex items-center gap-3">
        <Button size="sm" type="submit" disabled={busy}>
          {t("common.save")}
        </Button>
        {msg && <span className="text-sm text-muted-foreground">{msg}</span>}
      </div>
    </form>
  );
}
