import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { pmCall, pmConnectionsQuery, type PmConnection } from "@/lib/pm";
import { fmtDateTime, t } from "@/i18n";

// Administration > Integrations > OpenProject (DECISIONS.md D147): a planning tool zc8's projects and tasks are
// registered on -- address + an API token (OpenProject: My account > Access tokens > API), write-only. zc8 pushes every
// change; the tool's changes come back through its webhook (a URL made here, shown once) and a pull every 5 minutes.
// Import brings the tool's existing projects and tasks into zc8 once (registered on both sides).

const input = "rounded border bg-background px-2 py-1.5 text-sm";

export function OpenProjectAdmin({ org }: { org: string }) {
  const qc = useQueryClient();
  const q = useQuery(pmConnectionsQuery(org));
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [hook, setHook] = useState<{ id: string; url: string } | null>(null);
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => (setError(null), setInfo(null)),
    onError: (e) => setError((e as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: ["pm", org] }),
  });
  if (q.isPending) return <p className="text-sm text-muted-foreground">{t("common.loading")}</p>;
  if (q.isError) return <p className="text-sm text-destructive">{q.error.message}</p>;
  const busy = run.isPending;
  const base = `/api/orgs/${org}/pm/connections`;
  const importFrom = async (id: string) => {
    const r = await pmCall<{ projects: number; tasks: number }>("POST", `${base}/${id}/import`);
    setInfo(t("pm.admin.imported", { projects: r.projects, tasks: r.tasks }));
  };
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">{t("pm.admin.help")}</p>
      {error && <p className="rounded bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      {info && <p className="rounded bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">{info}</p>}
      {q.data.connections.length === 0 && <p className="text-sm text-muted-foreground">{t("pm.admin.none")}</p>}
      <ul className="divide-y">
        {q.data.connections.map((c) => (
          <ConnectionRow
            key={c.id}
            c={c}
            busy={busy}
            hookUrl={hook?.id === c.id ? hook.url : null}
            onSync={() =>
              run.mutate(async () => {
                const r = await pmCall<{ changed: number; removedThere: number; pushed: number }>("POST", `${base}/${c.id}/sync`);
                setInfo(t("pm.admin.synced", { changed: r.changed, pushed: r.pushed, removed: r.removedThere }));
              })
            }
            onImport={() => confirm(t("pm.admin.importConfirm", { name: c.name })) && run.mutate(() => importFrom(c.id))}
            onWebhook={() =>
              (!c.webhook || confirm(t("pm.admin.webhookReplace"))) &&
              run.mutate(async () => {
                const r = await pmCall<{ url: string }>("POST", `${base}/${c.id}/webhook`);
                setHook({ id: c.id, url: r.url });
              })
            }
            onPatch={(body) => run.mutate(() => pmCall("PATCH", `${base}/${c.id}`, body))}
            onDelete={() => confirm(t("pm.admin.deleteConfirm", { name: c.name })) && run.mutate(() => pmCall("DELETE", `${base}/${c.id}`))}
          />
        ))}
      </ul>
      <NewConnection
        busy={busy}
        onCreate={(body, importFirst) =>
          run.mutate(async () => {
            const c = await pmCall<PmConnection>("POST", base, { ...body, importFirst });
            if (importFirst) await importFrom(c.id);
          })
        }
      />
    </div>
  );
}

