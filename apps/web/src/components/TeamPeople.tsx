import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { API_URL, apiFetch } from "@/lib/api";
import { meContextQuery } from "@/lib/me-context";
import { t } from "@/i18n";

// D124 step 3: a team's people on its page (/{org}/{team}/apps). Its leads (and the org's owners/admins) add members of the
// organization and remove members; making someone a lead stays in the organization's Administration.
type Person = { userId: string; name: string; email: string; role?: string };
type People = { canManage: boolean; orgAdmin: boolean; members: Person[]; candidates: Person[] };

async function call<T>(method: string, path: string): Promise<T> {
  const r = await apiFetch(`${API_URL}${path}`, { method });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? `${r.status}`);
  return body as T;
}

export function TeamPeople({ org, team }: { org: string; team: string }) {
  const qc = useQueryClient();
  const base = `/api/orgs/${org}/teams/${team}/people`;
  const q = useQuery({ queryKey: ["team-people", org, team], queryFn: () => call<People>("GET", base), retry: false });
  const [pick, setPick] = useState("");
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["team-people", org, team] });
      void qc.invalidateQueries({ queryKey: meContextQuery.queryKey });
    },
  });
  if (!q.data) return null; // not in the team and not managing it: nothing to show
  const { canManage, orgAdmin, members, candidates } = q.data;
  return (
    <section className="rounded-xl border bg-card p-4 shadow-xs">
      <h2 className="mb-1 font-semibold">{t("teamPeople.title")}</h2>
      {canManage && <p className="mb-3 text-sm text-muted-foreground">{t("teamPeople.help")}</p>}
      {run.error && <p className="mb-2 rounded bg-destructive/10 px-3 py-2 text-sm text-destructive">{(run.error as Error).message}</p>}
      <ul className="divide-y text-sm">
        {members.map((m) => (
          <li key={m.userId} className="flex items-center justify-between gap-2 py-2">
            <span>
              <span className="font-medium">{m.name}</span> <span className="text-xs text-muted-foreground">{m.email}</span>
              {m.role === "lead" && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs">{t("teamPeople.lead")}</span>}
            </span>
            {canManage && (m.role !== "lead" || orgAdmin) && (
              <Button size="xs" variant="ghost" disabled={run.isPending} onClick={() => run.mutate(() => call("DELETE", `${base}/${m.userId}`))}>
                {t("common.remove")}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {canManage && (
        <form
          className="mt-3 flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (pick) run.mutate(() => call("PUT", `${base}/${pick}`).then(() => setPick("")));
          }}
        >
          <select value={pick} onChange={(e) => setPick(e.target.value)} className="rounded border bg-background px-2 py-1.5 text-sm" aria-label={t("teamPeople.add")}>
            <option value="">{candidates.length ? t("teamPeople.pick") : t("teamPeople.noneLeft")}</option>
            {candidates.map((c) => (
              <option key={c.userId} value={c.userId}>
                {c.name} · {c.email}
              </option>
            ))}
          </select>
          <Button size="sm" type="submit" disabled={!pick || run.isPending}>
            {t("teamPeople.add")}
          </Button>
        </form>
      )}
    </section>
  );
}
