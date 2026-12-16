import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { adminCall } from "@/lib/admin-api";
import { fmtDateTime, t } from "@/i18n";

// D122: who the platform admins are. Adding or removing one asks for a code from the last 15 minutes (apiFetch shows
// the prompt); a new admin has no powers until they set up two-factor; the platform keeps at least one admin.
type Admin = { id: string; name: string; email: string; twoFactor: boolean; lastConfirmedAt: string | null; devices: number; lastDeviceAt: string | null; me: boolean };
const input = "rounded border bg-background px-2 py-1.5 text-sm";

export function PlatformAdmins() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["platform", "admins"], queryFn: () => adminCall("GET", "/api/platform/admins") as Promise<{ admins: Admin[] }> });
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => setError(null),
    onError: (e) => setError((e as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: ["platform", "admins"] }),
  });
  const admins = q.data?.admins ?? [];
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("platformAdmins.help")}</p>
      {error && <p className="rounded bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      <div className="overflow-x-auto rounded-xl border bg-card shadow-xs">
        <table className="w-full text-sm">
          <thead className="text-left text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-normal">{t("auth.email")}</th>
              <th className="px-3 py-2 font-normal">{t("twoFactor.title")}</th>
              <th className="px-3 py-2 font-normal">{t("platformAdmins.lastConfirmed")}</th>
              <th className="px-3 py-2 font-normal">{t("platformAdmins.devices")}</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {admins.map((a) => (
              <tr key={a.id} className="border-t">
                <td className="px-3 py-2">
                  <div className="font-medium">{a.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {a.email}
                    {a.me && ` · ${t("platformAdmins.you")}`}
                  </div>
                </td>
                <td className="px-3 py-2">
                  {a.twoFactor ? (
                    <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                      <ShieldCheck className="size-4" /> {t("platformAdmins.on")}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
                      <ShieldAlert className="size-4" /> {t("platformAdmins.notSetUp")}
                    </span>
                  )}
                </td>
                <td className="px-3 py-2 text-muted-foreground">{a.lastConfirmedAt ? fmtDateTime(a.lastConfirmedAt) : "—"}</td>
                <td className="px-3 py-2 text-muted-foreground">{a.devices || "—"}</td>
                <td className="px-3 py-2 text-right">
                  {!a.me && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={run.isPending || admins.length <= 1}
                      onClick={() => {
                        if (window.confirm(t("platformAdmins.removeConfirm", { email: a.email }))) run.mutate(() => adminCall("DELETE", `/api/platform/admins/${a.id}`));
                      }}
                    >
                      {t("platformAdmins.remove")}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form
        className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-4 shadow-xs"
        onSubmit={(e) => {
          e.preventDefault();
          run.mutate(() => adminCall("POST", "/api/platform/admins", { email }).then(() => setEmail("")));
        }}
      >
        <span className="w-full text-sm font-semibold">{t("platformAdmins.add")}</span>
        <input required type="email" placeholder={t("auth.email")} value={email} onChange={(e) => setEmail(e.target.value)} className={`${input} w-72`} />
        <Button size="sm" type="submit" disabled={run.isPending}>
          {t("platformAdmins.addButton")}
        </Button>
        <span className="w-full text-xs text-muted-foreground">{t("platformAdmins.addHelp")}</span>
      </form>
    </div>
  );
}