function ConnectionRow({
  c,
  busy,
  hookUrl,
  onSync,
  onImport,
  onWebhook,
  onPatch,
  onDelete,
}: {
  c: PmConnection;
  busy: boolean;
  hookUrl: string | null;
  onSync: () => void;
  onImport: () => void;
  onWebhook: () => void;
  onPatch: (b: Record<string, unknown>) => void;
  onDelete: () => void;
}) {
  const [token, setToken] = useState("");
  const [webUrl, setWebUrl] = useState(c.webUrl ?? "");
  return (
    <li className="space-y-2 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <span className="font-medium">{c.name}</span>{" "}
          <a href={c.baseUrl} target="_blank" rel="noreferrer" className="text-xs text-primary hover:underline">
            {c.baseUrl}
          </a>
          <span className="block text-xs text-muted-foreground">
            {t("pm.admin.counts", { total: c.tasks, pending: c.pending })}
            {c.failed ? ` · ${t("pm.admin.failed", { n: c.failed })}` : ""} · {c.lastSyncAt ? t("pm.admin.lastSync", { at: fmtDateTime(c.lastSyncAt) }) : t("pm.admin.neverSynced")}
            {!c.enabled && ` · ${t("pm.admin.paused")}`}
          </span>
          <span className="block text-xs text-muted-foreground">
            {t("pm.admin.statuses", { todo: c.statusMap.todo?.name ?? "—", doing: c.statusMap.doing?.name ?? "—", done: c.statusMap.done?.name ?? "—" })}
          </span>
          {c.lastError && <span className="block text-xs text-destructive">{c.lastError}</span>}
        </span>
        <span className="flex flex-wrap gap-1">
          <Button size="xs" variant="outline" disabled={busy} onClick={onSync}>
            {t("pm.admin.syncNow")}
          </Button>
          <Button size="xs" variant="outline" disabled={busy} onClick={onImport}>
            {t("pm.admin.import")}
          </Button>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => onPatch({ enabled: !c.enabled })}>
            {c.enabled ? t("pm.admin.pause") : t("pm.admin.resume")}
          </Button>
          <Button size="xs" variant="destructive" disabled={busy} onClick={onDelete}>
            {t("common.delete")}
          </Button>
        </span>
      </div>
      <div className="space-y-1 rounded bg-muted/40 p-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{t("pm.admin.webhook")}</span>
          <span className="text-muted-foreground">{c.webhook ? (c.webhookSeenAt ? t("pm.admin.webhookSeen", { at: fmtDateTime(c.webhookSeenAt) }) : t("pm.admin.webhookWaiting")) : t("pm.admin.webhookNone")}</span>
          <Button size="xs" variant="outline" disabled={busy} onClick={onWebhook}>
            {c.webhook ? t("pm.admin.webhookNew") : t("pm.admin.webhookMake")}
          </Button>
        </div>
        {hookUrl && (
          <p className="break-all rounded border bg-background p-1.5 font-mono" aria-live="polite">
            {hookUrl}
          </p>
        )}
        <p className="text-muted-foreground">{t("pm.admin.webhookHelp")}</p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          {t("pm.admin.newToken")}
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" className={`${input} w-56`} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          {t("pm.admin.webUrl")}
          <input type="url" value={webUrl} onChange={(e) => setWebUrl(e.target.value)} placeholder={c.baseUrl} className={`${input} w-64`} />
        </label>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || (!token && webUrl === (c.webUrl ?? ""))}
          onClick={() => {
            onPatch({ ...(token ? { apiToken: token } : {}), ...(webUrl !== (c.webUrl ?? "") ? { webUrl: webUrl || null } : {}) });
            setToken("");
          }}
        >
          {t("common.save")}
        </Button>
      </div>
    </li>
  );
}

function NewConnection({ busy, onCreate }: { busy: boolean; onCreate: (b: Record<string, unknown>, importFirst: boolean) => void }) {
  const [f, setF] = useState({ name: "OpenProject", baseUrl: "", apiToken: "", importFirst: true });
  return (
    <form
      className="flex flex-wrap items-end gap-2 rounded bg-muted/40 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        onCreate({ name: f.name, baseUrl: f.baseUrl, apiToken: f.apiToken }, f.importFirst);
        setF({ ...f, apiToken: "" });
      }}
    >
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        {t("pm.admin.name")}
        <input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={`${input} w-40`} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        {t("pm.admin.url")}
        <input required type="url" placeholder="https://openproject.example.org" value={f.baseUrl} onChange={(e) => setF({ ...f, baseUrl: e.target.value })} className={`${input} w-72`} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        {t("pm.admin.token")}
        <input required type="password" value={f.apiToken} onChange={(e) => setF({ ...f, apiToken: e.target.value })} autoComplete="off" className={`${input} w-56`} />
      </label>
      <label className="flex items-center gap-1.5 text-xs">
        <input type="checkbox" checked={f.importFirst} onChange={(e) => setF({ ...f, importFirst: e.target.checked })} /> {t("pm.admin.importFirst")}
      </label>
      <Button type="submit" size="sm" disabled={busy}>
        {t("pm.admin.connect")}
      </Button>
      <p className="w-full text-xs text-muted-foreground">{t("pm.admin.tokenHelp")}</p>
    </form>
  );
}
