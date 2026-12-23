// OpenProject API v3 client (DECISIONS.md D63, D147: the provider zc8 pushes its tasks to): HAL+JSON under {baseUrl}/api/v3, authenticated by
// a user's API token (Basic, user "apikey" -- OpenProject's documented form). What zc8 can see and
// do is that user's rights in OpenProject; give it a dedicated account with the projects it needs.
import type { LinkKind, StatusMap, TaskStatus } from "../db/pm/schema";
import type { PmProvider, PushTask, RemoteTask } from "./provider";
import { RemoteGone, StaleVersion } from "./provider";

export type OpConn = { baseUrl: string; token: string };
type Link = { href?: string | null; title?: string };
type Hal = { _links?: Record<string, Link | Link[] | undefined>; _embedded?: { elements?: unknown[] }; total?: number; count?: number } & Record<string, unknown>;

export class OpError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

const root = (baseUrl: string) => baseUrl.replace(/\/+$/, "").replace(/\/api\/v3$/, "");

export async function op<T = Hal>(c: OpConn, path: string, init: { method?: string; body?: unknown; query?: Record<string, string> } = {}): Promise<T> {
  const url = new URL(`${root(c.baseUrl)}/api/v3${path}`);
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Basic ${Buffer.from(`apikey:${c.token}`).toString("base64")}`,
        Accept: "application/hal+json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new OpError(`OpenProject unreachable at ${url.host}: ${(err as Error).message}`);
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON (a proxy's error page) */
  }
  if (!res.ok) {
    const msg = (data as { message?: string } | null)?.message ?? (text.slice(0, 160) || res.statusText);
    throw new OpError(`OpenProject ${res.status} on ${init.method ?? "GET"} ${path.split("?")[0]}: ${msg}`, res.status);
  }
  return data as T;
}

// Every element of a collection, page by page (OpenProject's offset is the page number, from 1).
export async function opAll(c: OpConn, path: string, query: Record<string, string> = {}, max = 20_000): Promise<Hal[]> {
  const out: Hal[] = [];
  for (let page = 1; out.length < max; page++) {
    const r = await op(c, path, { query: { ...query, pageSize: "100", offset: String(page) } });
    const els = (r._embedded?.elements ?? []) as Hal[];
    out.push(...els);
    if (!els.length || out.length >= (r.total ?? 0)) break;
  }
  return out;
}

const link = (h: Hal, name: string) => h._links?.[name] as Link | undefined;
export const linkTitle = (h: Hal, name: string) => link(h, name)?.title ?? null;
export const linkId = (h: Hal, name: string) => {
  const m = /\/(\d+)$/.exec(link(h, name)?.href ?? "");
  return m ? Number(m[1]) : null;
};
export const linkHref = (h: Hal, name: string) => link(h, name)?.href ?? null;

// Long text fields come as { format, raw, html }; plain ones as strings.
export const rawText = (v: unknown): string => (typeof v === "string" ? v : v && typeof v === "object" && typeof (v as { raw?: unknown }).raw === "string" ? (v as { raw: string }).raw : "");

// zc8's block at the end of a pushed description: a separator, the link to the task in zc8, the link tokens. What the
// tool sends back is read without it (the links are zc8's, never taken from the tool).
export const ZC8_BLOCK = "**zc8**";
const BLOCK_RE = /\n*-{3,}[ \t]*\n+\*\*zc8\*\*[\s\S]*$/;
export const withoutBlock = (text: string) => text.replace(BLOCK_RE, "").trimEnd();
export const withBlock = (text: string, taskUrl: string, links: { kind: LinkKind; id: string }[]) =>
  [text.trimEnd(), "", "---", `${ZC8_BLOCK} · [${taskUrl}](${taskUrl})`, ...links.map((l) => linkToken(l.kind, l.id))].join("\n").trim();

// zc8 links in a text: "zc8:device:{uuid}" (asset / sensor / item; "space" = a place, an asset) -- the D63 form, read
// when tasks are imported from OpenProject.
const LINK_RE = /zc8:(device|asset|sensor|space|item):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
export function linksIn(...texts: string[]): { kind: LinkKind; id: string }[] {
  const seen = new Map<string, { kind: LinkKind; id: string }>();
  for (const t of texts)
    for (const m of t.matchAll(LINK_RE)) {
      const kind = (m[1]!.toLowerCase() === "space" ? "asset" : m[1]!.toLowerCase()) as LinkKind;
      seen.set(`${kind}:${m[2]!.toLowerCase()}`, { kind, id: m[2]!.toLowerCase() });
    }
  return [...seen.values()];
}
export const linkToken = (kind: LinkKind, id: string) => `zc8:${kind}:${id.toLowerCase()}`;

export const wpUrl = (baseUrl: string, id: number | string) => `${root(baseUrl)}/work_packages/${id}`;

// ── the D147 provider ────────────────────────────────────────────────────────────────────────────────────────────
// OpenProject's identifier rule: lowercase letters, digits, "-" and "_", starting with a letter, at most 100.
export const projectKey = (s: string) =>
  (s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z]+/, "").replace(/-+$/, "") || "zc8").slice(0, 90);

const statusCache = new Map<string, { at: number; byId: Map<string, { name: string; closed: boolean; isDefault: boolean }> }>();

export class OpenProjectProvider implements PmProvider {
  constructor(
    private c: OpConn,
    private map: StatusMap,
    private typeId: string | null,
    private webUrl: string | null = null,
  ) {}

  async whoAmI() {
    const me = await op(this.c, "/users/me");
    return { name: String(me.name ?? me.login ?? "?"), login: String(me.login ?? "") };
  }

  private async statuses() {
    const key = root(this.c.baseUrl);
    const hit = statusCache.get(key);
    if (hit && Date.now() - hit.at < 10 * 60_000) return hit.byId;
    const byId = new Map((await opAll(this.c, "/statuses")).map((s) => [String(s.id), { name: String(s.name), closed: s.isClosed === true, isDefault: s.isDefault === true }]));
    statusCache.set(key, { at: Date.now(), byId });
    return byId;
  }

  async defaultStatusMap() {
    const all = [...(await this.statuses()).entries()].map(([id, s]) => ({ id, ...s }));
    const pick = (f: (s: (typeof all)[number]) => boolean) => all.find(f);
    const todo = pick((s) => s.name === "New") ?? pick((s) => s.isDefault) ?? all[0]!;
    const doing = pick((s) => s.name === "In progress") ?? pick((s) => /progress/i.test(s.name)) ?? todo;
    const done = pick((s) => s.name === "Closed") ?? pick((s) => s.closed) ?? all[all.length - 1]!;
    return { todo: { id: todo.id, name: todo.name }, doing: { id: doing.id, name: doing.name }, done: { id: done.id, name: done.name } };
  }

  private async statusOf(statusId: number | null): Promise<TaskStatus> {
    const id = statusId === null ? "" : String(statusId);
    if (this.map.done?.id === id) return "done";
    if (this.map.doing?.id === id) return "doing";
    if (this.map.todo?.id === id) return "todo";
    return (await this.statuses()).get(id)?.closed ? "done" : "todo";
  }

  private async remote(w: Hal): Promise<RemoteTask> {
    const pid = linkId(w, "project");
    return {
      externalId: String(w.id),
      projectExternalId: pid === null ? null : String(pid),
      subject: String(w.subject ?? ""),
      description: withoutBlock(rawText(w.description)),
      status: await this.statusOf(linkId(w, "status")),
      version: Number(w.lockVersion ?? 0),
      updatedAt: new Date(String(w.updatedAt)),
      createdAt: new Date(String(w.createdAt ?? w.updatedAt)),
      planning: {
        assignee: linkTitle(w, "assignee"),
        priority: linkTitle(w, "priority"),
        type: linkTitle(w, "type"),
        startDate: (w.startDate as string | null) ?? null,
        dueDate: (w.dueDate as string | null) ?? null,
      },
    };
  }

  async projects() {
    return (await opAll(this.c, "/projects")).map((p) => {
      const parent = linkId(p, "parent");
      return { externalId: String(p.id), key: String(p.identifier), name: String(p.name), parentExternalId: parent === null ? null : String(parent) };
    });
  }

  async createProject(p: { name: string; key: string; description: string | null; parentExternalId: string | null }) {
    const body = (key: string) => ({
      identifier: key,
      name: p.name,
      ...(p.description ? { description: { raw: p.description } } : {}),
      ...(p.parentExternalId ? { _links: { parent: { href: `/api/v3/projects/${p.parentExternalId}` } } } : {}),
    });
    let r: Hal;
    try {
      r = await op(this.c, "/projects", { method: "POST", body: body(p.key) });
    } catch (err) {
      // the identifier is taken (another project, or one made by hand): a suffix
      if (!(err instanceof OpError) || err.status !== 422) throw err;
      r = await op(this.c, "/projects", { method: "POST", body: body(`${p.key.slice(0, 84)}-${Date.now().toString(36).slice(-5)}`) });
    }
    return { externalId: String(r.id), key: String(r.identifier), name: String(r.name), parentExternalId: p.parentExternalId };
  }

  private statusLink(s: TaskStatus) {
    const id = this.map[s]?.id;
    return id ? { status: { href: `/api/v3/statuses/${id}` } } : {};
  }

  async createTask(t: PushTask) {
    let w = await op(this.c, `/projects/${t.projectExternalId}/work_packages`, {
      method: "POST",
      body: { subject: t.subject, description: { format: "markdown", raw: t.description }, ...(this.typeId ? { _links: { type: { href: `/api/v3/types/${this.typeId}` } } } : {}) },
    });
    // a new work package starts in the project's default status: move it when zc8's differs
    if ((await this.statusOf(linkId(w, "status"))) !== t.status && this.map[t.status])
      w = await op(this.c, `/work_packages/${w.id}`, { method: "PATCH", body: { lockVersion: w.lockVersion, _links: this.statusLink(t.status) } });
    return this.remote(w);
  }

  async updateTask(externalId: string, version: number, t: PushTask) {
    try {
      const w = await op(this.c, `/work_packages/${externalId}`, {
        method: "PATCH",
        body: { lockVersion: version, subject: t.subject, description: { format: "markdown", raw: t.description }, _links: { ...this.statusLink(t.status), project: { href: `/api/v3/projects/${t.projectExternalId}` } } },
      });
      return this.remote(w);
    } catch (err) {
      if (err instanceof OpError && err.status === 409) throw new StaleVersion(err.message);
      if (err instanceof OpError && err.status === 404) throw new RemoteGone(err.message);
      throw err;
    }
  }

  async deleteTask(externalId: string) {
    try {
      await op(this.c, `/work_packages/${externalId}`, { method: "DELETE" });
    } catch (err) {
      if (!(err instanceof OpError && err.status === 404)) throw err;
    }
  }

  async task(externalId: string) {
    try {
      return await this.remote(await op(this.c, `/work_packages/${externalId}`));
    } catch (err) {
      if (err instanceof OpError && err.status === 404) return null;
      throw err;
    }
  }

  async changedSince(since: string | null) {
    const filters: object[] = [{ status: { operator: "*", values: [] } }];
    if (since) filters.push({ updatedAt: { operator: "<>d", values: [since, ""] } });
    const els = await opAll(this.c, "/work_packages", { filters: JSON.stringify(filters), sortBy: JSON.stringify([["updatedAt", "asc"]]) });
    return Promise.all(els.map((w) => this.remote(w)));
  }

  async taskIds(projectExternalIds: string[]) {
    if (!projectExternalIds.length) return new Set<string>();
    const els = await opAll(this.c, "/work_packages", {
      filters: JSON.stringify([{ status: { operator: "*", values: [] } }, { project: { operator: "=", values: projectExternalIds } }]),
      select: "total,elements/id",
    });
    return new Set(els.map((w) => String(w.id)));
  }

  url(externalId: string) {
    return wpUrl(this.webUrl || this.c.baseUrl, externalId);
  }
}
