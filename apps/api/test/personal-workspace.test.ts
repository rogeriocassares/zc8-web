// D118: a new account's personal workspace -- a free org it owns, marked personal. Throwaway user, deleted afterwards.
import { describe, expect, test } from "bun:test";
import { SQL } from "bun";

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("personal workspace", () => {
  test("a free org the person owns, marked personal", async () => {
    const pg = new SQL(url!, { max: 1 });
    const u = Bun.randomUUIDv7();
    const email = `zz-ws-${u.slice(-8)}@example.com`;
    await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${u}, 'Ana Souza', ${email}, true, now(), now())`;
    let orgId: string | undefined;
    try {
      const { createPersonalWorkspace } = await import("../src/login/workspace");
      const ws = await createPersonalWorkspace({ id: u, name: "Ana Souza", email });
      if (!ws) return; // licensed mode or turned off on this database
      orgId = ws.id;
      expect(ws.slug).toStartWith(`zz-ws-${u.slice(-8)}`);
      const [o] = await pg`select name, metadata from auth.organization where id = ${ws.id}`;
      expect([o.name, JSON.parse(o.metadata).personal]).toEqual(["Ana Souza", true]);
      const [m] = await pg`select role from auth.member where organization_id = ${ws.id} and user_id = ${u}`;
      expect(m.role).toBe("owner");
      const [s] = await pg`select plan from billing.subscription where reference_id = ${ws.id}`;
      expect(s.plan).toBe("free");
      const { ownerCapReached } = await import("../src/billing/limits");
      expect(await ownerCapReached(u, "free")).toContain("owns 1"); // it is the person's one free org
    } finally {
      if (orgId) {
        await pg`delete from billing.subscription where reference_id = ${orgId}`;
        await pg`delete from projects.org_apps where organization_id = ${orgId}`;
        await pg`delete from auth.member where organization_id = ${orgId}`;
        await pg`delete from auth.organization where id = ${orgId}`;
      }
      await pg`delete from auth.user where id = ${u}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
