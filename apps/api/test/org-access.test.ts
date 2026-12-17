// D124 step 6: an organization keeps people out (block) and decides who joins automatically (join rule). Blocking ends
// a membership now; blocked people aren't invited, don't join by domain; "listed" lets only the listed addresses join.
import { describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { randomBytes } from "node:crypto";

process.env.MAIL_DISABLED = "true";
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("who may be in an organization", () => {
  test("block, join rule, invitations", async () => {
    const pg = new SQL(url!, { max: 1 });
    const tag = randomBytes(3).toString("hex");
    const dom = `zzacc${tag}.example`;
    const org = Bun.randomUUIDv7(), teamId = Bun.randomUUIDv7();
    const [owner, mia, leo, ivy] = Array.from({ length: 4 }, () => Bun.randomUUIDv7());
    const mail = (n: string) => `${n}@${dom}`;
    const password = `pw-${randomBytes(12).toString("hex")}`;
    const { auth } = await import("../src/lib/auth");
    const a = await import("../src/login/org-access");
    const { joinByDomain } = await import("../src/login/email-domains");
    const hash = await (await auth.$context).password.hash(password);
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz access', ${`zz-acc-${tag}`}, now())`;
    await pg`insert into auth.team (id, name, organization_id, created_at) values (${teamId}, 'T', ${org}, now())`;
    for (const [id, n] of [[owner, "boss"], [mia, "mia"], [leo, "leo"], [ivy, "ivy"]] as const) {
      await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${id}, ${n}, ${mail(n)}, true, now(), now())`;
      await pg`insert into auth.account (id, account_id, provider_id, user_id, password, created_at, updated_at) values (${Bun.randomUUIDv7()}, ${id}, 'credential', ${id}, ${hash}, now(), now())`;
    }
    for (const [id, role] of [[owner, "owner"], [mia, "member"]] as const) await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${org}, ${id}, ${role}, now())`;
    await pg`insert into auth.team_member (id, team_id, user_id, role) values (${Bun.randomUUIDv7()}, ${teamId}, ${mia}, 'member')`;
    await pg`insert into access.org_email_domains (organization_id, domain, verification_token, verified_at) values (${org}, ${dom}, 'x', now())`;
    try {
      expect((await a.blockPerson(org, mail("boss"), null, mia)).error).toContain("owner"); // owners aren't blocked
      expect((await a.blockPerson(org, mail("mia"), null, mia)).error).toContain("yourself");
      const b = await a.blockPerson(org, mail("mia"), "left the lab", owner);
      expect(b).toMatchObject({ removed: true });
      expect(await pg`select 1 from auth.member where organization_id = ${org} and user_id = ${mia}`).toHaveLength(0);
      expect(await pg`select 1 from auth.team_member where user_id = ${mia}`).toHaveLength(0);
      expect(await joinByDomain(mia)).toBe(false); // a verified domain doesn't bring her back

      // an invitation to a blocked address is refused by Better Auth's hook
      const cookie = (await auth.api.signInEmail({ body: { email: mail("boss"), password }, asResponse: true })).headers.getSetCookie().map((x) => x.split(";")[0]).join("; ");
      await expect(auth.api.createInvitation({ headers: new Headers({ cookie }), body: { email: mail("mia"), role: "member", organizationId: org } })).rejects.toThrow();

      // join rule "listed": Leo isn't listed, Ivy is
      await a.setJoinRule(org, "listed", [mail("ivy").toUpperCase(), "not an email"]);
      expect((await a.joinRule(org)).allow).toEqual([mail("ivy")]);
      expect(await joinByDomain(leo)).toBe(false);
      expect(await joinByDomain(ivy)).toBe(true);
      // unblock: Mia can be invited again
      expect(await a.unblock(org, b.block!.id)).toBe(true);
      expect(await a.isBlocked(org, { email: mail("mia") })).toBe(false);
    } finally {
      await pg`delete from auth.organization where id = ${org}`;
      for (const id of [owner, mia, leo, ivy]) await pg`delete from auth.user where id = ${id}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
