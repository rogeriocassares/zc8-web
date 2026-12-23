// D147: zc8's tasks registered on a planning tool. The tool is an in-memory stand-in for OpenProject (same provider
// interface): a project and a task made in zc8 are created there with zc8's block; the tool's newer edit comes back
// (and an echo of zc8's own push changes nothing); zc8's newer edit goes over a stale tool version; a task deleted there
// keeps living in zc8; an import adopts the tool's projects and tasks with their statuses; metrics count them.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";

const url = process.env.DATABASE_URL;

type WP = { id: string; project: string; subject: string; description: string; status: "todo" | "doing" | "done"; version: number; updatedAt: Date; createdAt: Date };
class FakeTool {
  projects: { externalId: string; key: string; name: string; parentExternalId: string | null }[] = [];
  wps = new Map<string, WP>();
  seq = 100;
  remote(w: WP) {
    return { externalId: w.id, projectExternalId: w.project, subject: w.subject, description: w.description.replace(/\n*-{3,}[ \t]*\n+\*\*zc8\*\*[\s\S]*$/, "").trimEnd(), status: w.status, version: w.version, updatedAt: w.updatedAt, createdAt: w.createdAt, planning: { assignee: "Ana", priority: null, type: "Task", startDate: null, dueDate: null } };
  }
  edit(id: string, f: Partial<WP>, at = new Date(Date.now() + 1000)) {
    const w = this.wps.get(id)!;
    Object.assign(w, f, { version: w.version + 1, updatedAt: at });
  }
}
const tool = new FakeTool();

