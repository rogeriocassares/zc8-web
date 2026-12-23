import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, ExternalLink, RefreshCw, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { registryFetch } from "@/features/registry/api";
import type { Asset, Device, Sensor } from "@/features/registry/types";
import { itemsQuery } from "@/lib/inventory";
import { pmCall, pmConnectionsQuery, pmMetricsQuery, pmProjectsQuery, pmTasksQuery, TASK_STATUSES, type DoneWhen, type PmLinkKind, type PmMetrics, type PmProject, type PmTask, type TaskStatus } from "@/lib/pm";
import { fmtDate, fmtDateTime, fmtNumber, t } from "@/i18n";
import { cn } from "@/lib/utils";

// Inventory > Tasks (DECISIONS.md D147; D110 put tasks in Inventory): the org's projects and tasks -- zc8's own,
// registered on the connected planning tools (OpenProject: the #id link per task; a dot while a change is on its way).
// Metrics for the chosen project (and the projects below it): by status, done per week, closed by events. A task may
// close by itself (done_when: its device installed and reporting, its meter read). The devices installed nowhere get an
// installation task in one click. OpenTasks: one thing's open tasks, in the item sheet and the device view.

const input = "rounded border bg-background px-2 py-1.5 text-sm";
const NONE: never[] = [];
type Link = { kind: PmLinkKind; id: string };
type Names = Record<PmLinkKind, Map<string, string>>;
type Draft = { id?: string; projectId: string; subject: string; description: string; links: Link[]; doneWhen: DoneWhen };
const deviceName = (d: Device) => `${d.device_model} · ${d.serial_number || d.dev_eui || d.gateway_id || d.id.slice(-6)}`;
const STATUS_STYLE: Record<TaskStatus, string> = {
  todo: "border-border bg-background text-muted-foreground",
  doing: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200",
  done: "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
};

function useNames(org: string) {
  const devices = useQuery({ queryKey: ["registry", "devices"], queryFn: () => registryFetch<Device[]>("/devices") }).data ?? (NONE as Device[]);
  const assets = useQuery({ queryKey: ["registry", "assets"], queryFn: () => registryFetch<Asset[]>("/assets") }).data ?? (NONE as Asset[]);
  const sensors = useQuery({ queryKey: ["registry", "sensors"], queryFn: () => registryFetch<Sensor[]>("/sensors") }).data ?? (NONE as Sensor[]);
  const items = useQuery(itemsQuery(org, undefined, {})).data?.items ?? NONE;
  const names = useMemo(() => {
    const dev = new Map(devices.map((d) => [d.id, deviceName(d)]));
    return {
      device: dev,
      asset: new Map(assets.map((a) => [a.id, a.asset_name])),
      sensor: new Map(sensors.map((s) => [s.id, `${s.sensor_name || s.sensor_type} · ${dev.get(s.device_id) ?? "?"}`])),
      item: new Map(items.map((i) => [i.id, i.code ? `${i.code} · ${i.name}` : i.name])),
    } satisfies Names;
  }, [devices, assets, sensors, items]);
  return { names, devices, assets };
}

