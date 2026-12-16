import { PlanUsageAdmin } from "./UsagePanel";
import { orgKindOf } from "@zc8/types";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { adminCall, platformOrgsQuery } from "@/lib/admin-api";
import { TvAgentsTab } from "./TvAgentsAdmin";
import { InfluxInstancesTab } from "./InfluxAdmin";
import { SitesTab } from "./SitesAdmin";
import { PlatformHealth } from "./PlatformHealth";
import { CatalogAdmin } from "./CatalogAdmin";
import { OrgRequestsAdmin } from "./OrgRequestsAdmin";
import { PlatformSettings } from "./PlatformSettings";
import { EnterpriseAdmin } from "./EnterpriseAdmin";
import { PlatformAdmins } from "./PlatformAdmins";
import { PlansAdmin, type PlanEdit } from "./PlansAdmin";
import { t } from "@/i18n";

// Platform operators (user.role "admin"): organization requests, every tenant (create + invite its
// owner, change plan), and the device model catalog. apps/api/src/routes/platform.ts.
//
// Only platform-wide things live here. The catalog is the list of *supported hardware* (vendors,
// models = decoder routing keys) shared by every org; an org's own devices are managed in that
// org's Devices app (/{org}/devices), never from this console.
const TABS = { requests: t("platform.requests"), orgs: t("platform.orgs"), enterprise: t("enterprise.title"), admins: t("platformAdmins.title"), plans: t("planEditor.title"), catalog: t("catalog.title"), video: t("admin.tabs.video"), influx: t("influx.title"), sites: t("admin.tabs.sites"), health: t("health.title"), usage: t("usage.platformTitle"), settings: t("platform.settings") } as const;
type Tab = keyof typeof TABS;
export function PlatformAdmin({ initialTab }: { initialTab?: string } = {}) {
  const { data } = useSuspenseQuery(platformOrgsQuery);
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", slug: "", ownerEmail: "", plan: "free" });
  const [tab, setTab] = useState<Tab>(initialTab && initialTab in TABS ? (initialTab as Tab) : "requests");

  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => setError(null),
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: platformOrgsQuery.queryKey }),
  });
  const input = "rounded border bg-background px-2 py-1.5 text-sm";

  return (
    <main className="mx-auto max-w-5xl p-6 md:p-8">
      <h1 className="text-xl font-bold">{t("platform.title")}</h1>
      <p className="mb-5 text-sm text-muted-foreground">{t("platform.orgCount", { n: data.orgs.length })}</p>

      <div className="mb-6 flex flex-wrap gap-1 border-b" role="tablist">
        {(Object.keys(TABS) as Tab[]).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            role="tab"
            aria-selected={tab === k}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
              tab === k ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {TABS[k]}
          </button>
        ))}
      </div>
      {error && <div className="mb-4 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</div>}

      {tab === "requests" && <OrgRequestsAdmin plans={data.plans} />}
      {tab === "settings" && <PlatformSettings />}
      {tab === "enterprise" && <EnterpriseAdmin />}
      {tab === "admins" && <PlatformAdmins />}
      {tab === "plans" && <PlansAdmin plans={data.plans as unknown as PlanEdit[]} />}
      {tab === "usage" && <PlanUsageAdmin plans={data.plans as unknown as Parameters<typeof PlanUsageAdmin>[0]["plans"]} />}

      {tab === "orgs" && (
      <>
      <section className="mb-6 rounded-xl border bg-card p-4 shadow-xs">
        <h2 className="mb-3 font-semibold">{t("platform.newOrg")}</h2>
        <form
          className="grid gap-2 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            const body = { name: form.name, plan: form.plan, ...(form.slug ? { slug: form.slug } : {}), ...(form.ownerEmail ? { ownerEmail: form.ownerEmail } : {}) };
            run.mutate(() => adminCall("POST", "/api/platform/orgs", body), {
              onSuccess: () => setForm({ name: "", slug: "", ownerEmail: "", plan: "free" }),
            });
          }}
        >
          <input required placeholder={t("platform.orgNamePlaceholder")} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={input} />
          <input placeholder={t("platform.slugPlaceholder")} value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} className={input} />
          <input type="email" placeholder={t("platform.ownerEmail")} value={form.ownerEmail} onChange={(e) => setForm({ ...form, ownerEmail: e.target.value })} className={input} />
          <div className="flex gap-2">
            <select value={form.plan} onChange={(e) => setForm({ ...form, plan: e.target.value })} className={`${input} flex-1`} aria-label={t("admin.plan")}>
              {data.plans.map((p) => (
                <option key={p.code} value={p.code}>{p.name}</option>
              ))}
            </select>
            <Button type="submit" size="sm" disabled={run.isPending}>{t("common.create")}</Button>
          </div>
        </form>
      </section>

      <section className="rounded-xl border bg-card p-4 shadow-xs">
        <h2 className="mb-3 font-semibold">{t("platform.orgs")}</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="py-1 font-normal">{t("platform.org")}</th>
                <th className="py-1 font-normal">{t("admin.tabs.members")}</th>
                <th className="py-1 font-normal">{t("admin.tabs.teams")}</th>
                <th className="py-1 font-normal" title={t("platform.devicesColHelp")}>{t("devices.tabs.devices")}</th>
                <th className="py-1 font-normal">{t("admin.plan")}</th>
                <th className="py-1" />
              </tr>
            </thead>
            <tbody>
              {data.orgs.map((o) => (
                <tr key={o.id} className="border-t">
                  <td className="py-2">
                    <Link to="/$org/admin" params={{ org: o.slug }} className="font-medium hover:underline">{o.name}</Link>{" "}
                    <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{t(`signupPlan.kind.${orgKindOf(o.plan)}`)}</span>
                    <div className="text-xs text-muted-foreground">
                      /{o.slug} ·{" "}
                      <Link to="/$org/admin" params={{ org: o.slug }} search={{ tab: "site" }} className="hover:text-foreground hover:underline">
                        {t("site.brandingLink")}
                      </Link>
                    </div>
                    <OrgDomains orgId={o.id} domains={o.emailDomains ?? []} busy={run.isPending} run={(fn) => run.mutate(fn)} />
                  </td>
                  <td className="py-2 tabular-nums">{o.members}</td>
                  <td className="py-2 tabular-nums">{o.teams}</td>
                  <td className="py-2 tabular-nums">{o.devices}</td>
                  <td className="py-2">
                    <select
                      value={o.plan ?? ""}
                      disabled={run.isPending}
                      aria-label={t("platform.planOf", { name: o.name })}
                      onChange={(e) => run.mutate(() => adminCall("PUT", `/api/platform/orgs/${o.id}/plan`, { plan: e.target.value }))}
                      className={input}
                    >
                      {!o.plan && <option value="">—</option>}
                      {data.plans.map((p) => (
                        <option key={p.code} value={p.code}>{p.name}</option>
                      ))}
                    </select>
                  </td>
                  <td className="py-2 text-right">
                    <OwnerButton orgId={o.id} noMembers={o.members === 0} busy={run.isPending} run={(fn, done) => run.mutate(fn, { onSuccess: done })} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      </>
      )}

      {tab === "catalog" && <CatalogAdmin />}
      {tab === "video" && <TvAgentsTab base="/api/platform/tv/agents" platform />}
      {tab === "influx" && <InfluxInstancesTab base="/api/platform/influx/instances" platform />}
      {tab === "sites" && <SitesTab base="/api/platform/sites" platform />}
      {tab === "health" && <PlatformHealth />}
    </main>
  );
}

