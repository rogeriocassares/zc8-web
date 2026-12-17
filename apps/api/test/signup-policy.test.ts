// D120: who may create an account (auth.signup). Settings overridden in this test only; an invitation, a verified
// auto-join domain and a listed domain let people in. Throwaway rows, deleted afterwards.
import { describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("sign-up policy", () => {
  test("open / domains / closed", async () => {
    const values: Record<string, string> = { "auth.signup": "closed", "auth.signupDomains": "partner.example\nother.example" };
    const store = await import("../src/settings/store");
    mock.module("../src/settings/store", () => ({ ...store, setting: (k: string) => (k in values ? values[k] : store.setting(k)) }));
    const { signupRefused, signupMode } = await import("../src/login/signup");
    const pg = new SQL(url!, { max: 1 });
    const [admin] = await pg`select id from auth.user where role = 'admin' limit 1`;
    const [org] = await pg`select id from auth.organization limit 1`;
    if (!admin || !org) return void (await pg.close({ timeout: 1 })); // a database without a platform admin is in first-run mode
    const tag = Bun.randomUUIDv7().slice(-6);
    const invited = `zz-inv-${tag}@example.com`;
    const invId = Bun.randomUUIDv7();
    await pg`insert into auth.invitation (id, organization_id, email, role, status, expires_at, inviter_id, created_at) values (${invId}, ${org.id}, ${invited}, 'member', 'pending', now() + interval '1 day', ${admin.id}, now())`;
    try {
      expect(signupMode()).toBe("closed");
      expect(await signupRefused(`zz-${tag}@nowhere.example`, "/sign-up/email")).toContain("invitation");
      expect(await signupRefused(invited, "/sign-up/email")).toBeNull();
      expect(await signupRefused(`zz-${tag}@nowhere.example`, "/admin/create-user")).toBeNull();
      values["auth.signup"] = "domains";
      expect(await signupRefused(`a@partner.example`, "/sign-up/email")).toBeNull();
      expect(await signupRefused(`a@dept.other.example`, "/sign-up/email")).toBeNull();
      expect(await signupRefused(`a@nowhere.example`, "/sign-up/email")).toContain("listed");
      values["auth.signup"] = "open";
      expect(await signupRefused(`a@nowhere.example`, "/sign-up/email")).toBeNull();
    } finally {
      await pg`delete from auth.invitation where id = ${invId}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
