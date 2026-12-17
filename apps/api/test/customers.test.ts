// D124 step 4: an Enterprise organization's customers. Only Enterprise; never an address of the org's own domain; they
// see only the apps opened to customers (EV), no teams, no member-only routes; a domain claimed later ends them.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";
import { randomBytes } from "node:crypto";

process.env.MAIL_DISABLED = "true";
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("customers", () => {
  test("enterprise only, other domains, only the opened apps", async () => {
    const pg = new SQL(url!, { max: 1 });
    const tag = randomBytes(3).toString("hex");
    const ent = Bun.randomUUIDv7(), free = Bun.randomUUIDv7();
    const [admin, ana] = [Bun.randomUUIDv7(), Bun.randomUUIDv7()];
    const own = `zzown${tag}.example`, anaDom = `zzana${tag}.example`;
    const password = `pw-${randomBytes(12).toString("hex")}`;
    const { auth } = await import("../src/lib/auth");
    // requireOrgAdmin answers for this test's two orgs as their owner (other test files mock this module too)
    const orgAdmin = await import("../src/access/org-admin");
    const orgsBySlug = { [`zz-ent-${tag}`]: ent, [`zz-free-${tag}`]: free } as Record<string, string>;
    mock.module("../src/access/org-admin", () => ({
      ...orgAdmin,
      requireOrgAdmin: async (_r: Request, _s: unknown, slug: string) => ({ org: { id: orgsBySlug[slug]!, name: slug, slug }, userId: admin, isPlatformAdmin: false }),
    }));
    const { customerRoutes } = await import("../src/routes/customers");
    const { getMeContext } = await import("../src/access/apps");
    const { requireOrgMember } = await import("../src/access/org-admin");
    const { claimDomain } = await import("../src/login/email-domains");
    const hash = await (await auth.$context).password.hash(password);
    for (const [id, slug, plan] of [[ent, `zz-ent-${tag}`, "enterprise"], [free, `zz-free-${tag}`, "free"]] as const) {
      await pg`insert into auth.organization (id, name, slug, created_at) values (${id}, ${slug}, ${slug}, now())`;
      await pg`insert into billing.subscription (id, plan, reference_id, status) values (${Bun.randomUUIDv7()}, ${plan}, ${id}, 'active')`;
    }
    await pg`insert into projects.org_apps (organization_id, app_slug, config) values (${ent}, 'ev', '{}'::jsonb), (${ent}, 'devices', '{}'::jsonb)`;
    for (const [id, email] of [[admin, `boss@${own}`], [ana, `ana@${anaDom}`]] as const) {
      await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${id}, 'T', ${email}, true, now(), now())`;
      await pg`insert into auth.account (id, account_id, provider_id, user_id, password, created_at, updated_at) values (${Bun.randomUUIDv7()}, ${id}, 'credential', ${id}, ${hash}, now(), now())`;
    }
    for (const o of [ent, free]) await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${o}, ${admin}, 'owner', now())`;
    await pg`insert into access.org_email_domains (organization_id, domain, verification_token) values (${ent}, ${own}, 'x')`;
    const cookie = (await auth.api.signInEmail({ body: { email: `boss@${own}`, password }, asResponse: true })).headers.getSetCookie().map((x) => x.split(";")[0]).join("; ");
    const add = (slug: string, email: string) => customerRoutes.handle(new Request(`http://localhost/api/orgs/${slug}/customers`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ email }) }));
    try {
      expect((await add(`zz-free-${tag}`, `ana@${anaDom}`)).status).toBe(402); // not on Free
      expect((await add(`zz-ent-${tag}`, `joe@${own}`)).status).toBe(409); // the org's own domain
      expect(await (await add(`zz-ent-${tag}`, `ana@${anaDom}`)).json()).toMatchObject({ added: true });
      expect(await (await add(`zz-ent-${tag}`, `new@${anaDom}`)).json()).toMatchObject({ invited: true });

      // what Ana sees: nothing until EV is opened to customers, then EV only -- no teams
      let mine = (await getMeContext(ana))!.orgs.find((o) => o.id === ent)!;
      expect(mine.apps).toEqual([]);
      await pg`update projects.org_apps set config = '{"customers": true}'::jsonb where organization_id = ${ent} and app_slug = 'ev'`;
      await pg`update projects.org_apps set config = '{"customers": true, "audience": "org"}'::jsonb where organization_id = ${ent} and app_slug = 'devices'`; // not a customer app
      mine = (await getMeContext(ana))!.orgs.find((o) => o.id === ent)!;
      expect(mine.apps).toEqual(["ev"]);
      expect(mine.teams).toEqual([]);
      // member-only routes don't open for her
      const anaCookie = (await auth.api.signInEmail({ body: { email: `ana@${anaDom}`, password }, asResponse: true })).headers.getSetCookie().map((x) => x.split(";")[0]).join("; ");
      const set: { status?: number | string } = {};
      expect("error" in (await requireOrgMember(new Request("http://x/", { headers: { cookie: anaCookie } }), set, `zz-ent-${tag}`))).toBe(true);

      // the org later claims Ana's domain: she stops being a customer
      await claimDomain(ent, anaDom, null);
      expect(await pg`select 1 from auth.member where organization_id = ${ent} and user_id = ${ana}`).toHaveLength(0);
    } finally {
      for (const o of [ent, free]) {
        await pg`delete from billing.subscription where reference_id = ${o}`;
        await pg`delete from auth.organization where id = ${o}`;
      }
      for (const id of [admin, ana]) await pg`delete from auth.user where id = ${id}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
