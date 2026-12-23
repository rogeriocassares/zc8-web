import { API_URL, apiFetch } from "./api";

// Tasks (DECISIONS.md D147; apps/api src/routes/pm.ts): projects and tasks are zc8's, registered on the org's planning
// tools (OpenProject first). Planning fields (assignee, priority, type, dates) come from the tool.
export type PmLinkKind = "device" | "asset" | "sensor" | "item";
export type TaskStatus = "todo" | "doing" | "done";
export const TASK_STATUSES: TaskStatus[] = ["todo", "doing", "done"];
export type DoneWhen = { kind: "device_reporting"; deviceId: string } | { kind: "meter_read"; meterId: string } | null;
export type StatusRef = { id: string; name: string };
export type PmConnection = {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  webUrl: string | null;
  enabled: boolean;
  statusMap: Partial<Record<TaskStatus, StatusRef>>;
  webhook: boolean;
  webhookSeenAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  tasks: number;
  pending: number;
  failed: number;
};
export type PmProject = {
  id: string;
  parentId: string | null;
  name: string;
  code: string | null;
  description: string | null;
  archived: boolean;
  counts: Record<TaskStatus, number>;
  refs: { connectionId: string; externalId: string | null; key: string | null; pending: boolean; lastError: string | null }[];
};
export type PmTask = {
  id: string;
  projectId: string;
  project: { id: string; name: string; code: string | null } | null;
  subject: string;
  description: string | null;
  status: TaskStatus;
  doneWhen: DoneWhen;
  assignee: string | null;
  priority: string | null;
  type: string | null;
  startDate: string | null;
  dueDate: string | null;
  createdAt: string;
  statusAt: string;
  closedAt: string | null;
  links: { kind: PmLinkKind; id: string }[];
  refs: { connectionId: string; connection: string; externalId: string | null; url: string | null; pending: boolean; lastError: string | null }[];
};
export type PmMetrics = { todo: number; doing: number; done: number; total: number; overdue: number; doneByEvents: number; perWeek: { week: string; n: number }[] };

export async function pmCall<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await apiFetch(`${API_URL}${path}`, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? `${res.status}`);
  return data as T;
}

export const pmConnectionsQuery = (org: string) => ({
  queryKey: ["pm", org, "connections"],
  queryFn: () => pmCall<{ canAdmin: boolean; canWrite: boolean; connections: PmConnection[] }>("GET", `/api/orgs/${org}/pm/connections`),
});

export const pmProjectsQuery = (org: string) => ({
  queryKey: ["pm", org, "projects"],
  queryFn: () => pmCall<{ projects: PmProject[] }>("GET", `/api/orgs/${org}/pm/projects`),
});

export const pmTasksQuery = (org: string, f: { project?: string; kind?: PmLinkKind; id?: string; open?: "1" | "0" | "all"; q?: string }) => ({
  queryKey: ["pm", org, "tasks", f],
  queryFn: () => {
    const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]);
    return pmCall<{ tasks: PmTask[] }>("GET", `/api/orgs/${org}/pm/tasks?${q}`);
  },
  staleTime: 15_000,
});

export const pmMetricsQuery = (org: string, project?: string) => ({
  queryKey: ["pm", org, "metrics", project ?? ""],
  queryFn: () => pmCall<PmMetrics>("GET", `/api/orgs/${org}/pm/metrics${project ? `?project=${project}` : ""}`),
  staleTime: 15_000,
});

export const pmOpenCountsQuery = (org: string, kind: PmLinkKind) => ({
  queryKey: ["pm", org, "open-counts", kind],
  queryFn: () => pmCall<{ counts: Record<string, number> }>("GET", `/api/orgs/${org}/pm/open-counts?kind=${kind}`),
  staleTime: 60_000,
});
