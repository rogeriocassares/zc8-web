import { useState } from "react";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { adminCall, platformOrgsQuery } from "@/lib/admin-api";
import { t } from "@/i18n";

// D118: enterprise accounts (platform operators): a company or institution on an Enterprise contract, above its
// organizations. Its home organization's sign-in provider (and verified domains) signs in the whole account; its admins
// are admins of every organization of it; group mappings (the home org's Sign-in & keys) place people in any of them.
type Account = { id: string; name: string; homeOrgId: string | null; orgs: { id: string; slug: string; name: string }[]; admins: { userId: string; email: string; name: string; role: "owner" | "admin" }[] };
const input = "rounded border bg-background px-2 py-1.5 text-sm";

export function EnterpriseAdmin() {
  const qc = useQueryClient();
  const { data: tenants } = useSuspenseQuery(platformOrgsQuery);
  const q = useQuery({ queryKey: ["platform", "enterprise"], queryFn: () => adminCall("GET", "/api/platform/enterprise-accounts") as Promise<{ accounts: Account[] }> });
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => setError(null),
    onError: (e) => setError((e as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: ["platform", "enterprise"] }),
  });
  const enterpriseOrgs = tenants.orgs.filter((o) => o.plan === "enterprise");
  const inAccount = new Set((q.data?.accounts ?? []).flatMap((a) => a.orgs.map((o) => o.id)));
  const free = enterpriseOrgs.filter((o) => !inAccount.has(o.id));
  const [form, setForm] = useState({ name: "", homeOrgId: "" });
  const base = "/api/platform/enterprise-accounts";
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("enterprise.help")}</p>
      {error && <p className="rounded bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      {(q.data?.accounts ?? []).map((a) => (
        <AccountCard key={a.id} a={a} free={free} busy={run.isPending} run={(fn) => run.mutate(fn)} />
      ))}
      <form
        className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-4 shadow-xs"
        onSubmit={(e) => {
          e.preventDefault();
          run.mutate(() => adminCall("POST", base, form));
        }}
      >
        <span className="w-full text-sm font-semibold">{t("enterprise.new")}</span>
        <input required placeholder={t("enterprise.name")} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={`${input} w-64`} />
        <select required value={form.homeOrgId} onChange={(e) => setForm({ ...form, homeOrgId: e.target.value })} className={input}>
          <option value="">{t("enterprise.homeOrg")}</option>
          {free.map((o) => (
            <option key={o.id} value={o.id}>{o.name}</option>
          ))}
        </select>
        <Button size="sm" type="submit" disabled={run.isPending}>{t("enterprise.create")}</Button>
        {!free.length && <span className="text-xs text-muted-foreground">{t("enterprise.noFree")}</span>}
      </form>
    </div>
  );
}

function AccountCard({ a, free, busy, run }: { a: Account; free: { id: string; name: string }[]; busy: boolean; run: (fn: () => Promise<unknown>) => void }) {
  const [org, setOrg] = useState("");
  const [email, setEmail] = useState("");
  const base = `/api/platform/enterprise-accounts/${a.id}`;
  return (
    <section className="rounded-xl border bg-card p-4 shadow-xs">
      <h3 className="font-semibold">{a.name}</h3>
      <div className="mt-2 grid gap-4 md:grid-cols-2">
        <div>
          <h4 className="mb-1 text-xs font-medium uppercase text-muted-foreground">{t("enterprise.orgs")}</h4>
          <ul className="space-y-1 text-sm">
            {a.orgs.map((o) => (
              <li key={o.id} className="flex items-center justify-between gap-2">
                <span>
                  {o.name} {o.id === a.homeOrgId && <span className="ml-1 rounded bg-muted px-1.5 text-[11px]">{t("enterprise.home")}</span>}
                </span>
                {o.id !== a.homeOrgId && (
                  <Button size="xs" variant="ghost" disabled={busy} onClick={() => run(() => adminCall("DELETE", `${base}/orgs/${o.id}`))}>{t("common.remove")}</Button>
                )}
              </li>
            ))}
          </ul>
          <div className="mt-2 flex gap-2">
            <select value={org} onChange={(e) => setOrg(e.target.value)} className={input}>
              <option value="">{t("enterprise.addOrg")}</option>
              {free.map((o) => (
                <option key={o.id} value={o.id}>{o.name}</option>
              ))}
            </select>
            <Button size="sm" variant="outline" disabled={busy || !org} onClick={() => run(() => adminCall("POST", `${base}/orgs`, { organizationId: org }))}>{t("enterprise.add")}</Button>
          </div>
        </div>
        <div>
          <h4 className="mb-1 text-xs font-medium uppercase text-muted-foreground">{t("enterprise.admins")}</h4>
          <ul className="space-y-1 text-sm">
            {a.admins.map((u) => (
              <li key={u.userId} className="flex items-center justify-between gap-2">
                <span>{u.email} <span className="text-xs text-muted-foreground">{u.role}</span></span>
                <Button size="xs" variant="ghost" disabled={busy} onClick={() => run(() => adminCall("DELETE", `${base}/admins/${u.userId}`))}>{t("common.remove")}</Button>
              </li>
            ))}
            {!a.admins.length && <li className="text-xs text-muted-foreground">{t("enterprise.noAdmins")}</li>}
          </ul>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => adminCall("POST", `${base}/admins`, { email }));
              setEmail("");
            }}
          >
            <input type="email" required placeholder={t("enterprise.adminEmail")} value={email} onChange={(e) => setEmail(e.target.value)} className={`${input} flex-1`} />
            <Button size="sm" variant="outline" type="submit" disabled={busy}>{t("enterprise.add")}</Button>
          </form>
        </div>
      </div>
    </section>
  );
}