describe.skipIf(!url)("tasks are zc8's, registered on a planning tool (D147)", () => {
  test("push, the tool's edits, newest wins, deletion there, import, metrics", async () => {
    const pg = new SQL(url!, { max: 1 });
    const org = Bun.randomUUIDv7(), user = Bun.randomUUIDv7();
    const slug = `zz-pm-${org.slice(-6)}`;
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz pm', ${slug}, now())`;
    await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${user}, 'A', ${`${slug}@example.com`}, true, now(), now())`;
    try {
      const orgAdmin = await import("../src/access/org-admin");
      const ctx = { org: { id: org, name: "zz", slug }, userId: user, userName: "A", role: "owner", isPlatformAdmin: false };
      mock.module("../src/access/org-admin", () => ({ ...orgAdmin, requireOrgAdmin: async () => ctx, requireOrgMember: async () => ctx }));
      const real = await import("../src/pm/openproject");
      const { StaleVersion, RemoteGone } = await import("../src/pm/provider");
      mock.module("../src/pm/openproject", () => ({
        ...real,
        OpenProjectProvider: class {
          async whoAmI() {
            return { name: "fake", login: "fake" };
          }
          async defaultStatusMap() {
            return { todo: { id: "1", name: "New" }, doing: { id: "7", name: "In progress" }, done: { id: "12", name: "Closed" } };
          }
          async projects() {
            return tool.projects;
          }
          async createProject(p: { name: string; key: string; parentExternalId: string | null }) {
            const made = { externalId: String(tool.seq++), key: p.key, name: p.name, parentExternalId: p.parentExternalId };
            tool.projects.push(made);
            return made;
          }
          async createTask(t: { subject: string; description: string; status: WP["status"]; projectExternalId: string }) {
            const w: WP = { id: String(tool.seq++), project: t.projectExternalId, subject: t.subject, description: t.description, status: t.status, version: 1, updatedAt: new Date(), createdAt: new Date() };
            tool.wps.set(w.id, w);
            return tool.remote(w);
          }
          async updateTask(id: string, version: number, t: { subject: string; description: string; status: WP["status"]; projectExternalId: string }) {
            const w = tool.wps.get(id);
            if (!w) throw new RemoteGone("gone");
            if (w.version !== version) throw new StaleVersion("stale");
            Object.assign(w, { subject: t.subject, description: t.description, status: t.status, project: t.projectExternalId, version: w.version + 1, updatedAt: new Date() });
            return tool.remote(w);
          }
          async deleteTask(id: string) {
            tool.wps.delete(id);
          }
          async task(id: string) {
            const w = tool.wps.get(id);
            return w ? tool.remote(w) : null;
          }
          async changedSince() {
            return [...tool.wps.values()].map((w) => tool.remote(w));
          }
          async taskIds() {
            return new Set(tool.wps.keys());
          }
          url(id: string) {
            return `http://fake/work_packages/${id}`;
          }
        },
      }));
      const { pmRoutes } = await import("../src/routes/pm");
      const engine = await import("../src/pm/engine");
      const { encryptSecret } = await import("../src/lib/secrets");
      const call = async (method: string, path: string, body?: unknown) => {
        const r = await pmRoutes.handle(new Request(`http://localhost/api/orgs/${slug}/pm${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
        return { status: r.status, body: (await r.json()) as Record<string, any> };
      };
      const statusMap = { todo: { id: "1", name: "New" }, doing: { id: "7", name: "In progress" }, done: { id: "12", name: "Closed" } };
      const [conn] = await pg`insert into pm.connections (organization_id, name, base_url, api_token_enc, status_map) values (${org}, 'fake OP', 'http://fake', ${encryptSecret("x")}, ${statusMap}) returning *`;
      const loadConn = async () => {
        const { ownerDb } = await import("../src/db/client");
        const { pmConnections } = await import("../src/db/pm/schema");
        const { eq } = await import("drizzle-orm");
        return (await ownerDb.select().from(pmConnections).where(eq(pmConnections.id, conn.id)))[0]!;
      };

      // a project tree and a task made in zc8 -> created in the tool, with zc8's block
      const parent = await call("POST", "/projects", { name: "Campus", code: "CAMPUS" });
      expect(parent.status).toBe(200);
      const energy = await call("POST", "/projects", { name: "Energy Center", parentId: parent.body.id });
      const made = await call("POST", "/tasks", { projectId: energy.body.id, subject: "Install meter G", description: "Bloco G panel" });
      expect(made.status).toBe(200);
      const taskId = made.body.id as string;
      await engine.idle();
      await engine.pushConnection(await loadConn());
      expect(tool.wps.size).toBe(1);
      const energyExt = tool.projects.find((p) => p.name === "Energy Center")!;
      expect(energyExt.parentExternalId).toBe(tool.projects.find((p) => p.name === "Campus")!.externalId);
      const [wp] = [...tool.wps.values()];
      expect(wp!.project).toBe(energyExt.externalId);
      expect(wp!.description).toContain("**zc8**");
      expect(wp!.description).toContain(taskId);

      // the tool closes it (newer): zc8 follows, the planning fields come along
      tool.edit(wp!.id, { status: "done" });
      await engine.applyRemote(await loadConn(), tool.remote(wp!), "tool");
      let t = (await call("GET", `/tasks?task=${taskId}&open=all`)).body.tasks[0];
      expect(t.status).toBe("done");
      expect(t.assignee).toBe("Ana");
      expect(t.description).toBe("Bloco G panel");
      // an echo (same version) changes nothing
      await pg`update pm.tasks set status = 'doing' where id = ${taskId}`;
      await engine.applyRemote(await loadConn(), tool.remote(wp!), "tool");
      expect((await pg`select status from pm.tasks where id = ${taskId}`)[0].status).toBe("doing");
      await pg`update pm.tasks set status = 'done' where id = ${taskId}`;

      // zc8 reopens it while the tool's copy is stale (edited there, but older than zc8's change): zc8's goes over
      tool.edit(wp!.id, { subject: "renamed there" }, new Date(Date.now() - 60_000));
      const re = await call("PATCH", `/tasks/${taskId}`, { status: "doing" });
      expect(re.body.status).toBe("doing");
      await engine.idle();
      await engine.pushConnection(await loadConn());
      expect(tool.wps.get(wp!.id)!.status).toBe("doing");
      expect(tool.wps.get(wp!.id)!.subject).toBe("Install meter G");

      // deleted in the tool: the reference goes, the task stays in zc8
      tool.wps.delete(wp!.id);
      await engine.reconcile(await loadConn());
      expect((await pg`select count(*)::int as n from pm.task_refs where task_id = ${taskId}`)[0].n).toBe(0);
      expect((await pg`select count(*)::int as n from pm.tasks where id = ${taskId}`)[0].n).toBe(1);

      // a task made in the tool, in a zc8 project: adopted
      tool.wps.set("900", { id: "900", project: energyExt.externalId, subject: "Made in the tool", description: "zc8:device:00000000-0000-0000-0000-000000000000", status: "doing", version: 3, updatedAt: new Date(), createdAt: new Date() });
      await engine.reconcile(await loadConn());
      const adopted = await pg`select status from pm.tasks where organization_id = ${org} and subject = 'Made in the tool'`;
      expect(adopted[0]?.status).toBe("doing");

      // import: the tool's own project with closed work comes in once
      tool.projects.push({ externalId: "500", key: "aqua", name: "Aqua Center", parentExternalId: null });
      tool.wps.set("501", { id: "501", project: "500", subject: "Level sensor U", description: "", status: "done", version: 2, updatedAt: new Date(), createdAt: new Date() });
      await engine.idle();
      const imp = await call("POST", `/connections/${conn.id}/import`);
      expect(imp.body).toEqual({ projects: 1, tasks: 1 });
      expect((await call("POST", `/connections/${conn.id}/import`)).body).toEqual({ projects: 0, tasks: 0 });

      const m = (await call("GET", "/metrics")).body;
      expect(m.total).toBe(3);
      expect(m.done).toBe(1);
      expect(m.doing).toBe(2);
      const tree = (await call("GET", "/projects")).body.projects as { name: string; counts: Record<string, number> }[];
      expect(tree.find((p) => p.name === "Aqua Center")!.counts.done).toBe(1);

      // a webhook with a wrong token is a 404
      const hook = await pmRoutes.handle(new Request(`http://localhost/api/pm/webhook/${conn.id}/${"0".repeat(48)}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
      expect(hook.status).toBe(404);
    } finally {
      await (await import("../src/pm/engine")).idle();
      await pg`delete from pm.tasks where organization_id = ${org}`;
      await pg`delete from pm.projects where organization_id = ${org} and parent_id is not null`;
      await pg`delete from pm.projects where organization_id = ${org}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg`delete from auth.user where id = ${user}`;
      await pg.close();
    }
  }, 60_000);
});
