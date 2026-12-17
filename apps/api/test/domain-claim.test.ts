// D118 domain claim: an account of a domain an Enterprise org verified (with "SSO required") opens a session only through
// that org's own provider; its owners and platform admins are exempt. Throwaway rows, deleted afterwards.
import { describe, expect, test } from "bun:test";
import { SQL } from "bun";

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("domain claim", () => {
  test("password / Google refused, the org's SSO allowed, owners exempt", async () => {
    const pg = new SQL(url!, { max: 1 });
    const org = Bun.randomUUIDv7(), u = Bun.randomUUIDv7(), boss = Bun.randomUUIDv7();
    const tag = org.slice(-6);
    const domain = `zz-claim-${tag}.example`;
    const pid = `zz-claim-${tag}`;
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'test claim', ${"zz-claim-" + tag}, now())`;
    await pg`insert into billing.subscription (id, plan, reference_id, status) values (${Bun.randomUUIDv7()}, 'enterprise', ${org}, 'active')`;
    await pg`insert into auth.sso_provider (id, issuer, domain, provider_id, organization_id, domain_verified) values (${Bun.randomUUIDv7()}, 'https://login.example.com', ${domain}, ${pid}, ${org}, true)`;
    await pg`insert into settings.org (organization_id, key, value) values (${org}, 'auth.login', ${JSON.stringify({ password: false, requireSso: true, autoJoin: true })}::jsonb)`;
    for (const [id, email] of [[u, `ana@${domain}`], [boss, `boss@${domain}`]]) await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${id}, 'test', ${email}, true, now(), now())`;
    await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${org}, ${boss}, 'owner', now())`;
    try {
      const { enforceDomainClaim, claimFor } = await import("../src/login/claim");
      const { invalidateLoginPolicy } = await import("../src/login/policy");
      invalidateLoginPolicy(org);
      expect((await claimFor(`x@${domain}`))?.orgId).toBe(org);
      expect(await claimFor("x@unclaimed.example")).toBeNull();
      await expect(enforceDomainClaim(u, "/sign-in/email", undefined)).rejects.toThrow("organization sign-in");
      await expect(enforceDomainClaim(u, "/callback/:id", undefined)).rejects.toThrow(); // Continue with Google
      await expect(enforceDomainClaim(u, "/sso/callback/:providerId", "someone-else")).rejects.toThrow(); // another provider
      await enforceDomainClaim(u, "/sso/callback/:providerId", pid); // the org's own SSO
      await enforceDomainClaim(boss, "/sign-in/email", undefined); // owners keep a way in
    } finally {
      await pg`delete from auth.member where organization_id = ${org}`;
      for (const id of [u, boss]) await pg`delete from auth.user where id = ${id}`;
      await pg`delete from settings.org where organization_id = ${org}`;
      await pg`delete from auth.sso_provider where organization_id = ${org}`;
      await pg`delete from billing.subscription where reference_id = ${org}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
