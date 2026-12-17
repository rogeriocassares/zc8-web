// D124 step 3: a team's leads manage its people -- add members of the org, remove members; leads stay with the org's
// owners/admins; a plain team member manages nothing; customers never join teams.
import { describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { randomBytes } from "node:crypto";

process.env.MAIL_DISABLED = "true";
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("team people", () => {
  test("leads add and remove members; not leads; not customers", async () => {
    const pg = new SQL(url!, { max: 1 });
    const tag = randomBytes(3).toString("hex");
    const org = Bun.randomUUIDv7(), teamId = Bun.randomUUIDv7(), slug = `zz-tp-${tag}`;
    const [lead, plain, other, lead2, cust] = Array.from({ length: 5 }, () => Bun.randomUUIDv7());
    const mail = (id: string) => `zz-tp-${id.slice(-6)}@example.com`;
    const password = `pw-${randomBytes(12).toString("hex")}`;
    const { auth } = await import("../src/lib/auth");
    const { teamPeopleRoutes } = await import("../src/routes/team-people");
    const hash = await (await auth.$context).password.hash(password);
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz team people', ${slug}, now())`;
    await pg`insert into auth.team (id, name, organization_id, created_at) values (${teamId}, 'Racing', ${org}, now())`;
    await pg`insert into projects.projects (id, organization_id, slug, display_name) values (${teamId}, ${org}, 'racing', ${{ en: "Racing", pt: "Racing" }})`;
    for (const [id, role] of [[lead, "member"], [plain, "member"], [other, "member"], [lead2, "member"], [cust, "customer"]] as const) {
      await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${id}, ${id.slice(-4)}, ${mail(id)}, true, now(), now())`;
      await pg`insert into auth.account (id, account_id, provider_id, user_id, password, created_at, updated_at) values (${Bun.randomUUIDv7()}, ${id}, 'credential', ${id}, ${hash}, now(), now())`;
      await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${org}, ${id}, ${role}, now())`;
    }
    for (const [id, role] of [[lead, "lead"], [plain, "member"], [lead2, "lead"]] as const)
      await pg`insert into auth.team_member (id, team_id, user_id, role) values (${Bun.randomUUIDv7()}, ${teamId}, ${id}, ${role})`;
    const cookieOf = async (id: string) => (await auth.api.signInEmail({ body: { email: mail(id), password }, asResponse: true })).headers.getSetCookie().map((x) => x.split(";")[0]).join("; ");
    const call = (cookie: string, method: string, path = "") => teamPeopleRoutes.handle(new Request(`http://localhost/api/orgs/${slug}/teams/racing/people${path}`, { method, headers: { cookie } }));
    try {
      const cl = await cookieOf(lead), cp = await cookieOf(plain);
      const view = (await (await call(cl, "GET")).json()) as { canManage: boolean; candidates: { userId: string }[] };
      expect(view.canManage).toBe(true);
      expect(view.candidates.map((c) => c.userId)).toContain(other);
      expect(view.candidates.map((c) => c.userId)).not.toContain(cust); // customers never join teams
      expect((await call(cl, "PUT", `/${other}`)).status).toBe(200);
      expect((await pg`select role from auth.team_member where team_id = ${teamId} and user_id = ${other}`)[0]?.role).toBe("member");
      expect((await call(cl, "PUT", `/${cust}`)).status).toBe(409);
      expect((await call(cl, "DELETE", `/${lead2}`)).status).toBe(403); // a lead isn't removed by a lead
      expect((await call(cl, "DELETE", `/${other}`)).status).toBe(200);
      // a plain team member sees the team, manages nothing
      expect(((await (await call(cp, "GET")).json()) as { canManage: boolean }).canManage).toBe(false);
      expect((await call(cp, "PUT", `/${other}`)).status).toBe(403);
    } finally {
      await pg`delete from projects.projects where id = ${teamId}`;
      await pg`delete from auth.organization where id = ${org}`;
      for (const id of [lead, plain, other, lead2, cust]) await pg`delete from auth.user where id = ${id}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
