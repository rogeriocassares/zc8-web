// D124 step 2: an organization's email domain. Public providers refused; one organization per domain (and none under
// or over it); its addresses pick no plan and get no workspace; verified -> its people join (once: a removal is final).
import { describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { randomBytes } from "node:crypto";

process.env.MAIL_DISABLED = "true";
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("organization email domains", () => {
  test("claim, refuse, sign-up, verify, join once", async () => {
    const pg = new SQL(url!, { max: 1 });
    const tag = randomBytes(3).toString("hex");
    const dom = `zzdom${tag}.example`;
    const org = Bun.randomUUIDv7(), other = Bun.randomUUIDv7();
    for (const [id, slug] of [[org, `zz-dom-${tag}`], [other, `zz-dom2-${tag}`]]) await pg`insert into auth.organization (id, name, slug, created_at) values (${id}, ${"zz " + slug}, ${slug}, now())`;
    const users: string[] = [];
    try {
      const m = await import("../src/login/email-domains");
      const { auth } = await import("../src/lib/auth");
      const { onboarding, createWorkspaceFor } = await import("../src/login/onboarding");
      expect(await m.domainProblem("gmail.com")).toContain("public mail provider");
      expect(await m.domainProblem("not a domain")).toContain("not a valid");

      expect("domain" in (await m.claimDomain(org, `someone@${dom}`, null))).toBe(true); // an address works too
      expect((await m.claimDomain(other, dom, null)).error).toContain("belongs to");
      expect((await m.claimDomain(other, `lab.${dom}`, null)).error).toContain("belongs to"); // under it
      expect(await m.claimOf(`ana@lab.${dom}`)).toMatchObject({ orgId: org, domain: dom, verified: false });
      expect(await m.claimOf(`ana@other-${dom}`)).toBeNull();

      // a sign-up of the domain picks no plan, gets no workspace, and is told whose domain it is
      const password = `pw-${randomBytes(12).toString("hex")}`;
      const r = await auth.api.signUpEmail({ body: { name: "Ana", email: `ana@${dom}`, password, signupPlan: "free" } as never });
      users.push(r.user.id);
      expect((await pg`select signup_plan from auth.user where id = ${r.user.id}`)[0].signup_plan).toBeNull();
      expect(await pg`select 1 from auth.member where user_id = ${r.user.id}`).toHaveLength(0); // no workspace at sign-up
      expect((await onboarding(r.user.id)).domainOrg).toMatchObject({ verified: false });
      // her own personal Free workspace only when she asks -- and only while the organization allows it
      expect((await onboarding(r.user.id)).canCreateWorkspace).toBe(true);
      await pg`update access.org_email_domains set personal_workspaces = false where organization_id = ${org}`;
      expect((await onboarding(r.user.id)).canCreateWorkspace).toBe(false);
      expect(((await createWorkspaceFor({ id: r.user.id, name: "Ana", email: `ana@${dom}` })) as { error?: string }).error).toContain("doesn't allow");
      await pg`update access.org_email_domains set personal_workspaces = true where organization_id = ${org}`;
      expect("slug" in (await createWorkspaceFor({ id: r.user.id, name: "Ana", email: `ana@${dom}` }))).toBe(true);
      const { createOrgForCheckout } = await import("../src/login/onboarding");
      expect("error" in (await createOrgForCheckout(r.user.id, "Ana Corp", undefined))).toBe(true); // nothing beyond it

      // approved but not verified: no join; verified: the confirmed people of the domain join as member
      await pg`update auth.user set email_verified = true where id = ${r.user.id}`;
      expect(await m.joinByDomain(r.user.id)).toBe(false);
      const [claim] = await pg`select id from access.org_email_domains where organization_id = ${org}`;
      expect(await m.verifyClaim(org, claim.id, false, async () => [["something else"]])).toMatchObject({ error: expect.stringContaining("TXT") }); // not the record
      expect(await m.verifyClaim(org, claim.id, true)).toMatchObject({ verified: true, joined: 1 });
      expect((await pg`select role from auth.member where organization_id = ${org} and user_id = ${r.user.id}`)[0]?.role).toBe("member");
      // an admin removes her: she isn't added back at her next sign-in
      await pg`delete from auth.member where organization_id = ${org} and user_id = ${r.user.id}`;
      expect(await m.joinByDomain(r.user.id)).toBe(false);
      expect(await pg`select 1 from auth.member where organization_id = ${org} and user_id = ${r.user.id}`).toHaveLength(0);

      // a pending Enterprise request holds its domain against a second one
      const dom2 = `zzreq${tag}.example`;
      await pg`insert into projects.org_requests (requested_by, name, slug, segment, plan, domain) values (${r.user.id}, 'zz req', ${`zz-req-${tag}`}, 'company', 'enterprise', ${dom2})`;
      expect(await m.domainProblem(dom2)).toContain("already been requested");
      expect(await m.domainProblem(dom2, undefined, true)).toBeNull(); // approving that very request
    } finally {
      for (const id of users) {
        for (const o of await pg`select organization_id from auth.member where user_id = ${id} and role = 'owner'`) {
          await pg`delete from billing.subscription where reference_id = ${o.organization_id}`;
          await pg`delete from auth.organization where id = ${o.organization_id}`;
        }
        await pg`delete from projects.org_requests where requested_by = ${id}`;
        await pg`delete from auth.user where id = ${id}`;
      }
      for (const id of [org, other]) await pg`delete from auth.organization where id = ${id}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
