import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { adminCall } from "@/lib/admin-api";
import { fmtDate, t } from "@/i18n";

// D124 step 4: the organization's customers (Enterprise). They use only the apps opened to customers (Apps tab) and only
// their own data there; they're never people of the organization, and an address of its own email domain can't be one.
type Data = { max: number; used: number; customers: { userId: string; name: string; email: string; since: string }[]; invitations: { id: string; email: string; expiresAt: string }[] };

export function CustomersTab({ org }: { org: string }) {
  const qc = useQueryClient();
  const base = `/api/orgs/${org}/customers`;
  const q = useQuery({ queryKey: ["org-customers", org], queryFn: () => adminCall("GET", base) as Promise<Data> });
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => setError(null),
    onError: (e) => setError((e as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: ["org-customers", org] }),
  });
  const d = q.data;
  return (
    <section className="mb-6 rounded-xl border bg-card p-4 shadow-xs">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <h2 className="font-semibold">{t("customers.title")}</h2>
        {d && <span className="text-sm text-muted-foreground">{d.max < 0 ? d.used : t("customers.usedOf", { used: d.used, max: d.max })}</span>}
      </div>
      <p className="mb-3 text-sm text-muted-foreground">{t("customers.help")}</p>
      {error && <p className="mb-2 rounded bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      <ul className="divide-y text-sm">
        {d?.customers.map((c) => (
          <li key={c.userId} className="flex items-center justify-between gap-2 py-2">
            <span>
              <span className="font-medium">{c.name}</span> <span className="text-xs text-muted-foreground">{c.email} · {fmtDate(c.since)}</span>
            </span>
            <Button size="xs" variant="ghost" disabled={run.isPending} onClick={() => window.confirm(t("customers.removeConfirm", { email: c.email })) && run.mutate(() => adminCall("DELETE", `${base}/${c.userId}`))}>
              {t("common.remove")}
            </Button>
          </li>
        ))}
        {d?.invitations.map((i) => (
          <li key={i.id} className="flex items-center justify-between gap-2 py-2 text-muted-foreground">
            <span>
              {i.email} · {t("customers.invited")}
            </span>
            <Button size="xs" variant="ghost" disabled={run.isPending} onClick={() => run.mutate(() => adminCall("DELETE", `${base}/invitations/${i.id}`))}>
              {t("common.cancel")}
            </Button>
          </li>
        ))}
        {d && !d.customers.length && !d.invitations.length && <li className="py-2 text-muted-foreground">{t("customers.none")}</li>}
      </ul>
      <form
        className="mt-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run.mutate(() => adminCall("POST", base, { email }).then(() => setEmail("")));
        }}
      >
        <input required type="email" placeholder={t("auth.email")} value={email} onChange={(e) => setEmail(e.target.value)} className="w-72 rounded border bg-background px-2 py-1.5 text-sm" />
        <Button size="sm" type="submit" disabled={run.isPending}>
          {t("customers.add")}
        </Button>
      </form>
    </section>
  );
}
