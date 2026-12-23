import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Building2, Crown, Home } from "lucide-react";
import { Button } from "@/components/ui/button";
import { adminCall } from "@/lib/admin-api";
import { meContextQuery } from "@/lib/me-context";
import { t } from "@/i18n";

// Administration › Organizations (DECISIONS.md D149; Enterprise plan): the enterprise account this org belongs to
// (D118) -- its organizations and its admins, who are admins of every one of them. An owner of an Enterprise org starts
// the account (this org is then its home); the account's admins create organizations in it, rename them and manage
// the admins; its owners also name owners and take an organization out of the account (the org stays).

type Org = { id: string; slug: string; name: string; home: boolean; current: boolean; member: boolean; members: number; teams: number };
type View = {
  plan: string;
  canStart: boolean;
  canManage: boolean;
  canNameOwners: boolean;
  account: { id: string; name: string; homeOrgId: string | null; orgs: Org[]; admins: { userId: string; email: string; name: string; role: string }[] } | null;
};

const input = "rounded border bg-background px-2 py-1.5 text-sm";

export function EnterpriseOrgsTab({ org }: { org: string }) {
  const qc = useQueryClient();
  const base = `/api/orgs/${org}/admin/enterprise`;
  const q = useQuery({ queryKey: ["org-admin", org, "enterprise"], queryFn: () => adminCall("GET", base) as Promise<View> });
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => setError(null),
    onError: (e) => setError((e as Error).message),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["org-admin", org, "enterprise"] });
      void qc.invalidateQueries({ queryKey: meContextQuery.queryKey });
    },
  });
  const [accountName, setAccountName] = useState("");
  const [newOrg, setNewOrg] = useState({ name: "", slug: "" });
  const [admin, setAdmin] = useState({ email: "", role: "admin" });

  if (q.isPending) return <p className="text-sm text-muted-foreground">{t("common.loading")}</p>;
  if (q.isError) return <p className="text-sm text-destructive">{q.error.message}</p>;
  const v = q.data;
  const busy = run.isPending;
  const a = v.account;

  return (
    <div className="space-y-6">
      {error && (
        <p role="alert" className="rounded bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {!a && (
        <section className="rounded-xl border bg-card p-4 shadow-xs">
          <h2 className="mb-1 font-semibold">{t("enterpriseOrgs.noAccount")}</h2>
          <p className="mb-3 text-sm text-muted-foreground">{v.plan === "enterprise" ? t("enterpriseOrgs.startHelp") : t("enterpriseOrgs.planOnly")}</p>
          {v.canStart && (
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                run.mutate(() => adminCall("POST", base, { name: accountName.trim() }));
              }}
            >
              <input required minLength={2} maxLength={120} placeholder={t("enterpriseOrgs.accountName")} value={accountName} onChange={(e) => setAccountName(e.target.value)} className={`${input} min-w-64 flex-1`} />
              <Button type="submit" size="sm" disabled={busy}>
                {t("enterpriseOrgs.start")}
              </Button>
            </form>
          )}
        </section>
      )}

      {a && (
        <>
          <section className="rounded-xl border bg-card p-4 shadow-xs">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Building2 className="size-5 text-muted-foreground" aria-hidden />
              <h2 className="font-semibold">{a.name}</h2>
              <span className="text-xs text-muted-foreground">{t("enterpriseOrgs.count", { n: a.orgs.length })}</span>
              {v.canManage && (
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  disabled={busy}
                  onClick={() => {
                    const name = prompt(t("enterpriseOrgs.accountName"), a.name);
                    if (name?.trim() && name.trim() !== a.name) run.mutate(() => adminCall("PATCH", base, { name: name.trim() }));
                  }}
                >
                  {t("common.rename")}
                </Button>
              )}
            </div>
            <p className="mb-3 text-sm text-muted-foreground">{t("enterpriseOrgs.help")}</p>
            <ul className="divide-y text-sm">
              {a.orgs.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{o.name}</span> <span className="text-xs text-muted-foreground">/{o.slug}</span>
                    {o.home && (
                      <span className="ml-2 inline-flex items-center gap-1 rounded-full border px-2 py-px text-[11px] text-muted-foreground" title={t("enterpriseOrgs.homeHelp")}>
                        <Home className="size-3" aria-hidden /> {t("enterpriseOrgs.home")}
                      </span>
                    )}
                    {o.current && <span className="ml-2 rounded-full bg-primary/10 px-2 py-px text-[11px] text-primary">{t("enterpriseOrgs.thisOne")}</span>}
                    <span className="block text-xs text-muted-foreground">{t("enterpriseOrgs.stats", { members: o.members, teams: o.teams })}</span>
                  </span>
                  <span className="flex gap-1">
                    {o.member && !o.current && (
                      <Link to="/$org/admin" params={{ org: o.slug }} className="inline-flex h-8 items-center rounded-md border px-3 text-sm hover:bg-muted">
                        {t("enterpriseOrgs.open")}
                      </Link>
                    )}
                    {v.canManage && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          const name = prompt(t("enterpriseOrgs.orgName"), o.name);
                          if (name?.trim() && name.trim() !== o.name) run.mutate(() => adminCall("PATCH", `${base}/orgs/${o.id}`, { name: name.trim() }));
                        }}
                      >
                        {t("common.rename")}
                      </Button>
                    )}
                    {v.canNameOwners && !o.home && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        disabled={busy}
                        onClick={() => confirm(t("enterpriseOrgs.detachConfirm", { name: o.name })) && run.mutate(() => adminCall("DELETE", `${base}/orgs/${o.id}`))}
                      >
                        {t("enterpriseOrgs.detach")}
                      </Button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {v.canManage && (
              <form
                className="mt-3 flex flex-wrap items-end gap-2 rounded bg-muted/40 p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  run.mutate(async () => {
                    await adminCall("POST", `${base}/orgs`, { name: newOrg.name.trim(), ...(newOrg.slug.trim() ? { slug: newOrg.slug.trim() } : {}) });
                    setNewOrg({ name: "", slug: "" });
                  });
                }}
              >
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  {t("enterpriseOrgs.orgName")}
                  <input required minLength={2} maxLength={120} value={newOrg.name} onChange={(e) => setNewOrg({ ...newOrg, name: e.target.value })} className={`${input} w-64`} />
                </label>
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  {t("enterpriseOrgs.slug")}
                  <input maxLength={60} placeholder={t("enterpriseOrgs.slugPlaceholder")} value={newOrg.slug} onChange={(e) => setNewOrg({ ...newOrg, slug: e.target.value })} className={`${input} w-44`} />
                </label>
                <Button type="submit" size="sm" disabled={busy}>
                  {t("enterpriseOrgs.create")}
                </Button>
                <p className="w-full text-xs text-muted-foreground">{t("enterpriseOrgs.createHelp")}</p>
              </form>
            )}
          </section>

          <section className="rounded-xl border bg-card p-4 shadow-xs">
            <h2 className="mb-1 font-semibold">{t("enterpriseOrgs.admins")}</h2>
            <p className="mb-3 text-sm text-muted-foreground">{t("enterpriseOrgs.adminsHelp")}</p>
            <ul className="divide-y text-sm">
              {a.admins.map((ad) => (
                <li key={ad.userId} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <span>
                    {ad.name} <span className="text-muted-foreground">{ad.email}</span>
                    {ad.role === "owner" && (
                      <span className="ml-2 inline-flex items-center gap-1 text-xs text-amber-600">
                        <Crown className="size-3" aria-hidden /> {t("roles.owner")}
                      </span>
                    )}
                  </span>
                  {v.canManage && (ad.role !== "owner" || v.canNameOwners) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => confirm(t("enterpriseOrgs.removeAdminConfirm", { name: ad.name })) && run.mutate(() => adminCall("DELETE", `${base}/admins/${ad.userId}`))}
                    >
                      {t("enterpriseOrgs.removeAdmin")}
                    </Button>
                  )}
                </li>
              ))}
              {a.admins.length === 0 && <li className="py-1.5 text-muted-foreground">{t("enterpriseOrgs.noAdmins")}</li>}
            </ul>
            {v.canManage && (
              <form
                className="mt-3 flex flex-wrap gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  run.mutate(async () => {
                    await adminCall("POST", `${base}/admins`, { email: admin.email.trim(), role: admin.role });
                    setAdmin({ email: "", role: "admin" });
                  });
                }}
              >
                <input required type="email" placeholder={t("enterpriseOrgs.adminEmail")} value={admin.email} onChange={(e) => setAdmin({ ...admin, email: e.target.value })} className={`${input} min-w-64 flex-1`} />
                <select value={admin.role} onChange={(e) => setAdmin({ ...admin, role: e.target.value })} className={input} aria-label={t("enterpriseOrgs.adminRole")}>
                  <option value="admin">{t("roles.admin")}</option>
                  {v.canNameOwners && <option value="owner">{t("roles.owner")}</option>}
                </select>
                <Button type="submit" size="sm" disabled={busy}>
                  {t("enterpriseOrgs.addAdmin")}
                </Button>
              </form>
            )}
          </section>
        </>
      )}
    </div>
  );
}