// projects in tree order, with their depth
function flatTree(projects: PmProject[]) {
  const out: { p: PmProject; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const p of projects.filter((x) => x.parentId === parent)) {
      out.push({ p, depth });
      walk(p.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}
// a project's counts with every project below it
function rolled(projects: PmProject[], id: string): Record<TaskStatus, number> {
  const sum = { ...projects.find((p) => p.id === id)!.counts };
  for (const c of projects.filter((p) => p.parentId === id)) {
    const r = rolled(projects, c.id);
    for (const s of TASK_STATUSES) sum[s] += r[s];
  }
  return sum;
}

export function TasksTab({ org, onOpenItem }: { org: string; onOpenItem?: (id: string) => void }) {
  const qc = useQueryClient();
  const conns = useQuery(pmConnectionsQuery(org));
  const projects = useQuery(pmProjectsQuery(org));
  const [project, setProject] = useState("");
  const [open, setOpen] = useState<"1" | "0" | "all">("1");
  const [q, setQ] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const tasks = useQuery(pmTasksQuery(org, { project: project || undefined, open, q: q.trim() || undefined }));
  const metrics = useQuery(pmMetricsQuery(org, project || undefined));
  const { names, devices, assets } = useNames(org);
  const canWrite = conns.data?.canWrite ?? false;
  const canAdmin = conns.data?.canAdmin ?? false;
  const refresh = () => qc.invalidateQueries({ queryKey: ["pm", org] });
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => setMsg(null),
    onError: (e) => setMsg((e as Error).message),
    onSettled: () => void refresh(),
  });

  if (projects.isPending) return <p className="text-sm text-muted-foreground">{t("common.loading")}</p>;
  if (projects.isError) return <p className="text-sm text-destructive">{projects.error.message}</p>;
  const all = projects.data.projects;
  const tree = flatTree(all.filter((p) => !p.archived));
  const list = tasks.data?.tasks ?? [];
  const firstProject = project || tree[0]?.p.id || "";
  const noTools = conns.data && !conns.data.connections.length;

  return (
    <div className="grid gap-6 lg:grid-cols-[16rem_1fr]">
      <aside className="space-y-2">
        <ProjectTree projects={all} tree={tree} value={project} onPick={setProject} />
        {canAdmin && <NewProject org={org} tree={tree} parent={project} onDone={() => void refresh()} />}
        {noTools && <p className="text-xs text-muted-foreground">{canAdmin ? t("pm.tab.noConnectionAdmin") : t("pm.tab.noConnection")}</p>}
      </aside>
      <div className="min-w-0 space-y-4">
        {metrics.data && <Metrics m={metrics.data} />}
        <div className="flex flex-wrap items-center gap-2">
          <nav className="flex rounded-lg border p-0.5 text-sm">
            {(["1", "0", "all"] as const).map((k) => (
              <button key={k} type="button" onClick={() => setOpen(k)} className={cn("rounded-md px-3 py-1", open === k ? "bg-primary text-primary-foreground" : "hover:bg-muted")}>
                {t(`pm.tab.filter.${k}`)}
              </button>
            ))}
          </nav>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("pm.tab.search")} className={`${input} w-64 max-w-full`} />
          <span className="text-xs text-muted-foreground">{tasks.isFetching ? t("common.loading") : t("pm.tab.count", { n: list.length })}</span>
          {canWrite && firstProject && (
            <Button size="sm" className="ml-auto" onClick={() => setDraft({ projectId: firstProject, subject: "", description: "", links: [], doneWhen: null })}>
              {t("pm.tab.new")}
            </Button>
          )}
        </div>
        {!tree.length && <p className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">{canAdmin ? t("pm.tab.noProjectsAdmin") : t("pm.tab.noProjects")}</p>}
        {draft && <TaskForm org={org} draft={draft} tree={tree} names={names} devices={devices} assets={assets} onDone={() => (setDraft(null), void refresh())} />}
        {msg && <p className="text-sm text-destructive">{msg}</p>}
        {tasks.isError && <p className="text-sm text-destructive">{tasks.error.message}</p>}
        <div className="max-h-[65vh] overflow-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-background">
              <tr className="border-b text-left text-xs uppercase text-muted-foreground">
                <th className="p-2">{t("pm.tab.subject")}</th>
                <th className="p-2">{t("pm.tab.status")}</th>
                <th className="p-2">{t("pm.tab.assignee")}</th>
                <th className="p-2">{t("pm.tab.due")}</th>
                <th className="p-2">{t("pm.tab.linked")}</th>
                <th className="p-2">{t("pm.tab.tools")}</th>
                <th className="p-2" />
              </tr>
            </thead>
            <tbody>
              {list.map((tk) => (
                <TaskRow
                  key={tk.id}
                  tk={tk}
                  names={names}
                  canWrite={canWrite}
                  onOpenItem={onOpenItem}
                  onStatus={(s) => act.mutate(() => pmCall("PATCH", `/api/orgs/${org}/pm/tasks/${tk.id}`, { status: s }))}
                  onEdit={() => setDraft({ id: tk.id, projectId: tk.projectId, subject: tk.subject, description: tk.description ?? "", links: tk.links, doneWhen: tk.doneWhen })}
                  onDelete={() => confirm(t("pm.tab.deleteConfirm", { subject: tk.subject })) && act.mutate(() => pmCall("DELETE", `/api/orgs/${org}/pm/tasks/${tk.id}`))}
                />
              ))}
              {!list.length && !tasks.isPending && (
                <tr>
                  <td colSpan={7} className="p-4 text-center text-muted-foreground">{t("pm.tab.empty")}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {canWrite && firstProject && (
          <NotInstalled
            org={org}
            devices={devices}
            onCreate={(d) => setDraft({ projectId: firstProject, subject: t("pm.tab.installSubject", { name: deviceName(d) }), description: t("pm.tab.installBody"), links: [{ kind: "device", id: d.id }], doneWhen: { kind: "device_reporting", deviceId: d.id } })}
          />
        )}
      </div>
    </div>
  );
}

function ProjectTree({ projects, tree, value, onPick }: { projects: PmProject[]; tree: { p: PmProject; depth: number }[]; value: string; onPick: (id: string) => void }) {
  return (
    <ul className="space-y-0.5 text-sm" aria-label={t("pm.tab.projects")}>
      <li>
        <button type="button" onClick={() => onPick("")} className={cn("w-full rounded px-2 py-1 text-left hover:bg-muted", !value && "bg-muted font-medium")}>
          {t("pm.tab.allProjects")}
        </button>
      </li>
      {tree.map(({ p, depth }) => {
        const c = rolled(projects, p.id);
        const total = c.todo + c.doing + c.done;
        const pct = total ? Math.round((c.done / total) * 100) : 0;
        return (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => onPick(p.id)}
              style={{ paddingLeft: `${0.5 + depth * 0.9}rem` }}
              className={cn("w-full rounded py-1 pr-2 text-left hover:bg-muted", value === p.id && "bg-muted font-medium")}
              title={t("pm.tab.projectCounts", { todo: c.todo, doing: c.doing, done: c.done })}
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate">{p.name}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {c.done}/{total}
                </span>
              </span>
              <span className="mt-1 block h-1 rounded-full bg-muted" aria-hidden>
                <span className="block h-1 rounded-full bg-primary" style={{ width: `${pct}%` }} />
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function NewProject({ org, tree, parent, onDone }: { org: string; tree: { p: PmProject; depth: number }[]; parent: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: "", code: "", parentId: parent });
  const [err, setErr] = useState<string | null>(null);
  if (!open)
    return (
      <Button size="xs" variant="outline" onClick={() => (setF({ name: "", code: "", parentId: parent }), setOpen(true))}>
        {t("pm.tab.newProject")}
      </Button>
    );
  return (
    <form
      className="grid gap-1.5 rounded-lg border p-2 text-xs"
      onSubmit={async (e) => {
        e.preventDefault();
        setErr(null);
        try {
          await pmCall("POST", `/api/orgs/${org}/pm/projects`, { name: f.name, ...(f.code ? { code: f.code } : {}), ...(f.parentId ? { parentId: f.parentId } : {}) });
          setOpen(false);
          onDone();
        } catch (er) {
          setErr((er as Error).message);
        }
      }}
    >
      <input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={t("pm.tab.projectName")} className={input} />
      <input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} pattern="[A-Z0-9]+(-[A-Z0-9]+)*" placeholder={t("pm.tab.projectCode")} className={`${input} font-mono`} />
      <select value={f.parentId} onChange={(e) => setF({ ...f, parentId: e.target.value })} className={input} aria-label={t("pm.tab.parent")}>
        <option value="">{t("pm.tab.topLevel")}</option>
        {tree.map(({ p, depth }) => (
          <option key={p.id} value={p.id}>
            {"  ".repeat(depth)}
            {p.name}
          </option>
        ))}
      </select>
      {err && <span className="text-destructive">{err}</span>}
      <span className="flex gap-1">
        <Button size="xs" type="submit">
          {t("common.create")}
        </Button>
        <Button size="xs" type="button" variant="ghost" onClick={() => setOpen(false)}>
          {t("common.cancel")}
        </Button>
      </span>
    </form>
  );
}

// The scope's numbers (stat tiles) and the tasks done per week (one series: a bar per week, its count on hover).
function Metrics({ m }: { m: PmMetrics }) {
  const pct = m.total ? Math.round((m.done / m.total) * 100) : 0;
  const weeks = lastWeeks(12);
  const per = new Map(m.perWeek.map((w) => [w.week, w.n]));
  const max = Math.max(1, ...weeks.map((w) => per.get(w) ?? 0));
  const tile = (label: string, value: string, sub?: string) => (
    <div className="rounded-lg border bg-card px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-xl font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
  return (
    <section className="grid gap-3 xl:grid-cols-[1fr_18rem]">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {tile(t("pm.status.todo"), fmtNumber(m.todo))}
        {tile(t("pm.status.doing"), fmtNumber(m.doing))}
        {tile(t("pm.status.done"), fmtNumber(m.done), t("pm.metrics.ofTotal", { total: fmtNumber(m.total) }))}
        {tile(t("pm.metrics.complete"), `${pct}%`, m.overdue ? t("pm.metrics.overdue", { n: m.overdue }) : undefined)}
        {tile(t("pm.metrics.byEvents"), fmtNumber(m.doneByEvents), t("pm.metrics.byEventsSub"))}
      </div>
      <figure className="rounded-lg border bg-card px-3 py-2">
        <figcaption className="text-xs text-muted-foreground">{t("pm.metrics.perWeek")}</figcaption>
        <div className="mt-2 flex h-16 items-end gap-0.5" role="img" aria-label={t("pm.metrics.perWeek")}>
          {weeks.map((w) => {
            const n = per.get(w) ?? 0;
            return (
              <div key={w} className="group relative flex h-full flex-1 items-end" title={t("pm.metrics.weekTip", { week: fmtDate(w), n })}>
                <div className={cn("w-full rounded-t-[4px]", n ? "bg-primary" : "bg-muted")} style={{ height: n ? `${Math.max(6, (n / max) * 100)}%` : "2px" }} />
              </div>
            );
          })}
        </div>
        <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
          <span>{fmtDate(weeks[0]!)}</span>
          <span>{fmtDate(weeks[weeks.length - 1]!)}</span>
        </div>
      </figure>
    </section>
  );
}
// the Mondays of the last n weeks (YYYY-MM-DD, as Postgres' date_trunc('week') gives them)
function lastWeeks(n: number) {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return Array.from({ length: n }, (_, i) => new Date(d.getTime() - (n - 1 - i) * 7 * 86400_000).toISOString().slice(0, 10));
}

function TaskRow({ tk, names, canWrite, onOpenItem, onStatus, onEdit, onDelete }: { tk: PmTask; names: Names; canWrite: boolean; onOpenItem?: (id: string) => void; onStatus: (s: TaskStatus) => void; onEdit: () => void; onDelete: () => void }) {
  return (
    <tr className={cn("border-b align-top hover:bg-muted/40", tk.status === "done" && "text-muted-foreground")}>
      <td className="p-2">
        <button type="button" disabled={!canWrite} onClick={onEdit} className="text-left font-medium hover:underline disabled:no-underline">
          {tk.subject}
        </button>
        <span className="block text-xs text-muted-foreground">
          {[tk.project?.name, tk.type, tk.priority].filter(Boolean).join(" · ")}
          {tk.doneWhen && (
            <span className="ml-1 inline-flex items-center gap-0.5" title={t(`pm.doneWhen.${tk.doneWhen.kind}`)}>
              <Zap className="size-3" /> {t("pm.doneWhen.short")}
            </span>
          )}
        </span>
      </td>
      <td className="p-2">
        <select
          value={tk.status}
          disabled={!canWrite}
          onChange={(e) => onStatus(e.target.value as TaskStatus)}
          className={cn("rounded-full border px-2 py-0.5 text-xs", STATUS_STYLE[tk.status])}
          aria-label={t("pm.tab.status")}
        >
          {TASK_STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`pm.status.${s}`)}
            </option>
          ))}
        </select>
        <span className="block text-[11px] text-muted-foreground">{fmtDateTime(tk.statusAt)}</span>
      </td>
      <td className="p-2 text-xs">{tk.assignee ?? <span className="text-muted-foreground">—</span>}</td>
      <td className="whitespace-nowrap p-2 text-xs">{tk.dueDate ? fmtDate(tk.dueDate) : "—"}</td>
      <td className="p-2">
        <div className="flex flex-wrap gap-1">
          {tk.links.map((l) =>
            l.kind === "item" && onOpenItem ? (
              <button key={`${l.kind}:${l.id}`} type="button" onClick={() => onOpenItem(l.id)} className="rounded-full border px-2 py-0.5 text-xs text-primary hover:bg-muted">
                {t(`pm.kind.${l.kind}`)}: {names[l.kind].get(l.id) ?? l.id.slice(-8)}
              </button>
            ) : (
              <span key={`${l.kind}:${l.id}`} className="rounded-full border px-2 py-0.5 text-xs">
                {t(`pm.kind.${l.kind}`)}: {names[l.kind].get(l.id) ?? l.id.slice(-8)}
              </span>
            ),
          )}
          {!tk.links.length && <span className="text-xs text-muted-foreground">—</span>}
        </div>
      </td>
      <td className="p-2 text-xs">
        {tk.refs.map((r) => (
          <span key={r.connectionId} className="flex items-center gap-1 whitespace-nowrap" title={r.lastError ?? (r.pending ? t("pm.tab.pending") : r.connection)}>
            {r.lastError ? <CircleAlert className="size-3 text-destructive" /> : r.pending ? <RefreshCw className="size-3 text-amber-600" /> : null}
            {r.url ? (
              <a href={r.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-mono text-primary hover:underline">
                #{r.externalId} <ExternalLink className="size-3" />
              </a>
            ) : (
              <span className="text-muted-foreground">{t("pm.tab.notYet")}</span>
            )}
          </span>
        ))}
        {!tk.refs.length && <span className="text-muted-foreground">—</span>}
      </td>
      <td className="p-2 text-right">
        {canWrite && (
          <Button size="xs" variant="ghost" onClick={onDelete} aria-label={t("common.delete")}>
            ×
          </Button>
        )}
      </td>
    </tr>
  );
}

// Devices installed nowhere: each should have an installation task (it closes itself once the device is installed and
// reporting).
function NotInstalled({ org, devices, onCreate }: { org: string; devices: Device[]; onCreate: (d: Device) => void }) {
  const counts = useQuery({ queryKey: ["pm", org, "open-counts", "device"], queryFn: () => pmCall<{ counts: Record<string, number> }>("GET", `/api/orgs/${org}/pm/open-counts?kind=device`) }).data?.counts ?? {};
  const loose = devices.filter((d) => !d.asset_id).sort((a, b) => deviceName(a).localeCompare(deviceName(b)));
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? loose : loose.slice(0, 15);
  return (
    <section>
      <h2 className="mb-1 font-semibold">{t("pm.tab.notInstalled", { n: loose.length })}</h2>
      <p className="mb-3 text-sm text-muted-foreground">{t("pm.tab.notInstalledHelp")}</p>
      <ul className="divide-y rounded-lg border text-sm">
        {shown.map((d) => (
          <li key={d.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
            <span>{deviceName(d)}</span>
            {counts[d.id] ? (
              <span className="text-xs text-emerald-700 dark:text-emerald-400">{t("pm.tab.hasOpen", { n: counts[d.id]! })}</span>
            ) : (
              <Button size="xs" variant="outline" onClick={() => onCreate(d)}>
                {t("pm.tab.createInstall")}
              </Button>
            )}
          </li>
        ))}
        {!loose.length && <li className="px-3 py-2 text-muted-foreground">{t("pm.tab.allInstalled")}</li>}
      </ul>
      {loose.length > 15 && (
        <button type="button" className="mt-2 text-xs text-primary hover:underline" onClick={() => setShowAll(!showAll)}>
          {showAll ? t("pm.tab.showLess") : t("pm.tab.showAll", { n: loose.length })}
        </button>
      )}
    </section>
  );
}

function TaskForm({ org, draft, tree, names, devices, assets, onDone }: { org: string; draft: Draft; tree: { p: PmProject; depth: number }[]; names: Names; devices: Device[]; assets: Asset[]; onDone: () => void }) {
  const [f, setF] = useState(draft);
  const [err, setErr] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      draft.id
        ? pmCall("PATCH", `/api/orgs/${org}/pm/tasks/${draft.id}`, { projectId: f.projectId, subject: f.subject, description: f.description, links: f.links, doneWhen: f.doneWhen })
        : pmCall("POST", `/api/orgs/${org}/pm/tasks`, { projectId: f.projectId, subject: f.subject, description: f.description, links: f.links, doneWhen: f.doneWhen }),
    onSuccess: onDone,
    onError: (e) => setErr((e as Error).message),
  });
  const addable = [
    ...devices.filter((d) => !f.links.some((l) => l.id === d.id)).map((d) => ({ kind: "device" as const, id: d.id, label: `${t("pm.kind.device")}: ${deviceName(d)}` })),
    ...assets.filter((a) => !f.links.some((l) => l.id === a.id)).map((a) => ({ kind: "asset" as const, id: a.id, label: `${t("pm.kind.asset")}: ${a.asset_name}` })),
  ].sort((a, b) => a.label.localeCompare(b.label));
  // what can close it: a linked device (installed and reporting) or a linked meter (read by a device)
  const closers = [
    ...f.links.filter((l) => l.kind === "device").map((l) => ({ key: `device_reporting:${l.id}`, label: t("pm.doneWhen.deviceOf", { name: names.device.get(l.id) ?? l.id.slice(-8) }), value: { kind: "device_reporting", deviceId: l.id } as DoneWhen })),
    ...f.links
      .filter((l) => l.kind === "asset" && assets.find((a) => a.id === l.id)?.category === "meter")
      .map((l) => ({ key: `meter_read:${l.id}`, label: t("pm.doneWhen.meterOf", { name: names.asset.get(l.id) ?? l.id.slice(-8) }), value: { kind: "meter_read", meterId: l.id } as DoneWhen })),
  ];
  const cur = f.doneWhen ? (f.doneWhen.kind === "device_reporting" ? `device_reporting:${f.doneWhen.deviceId}` : `meter_read:${f.doneWhen.meterId}`) : "";
  return (
    <div className="space-y-2 rounded-xl border bg-card p-4 text-sm">
      <h3 className="font-semibold">{draft.id ? t("pm.tab.editTitle") : t("pm.tab.newTitle")}</h3>
      <p className="text-xs text-muted-foreground">{t("pm.tab.newHelp")}</p>
      <select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })} className={`${input} min-w-56`} aria-label={t("pm.tab.project")}>
        {tree.map(({ p, depth }) => (
          <option key={p.id} value={p.id}>
            {"  ".repeat(depth)}
            {p.name}
          </option>
        ))}
      </select>
      <input required value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} placeholder={t("pm.tab.subject")} maxLength={255} className={`${input} w-full`} />
      <textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} rows={3} placeholder={t("pm.tab.description")} className={`${input} w-full`} />
      <div className="flex flex-wrap items-center gap-1">
        {f.links.map((l) => (
          <span key={l.id} className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs">
            {t(`pm.kind.${l.kind}`)}: {names[l.kind].get(l.id) ?? l.id.slice(-8)}
            <button
              type="button"
              aria-label={t("common.remove")}
              onClick={() => setF({ ...f, links: f.links.filter((x) => x.id !== l.id), doneWhen: cur.endsWith(l.id) ? null : f.doneWhen })}
            >
              ×
            </button>
          </span>
        ))}
        <select
          value=""
          onChange={(e) => {
            const pick = addable.find((x) => `${x.kind}:${x.id}` === e.target.value);
            if (pick) setF({ ...f, links: [...f.links, { kind: pick.kind, id: pick.id }] });
          }}
          className={`${input} text-xs`}
        >
          <option value="">{t("pm.tab.addLink")}</option>
          {addable.map((x) => (
            <option key={`${x.kind}:${x.id}`} value={`${x.kind}:${x.id}`}>
              {x.label}
            </option>
          ))}
        </select>
      </div>
      <label className="flex flex-wrap items-center gap-2 text-xs">
        <Zap className="size-3.5 text-muted-foreground" />
        <span className="text-muted-foreground">{t("pm.doneWhen.label")}</span>
        <select value={cur} onChange={(e) => setF({ ...f, doneWhen: closers.find((c) => c.key === e.target.value)?.value ?? null })} className={`${input} text-xs`} disabled={!closers.length}>
          <option value="">{closers.length ? t("pm.doneWhen.byHand") : t("pm.doneWhen.linkFirst")}</option>
          {closers.map((c) => (
            <option key={c.key} value={c.key}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={!f.projectId || !f.subject.trim() || save.isPending} onClick={() => save.mutate()}>
          {draft.id ? t("common.save") : t("pm.tab.create")}
        </Button>
        <Button size="sm" variant="outline" onClick={onDone}>
          {t("common.cancel")}
        </Button>
        {err && <span className="text-xs text-destructive">{err}</span>}
      </div>
    </div>
  );
}

// One thing's open tasks (the item sheet, the device view).
export function OpenTasks({ org, links, className }: { org: string; links: Link[]; className?: string }) {
  const a = useQuery({ ...pmTasksQuery(org, { kind: links[0]?.kind, id: links[0]?.id, open: "1" }), enabled: !!links[0] });
  const b = useQuery({ ...pmTasksQuery(org, { kind: links[1]?.kind, id: links[1]?.id, open: "1" }), enabled: !!links[1] });
  const seen = new Set<string>();
  const list = [...(a.data?.tasks ?? []), ...(b.data?.tasks ?? [])].filter((tk) => !seen.has(tk.id) && !!seen.add(tk.id));
  return (
    <section className={className}>
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">{t("pm.device.title", { n: list.length })}</h3>
        <a href={`/${org}/inventory?tab=tasks`} className="text-xs text-primary underline">
          {t("pm.device.all")}
        </a>
      </div>
      {list.length ? (
        <ul className="divide-y rounded-lg border text-sm">
          {list.map((tk) => (
            <li key={tk.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
              <span className="min-w-0">
                <span className="block truncate">{tk.subject}</span>
                <span className="text-xs text-muted-foreground">{[t(`pm.status.${tk.status}`), tk.project?.name, tk.assignee, tk.dueDate ? fmtDate(tk.dueDate) : null].filter(Boolean).join(" · ")}</span>
              </span>
              {tk.refs[0]?.url && (
                <a href={tk.refs[0].url} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 font-mono text-xs text-primary hover:underline">
                  #{tk.refs[0].externalId} <ExternalLink className="size-3" />
                </a>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">{t("pm.device.none")}</p>
      )}
    </section>
  );
}