// D122: an owner for an org -- one with none (all its accounts gone), or one more. An existing confirmed account becomes
// owner now; any other address gets an owner invitation (the console's own invite needs a member to send it).
function OwnerButton({ orgId, noMembers, busy, run }: { orgId: string; noMembers: boolean; busy: boolean; run: (fn: () => Promise<unknown>, done: (r: unknown) => void) => void }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [note, setNote] = useState<string | null>(null);
  if (!open)
    return (
      <span className="inline-flex flex-col items-end gap-1">
        <Button size="sm" variant={noMembers ? "default" : "outline"} onClick={() => setOpen(true)}>
          {t("platform.setOwner")}
        </Button>
        {noMembers && <span className="text-xs text-amber-700 dark:text-amber-400">{t("platform.noOwner")}</span>}
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
      </span>
    );
  return (
    <form
      className="inline-flex items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => adminCall("POST", `/api/platform/orgs/${orgId}/owner`, { email }),
          (r) => {
            setNote((r as { invited?: boolean })?.invited ? t("platform.ownerInvited") : t("platform.ownerAdded"));
            setOpen(false);
            setEmail("");
          },
        );
      }}
    >
      <input autoFocus required type="email" placeholder={t("auth.email")} value={email} onChange={(e) => setEmail(e.target.value)} className="w-56 rounded border bg-background px-2 py-1 text-sm" />
      <Button size="sm" type="submit" disabled={busy}>
        {t("common.save")}
      </Button>
      <Button size="sm" type="button" variant="ghost" onClick={() => setOpen(false)}>
        ×
      </Button>
    </form>
  );
}

// D124: an organization's email domains (Education / Enterprise always have one): add one, mark one verified, remove one.
function OrgDomains({ orgId, domains, busy, run }: { orgId: string; domains: { id: string; domain: string; verified: boolean }[]; busy: boolean; run: (fn: () => Promise<unknown>) => void }) {
  const [open, setOpen] = useState(false);
  const [domain, setDomain] = useState("");
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1 text-xs">
      {domains.map((d) => (
        <span key={d.id} className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${d.verified ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/15 text-amber-700 dark:text-amber-300"}`}>
          @{d.domain}
          {!d.verified && (
            <button type="button" className="underline" disabled={busy} title={t("emailDomains.markVerifiedHelp")} onClick={() => run(() => adminCall("POST", `/api/platform/orgs/${orgId}/email-domains/${d.id}/verify`, { force: true }))}>
              {t("emailDomains.markVerified")}
            </button>
          )}
          <button
            type="button"
            aria-label={t("common.remove")}
            disabled={busy}
            onClick={() => window.confirm(t("emailDomains.removeConfirm", { domain: d.domain })) && run(() => adminCall("DELETE", `/api/platform/orgs/${orgId}/email-domains/${d.id}`))}
          >
            ×
          </button>
        </span>
      ))}
      {open ? (
        <form
          className="inline-flex items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => adminCall("POST", `/api/platform/orgs/${orgId}/email-domains`, { domain }).then(() => (setDomain(""), setOpen(false))));
          }}
        >
          <input autoFocus required placeholder="example.edu" value={domain} onChange={(e) => setDomain(e.target.value)} className="w-40 rounded border bg-background px-1.5 py-0.5" />
          <Button size="xs" type="submit" disabled={busy}>
            {t("common.add")}
          </Button>
        </form>
      ) : (
        <button type="button" className="text-muted-foreground underline" onClick={() => setOpen(true)}>
          {t("emailDomains.add")}
        </button>
      )}
    </div>
  );
}
