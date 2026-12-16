import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { adminCall } from "@/lib/admin-api";
import { fmtDate, t } from "@/i18n";

// D124 step 6: who may be in this organization -- who joins automatically (the verified email domains / SSO auto-join:
// anyone, or only listed addresses) and who is kept out (blocked: every way in refuses them; blocking ends a membership).
type Access = { join: { rule: "anyone" | "listed"; allow: string[] }; blocks: { id: string; email: string; name: string | null; reason: string | null; createdAt: string }[] };

const accessKey = (org: string) => ["org-access", org];

export function OrgAccess({ org }: { org: string }) {
  const qc = useQueryClient();
  const base = `/api/orgs/${org}/admin/access`;
  const q = useQuery({ queryKey: accessKey(org), queryFn: () => adminCall("GET", base) as Promise<Access> });
  const [error, setError] = useState<string | null>(null);
  const [allow, setAllow] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => setError(null),
    onError: (e) => setError((e as Error).message),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: accessKey(org) });
      void qc.invalidateQueries({ queryKey: ["org-admin", org] });
    },
  });
  const d = q.data;
  if (!d) return null;
  const allowText = allow ?? d.join.allow.join("\n");
  const saveJoin = (rule: "anyone" | "listed") => run.mutate(() => adminCall("PUT", `${base}/join`, { rule, allow: allowText.split(/[\s,;]+/).filter(Boolean) }).then(() => setAllow(null)));
  return (
    <section className="mb-6 rounded-xl border bg-card p-4 shadow-xs">
      <h2 className="mb-1 font-semibold">{t("orgAccess.title")}</h2>
      {error && <p className="mb-2 rounded bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}

      <fieldset className="mb-4 space-y-2 text-sm">
        <legend className="mb-1 font-medium">{t("orgAccess.joinTitle")}</legend>
        <p className="text-muted-foreground">{t("orgAccess.joinHelp")}</p>
        {(["anyone", "listed"] as const).map((r) => (
          <label key={r} className="flex items-center gap-2">
            <input type="radio" name="join" checked={d.join.rule === r} disabled={run.isPending} onChange={() => saveJoin(r)} /> {t(`orgAccess.rule.${r}`)}
          </label>
        ))}
        {d.join.rule === "listed" && (
          <div className="space-y-1">
            <textarea rows={4} value={allowText} onChange={(e) => setAllow(e.target.value)} placeholder="ana@example.edu" className="w-full rounded border bg-background px-2 py-1.5 font-mono text-xs" />
            <Button size="sm" variant="outline" disabled={run.isPending || allow === null} onClick={() => saveJoin("listed")}>
              {t("orgAccess.saveList")}
            </Button>
          </div>
        )}
      </fieldset>

      <div className="text-sm">
        <h3 className="mb-1 font-medium">{t("orgAccess.blockedTitle")}</h3>
        <p className="mb-2 text-muted-foreground">{t("orgAccess.blockedHelp")}</p>
        <ul className="divide-y">
          {d.blocks.map((b) => (
            <li key={b.id} className="flex items-center justify-between gap-2 py-2">
              <span>
                {b.name && <span className="font-medium">{b.name} </span>}
                <span className="text-muted-foreground">
                  {b.email} · {fmtDate(b.createdAt)}
                  {b.reason && ` · “${b.reason}”`}
                </span>
              </span>
              <Button size="xs" variant="ghost" disabled={run.isPending} onClick={() => run.mutate(() => adminCall("DELETE", `${base}/blocks/${b.id}`))}>
                {t("orgAccess.unblock")}
              </Button>
            </li>
          ))}
          {!d.blocks.length && <li className="py-2 text-muted-foreground">{t("orgAccess.noneBlocked")}</li>}
        </ul>
        <form
          className="mt-2 flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (window.confirm(t("orgAccess.blockConfirm", { email }))) run.mutate(() => adminCall("POST", `${base}/blocks`, { email, ...(reason ? { reason } : {}) }).then(() => (setEmail(""), setReason(""))));
          }}
        >
          <input required type="email" placeholder={t("auth.email")} value={email} onChange={(e) => setEmail(e.target.value)} className="w-60 rounded border bg-background px-2 py-1.5" />
          <input placeholder={t("orgAccess.reason")} value={reason} onChange={(e) => setReason(e.target.value)} className="w-60 rounded border bg-background px-2 py-1.5" />
          <Button size="sm" variant="destructive" type="submit" disabled={run.isPending}>
            {t("orgAccess.block")}
          </Button>
        </form>
      </div>
    </section>
  );
}
