// D122: the platform admin's powers need a second factor. Through Better Auth's real handler: an admin without 2FA
// is "enroll"; turning it on proves it; a password sign-in then stops at the code; an old proof needs a step-up; the
// most dangerous actions need a recent one; wrong step-up codes lock; impersonation is gone. Throwaway rows, deleted.
import { describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { randomBytes } from "node:crypto";

process.env.MAIL_DISABLED = "true";
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("platform admin second factor", () => {
  test("enroll, sign-in code, step-up, fresh actions, lock, no impersonation", async () => {
    const pg = new SQL(url!, { max: 1 });
    const u = Bun.randomUUIDv7();
    const email = `zz-2fa-${u.slice(-6)}@example.com`;
    const password = `pw-${randomBytes(12).toString("hex")}`;
    await pg`insert into auth.user (id, name, email, email_verified, role, created_at, updated_at) values (${u}, 'Root', ${email}, true, 'admin', now(), now())`;
    const { auth } = await import("../src/lib/auth");
    const { webUrl, appUrl } = await import("../src/lib/public-url");
    const { adminAccess } = await import("../src/access/platform-admin");
    const { requirePlatformAdmin } = await import("../src/routes/platform");
    const { getMeContext } = await import("../src/access/apps");
    const ctx = await auth.$context;
    await pg`insert into auth.account (id, account_id, provider_id, user_id, password, created_at, updated_at) values (${Bun.randomUUIDv7()}, ${u}, 'credential', ${u}, ${await ctx.password.hash(password)}, now(), now())`;
    const base = `${appUrl().replace(/\/$/, "")}/api/auth`;
    const cookiesOf = (r: Response) => (r.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]!).filter((c) => !c.endsWith("="));
    const jar = new Map<string, string>();
    const keep = (r: Response) => {
      for (const c of cookiesOf(r)) jar.set(c.slice(0, c.indexOf("=")), c);
      for (const c of r.headers.getSetCookie?.() ?? []) if (/=;|Max-Age=0/i.test(c)) jar.delete(c.slice(0, c.indexOf("=")));
      return r;
    };
    const headers = () => new Headers({ cookie: [...jar.values()].join("; "), origin: webUrl(), "content-type": "application/json", "user-agent": "zz-test/1.0" });
    const post = async (path: string, body: unknown) => keep(await auth.handler(new Request(`${base}${path}`, { method: "POST", headers: headers(), body: JSON.stringify(body) })));
    const session = () => auth.api.getSession({ headers: headers() });
    const code = async () => {
      const [row] = await pg`select secret from auth.two_factor where user_id = ${u}`;
      const { symmetricDecrypt } = await import("better-auth/crypto");
      const secret = await symmetricDecrypt({ key: ctx.secretConfig as never, data: row.secret });
      return (await (auth.api as never as { generateTOTP: (a: unknown) => Promise<{ code: string }> }).generateTOTP({ body: { secret } })).code;
    };
    try {
      // no 2FA yet: an ordinary user who is asked to set it up
      expect((await post("/sign-in/email", { email, password })).status).toBe(200);
      expect(adminAccess((await session()) as never)).toBe("enroll");
      const set: { status?: number | string } = {};
      const refused = await requirePlatformAdmin(new Request("http://x/", { headers: headers() }), set);
      expect(set.status).toBe(403);
      expect((refused as { code?: string }).code).toBe("ADMIN_ENROLL_REQUIRED");
      expect((await getMeContext(u, "enroll"))?.user).toMatchObject({ platformRole: "user", adminPending: "enroll" });

      // turn it on: the code that confirms it is the session's proof
      const en = await post("/two-factor/enable", { password });
      expect(en.status).toBe(200);
      expect(((await en.json()) as { backupCodes: string[] }).backupCodes.length).toBeGreaterThan(0);
      expect((await post("/two-factor/verify-totp", { code: await code() })).status).toBe(200);
      expect(adminAccess((await session()) as never)).toBe("ok");
      expect(await pg`select 1 from auth.admin_devices where user_id = ${u}`).toHaveLength(1);
      expect((await getMeContext(u, "ok"))?.user.platformRole).toBe("admin");

      // a password sign-in now stops at the code
      jar.clear();
      const si = await post("/sign-in/email", { email, password });
      expect(((await si.json()) as { twoFactorRedirect?: boolean }).twoFactorRedirect).toBe(true);
      expect(await session()).toBeNull();
      expect((await post("/two-factor/verify-totp", { code: await code() })).status).toBe(200);
      expect(adminAccess((await session()) as never)).toBe("ok");

      // proved 20 min ago: admin, but not for the dangerous actions
      await pg`update auth.session set second_factor_at = now() - interval '20 minutes' where user_id = ${u}`;
      const s2: { status?: number | string } = {};
      expect("error" in (await requirePlatformAdmin(new Request("http://x/", { headers: headers() }), s2))).toBe(false);
      const fresh = await requirePlatformAdmin(new Request("http://x/", { headers: headers() }), s2, { fresh: true });
      expect((fresh as { code?: string }).code).toBe("ADMIN_VERIFY_REQUIRED");
      const setRole = await post("/admin/set-role", { userId: u, role: "admin" });
      expect(setRole.status).toBe(403);

      // 13 h old: confirm again with a code on the same session
      await pg`update auth.session set second_factor_at = now() - interval '13 hours' where user_id = ${u}`;
      expect(adminAccess((await session()) as never)).toBe("verify");
      expect((await post("/admin/list-users", {})).status).toBeGreaterThanOrEqual(400);
      expect((await post("/two-factor/verify-totp", { code: await code() })).status).toBe(200);
      expect(adminAccess((await session()) as never)).toBe("ok");

      // no impersonation, whatever the standing
      expect((await post("/admin/impersonate-user", { userId: u })).status).toBe(404);

      // wrong step-up codes: locked after 10
      for (let i = 0; i < 10; i++) await post("/two-factor/verify-totp", { code: "000000" });
      const locked = await post("/two-factor/verify-totp", { code: await code() });
      expect(locked.status).toBe(429);
    } finally {
      await pg`delete from auth.user where id = ${u}`; // sessions, accounts, two_factor, admin_devices cascade
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});

describe.skipIf(!url)("platform admins list", () => {
  test("add needs an existing verified account and a fresh code; never yourself, never the last one", async () => {
    const pg = new SQL(url!, { max: 1 });
    const a = Bun.randomUUIDv7(), b = Bun.randomUUIDv7(), c = Bun.randomUUIDv7();
    const mail = (id: string) => `zz-adm-${id.slice(-6)}@example.com`;
    const password = `pw-${randomBytes(12).toString("hex")}`;
    const { auth } = await import("../src/lib/auth");
    const { platformAdminRoutes } = await import("../src/routes/platform-admins");
    const ctx = await auth.$context;
    const hash = await ctx.password.hash(password);
    for (const [id, role, verified] of [[a, "admin", true], [b, "user", true], [c, "user", false]] as const) {
      await pg`insert into auth.user (id, name, email, email_verified, role, created_at, updated_at) values (${id}, 'T', ${mail(id)}, ${verified}, ${role}, now(), now())`;
      await pg`insert into auth.account (id, account_id, provider_id, user_id, password, created_at, updated_at) values (${Bun.randomUUIDv7()}, ${id}, 'credential', ${id}, ${hash}, now(), now())`;
    }
    const signIn = async (id: string) => {
      const r = await auth.api.signInEmail({ body: { email: mail(id), password }, asResponse: true });
      await pg`update auth.user set two_factor_enabled = true where id = ${id}`;
      await pg`update auth.session set second_factor_at = now() where user_id = ${id}`;
      return r.headers.getSetCookie().map((x) => x.split(";")[0]).join("; ");
    };
    const call = (cookie: string, method: string, path: string, body?: unknown) =>
      platformAdminRoutes.handle(new Request(`http://localhost${path}`, { method, headers: { cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
    try {
      const ca = await signIn(a);
      const list = (await (await call(ca, "GET", "/api/platform/admins")).json()) as { admins: { id: string; me: boolean; twoFactor: boolean }[] };
      expect(list.admins.find((x) => x.id === a)).toMatchObject({ me: true, twoFactor: true });
      expect((await call(ca, "POST", "/api/platform/admins", { email: "zz-nobody@example.com" })).status).toBe(404);
      expect((await call(ca, "POST", "/api/platform/admins", { email: mail(c) })).status).toBe(409); // unverified
      expect((await call(ca, "DELETE", `/api/platform/admins/${a}`)).status).toBe(409); // yourself
      // an old code: the add waits for a new one
      await pg`update auth.session set second_factor_at = now() - interval '20 minutes' where user_id = ${a}`;
      const stale = await call(ca, "POST", "/api/platform/admins", { email: mail(b) });
      expect(stale.status).toBe(403);
      expect(((await stale.json()) as { code: string }).code).toBe("ADMIN_VERIFY_REQUIRED");
      await pg`update auth.session set second_factor_at = now() where user_id = ${a}`;
      expect((await call(ca, "POST", "/api/platform/admins", { email: mail(b) })).status).toBe(200);
      expect((await pg`select role from auth.user where id = ${b}`)[0].role).toBe("admin");
      // b removes a; then b is the last one standing -- a's session can't act any more
      const cb = await signIn(b);
      expect((await call(cb, "DELETE", `/api/platform/admins/${a}`)).status).toBe(200);
      expect((await pg`select role from auth.user where id = ${a}`)[0].role).toBe("user");
      expect((await call(ca, "GET", "/api/platform/admins")).status).toBe(404);
    } finally {
      for (const id of [a, b, c]) await pg`delete from auth.user where id = ${id}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});

describe.skipIf(!url)("platform: an owner for an org", () => {
  test("a confirmed account becomes owner now; an unknown address gets an owner invitation", async () => {
    const pg = new SQL(url!, { max: 1 });
    const a = Bun.randomUUIDv7(), b = Bun.randomUUIDv7(), org = Bun.randomUUIDv7();
    const mail = (id: string) => `zz-own-${id.slice(-6)}@example.com`;
    const password = `pw-${randomBytes(12).toString("hex")}`;
    const { auth } = await import("../src/lib/auth");
    const { platformAdminRoutes } = await import("../src/routes/platform-admins");
    const hash = await (await auth.$context).password.hash(password);
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz owner test', ${"zz-own-" + org.slice(-6)}, now())`;
    for (const [id, role] of [[a, "admin"], [b, "user"]] as const) {
      await pg`insert into auth.user (id, name, email, email_verified, role, created_at, updated_at) values (${id}, 'T', ${mail(id)}, true, ${role}, now(), now())`;
      await pg`insert into auth.account (id, account_id, provider_id, user_id, password, created_at, updated_at) values (${Bun.randomUUIDv7()}, ${id}, 'credential', ${id}, ${hash}, now(), now())`;
    }
    try {
      const r = await auth.api.signInEmail({ body: { email: mail(a), password }, asResponse: true });
      await pg`update auth.user set two_factor_enabled = true where id = ${a}`;
      await pg`update auth.session set second_factor_at = now() where user_id = ${a}`;
      const cookie = r.headers.getSetCookie().map((x) => x.split(";")[0]).join("; ");
      const owner = (email: string) => platformAdminRoutes.handle(new Request(`http://localhost/api/platform/orgs/${org}/owner`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ email }) }));
      expect(await (await owner(mail(b))).json()).toMatchObject({ added: true });
      expect((await pg`select role from auth.member where organization_id = ${org} and user_id = ${b}`)[0]?.role).toBe("owner");
      expect(await (await owner("zz-own-new@example.com")).json()).toMatchObject({ invited: true });
      expect((await pg`select role, status from auth.invitation where organization_id = ${org}`)[0]).toMatchObject({ role: "owner", status: "pending" });
      expect(await pg`select 1 from auth.member where organization_id = ${org} and user_id = ${a}`).toHaveLength(0); // the admin doesn't join
      // creating an org: the named owner owns it, the platform admin who made it doesn't join
      const { platformRoutes } = await import("../src/routes/platform");
      const made = await platformRoutes.handle(new Request("http://localhost/api/platform/orgs", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ name: "zz made", slug: `zz-made-${org.slice(-6)}`, plan: "free", ownerEmail: mail(b) }) }));
      expect(made.status).toBe(201);
      const madeId = ((await made.json()) as { id: string }).id;
      try {
        expect((await pg`select user_id, role from auth.member where organization_id = ${madeId}`).map((m: { user_id: string; role: string }) => [m.user_id, m.role])).toEqual([[b, "owner"]]);
      } finally {
        await pg`delete from auth.organization where id = ${madeId}`;
        await pg`delete from billing.subscription where reference_id = ${madeId}`;
      }
    } finally {
      await pg`delete from auth.organization where id = ${org}`;
      for (const id of [a, b]) await pg`delete from auth.user where id = ${id}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
