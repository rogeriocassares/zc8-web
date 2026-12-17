// D118: Entra groups -> org / team / role at every SSO sign-in (src/login/groups.ts). Throwaway org, team, user and
// mapping, deleted afterwards.
import { describe, expect, test } from "bun:test";
import { SQL } from "bun";

const url = process.env.DATABASE_URL;
const jwt = (payload: object) => `x.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.y`;

describe("groups claim", () => {
  test("read from userInfo or the ID token; absent = null", async () => {
    const { groupsOf } = await import("../src/login/groups");
    expect(groupsOf({ groups: ["a", "b"] }, undefined)).toEqual(["a", "b"]);
    expect(groupsOf({}, { idToken: jwt({ groups: ["g1"] }) })).toEqual(["g1"]);
    expect(groupsOf({}, { idToken: jwt({ sub: "x" }) })).toBeNull();
    expect(groupsOf({}, { idToken: jwt({ _claim_names: { groups: "src1" } }) })).toBeNull(); // overage
  });
});

describe.skipIf(!url)("group mappings", () => {
  test("join, team, leave; hand-made memberships and absent claims untouched", async () => {
    const pg = new SQL(url!, { max: 1 });
    const org = Bun.randomUUIDv7(), tm = Bun.randomUUIDv7(), u = Bun.randomUUIDv7(), u2 = Bun.randomUUIDv7();
    const tag = org.slice(-6);
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'test D118 groups', ${"zz-grp-" + tag}, now())`;
    await pg`insert into auth.team (id, name, organization_id, created_at) values (${tm}, 'Facilities', ${org}, now())`;
    for (const id of [u, u2]) await pg`insert into auth.user (id, name, email, email_verified, created_at, updated_at) values (${id}, 'test', ${`zz-${id.slice(-8)}@example.com`}, true, now(), now())`;
    const [m] = await pg`insert into access.sso_group_mappings (source_org_id, group_id, target_org_id, team_id, role, team_role) values (${org}, 'grp-facilities', ${org}, ${tm}, 'member', 'lead') returning id`;
    try {
      const { applyGroupMappings } = await import("../src/login/groups");
      const provider = { organizationId: org };
      const count = async (who: string) => ({
        org: (await pg`select role from auth.member where organization_id = ${org} and user_id = ${who}`)[0]?.role ?? null,
        team: (await pg`select role from auth.team_member where team_id = ${tm} and user_id = ${who}`)[0]?.role ?? null,
      });
      await applyGroupMappings({ id: u }, provider, { groups: ["grp-facilities", "other"] }, undefined);
      expect(await count(u)).toEqual({ org: "member", team: "lead" });
      await applyGroupMappings({ id: u }, provider, {}, undefined); // no claim: nothing changes
      expect(await count(u)).toEqual({ org: "member", team: "lead" });
      await applyGroupMappings({ id: u }, provider, { groups: ["other"] }, undefined); // left the group
      expect(await count(u)).toEqual({ org: null, team: null });
      // a membership added by hand is never removed by a mapping
      await pg`insert into auth.member (id, organization_id, user_id, role, created_at) values (${Bun.randomUUIDv7()}, ${org}, ${u2}, 'admin', now())`;
      await applyGroupMappings({ id: u2 }, provider, { groups: ["grp-facilities"] }, undefined);
      await applyGroupMappings({ id: u2 }, provider, { groups: [] }, undefined);
      expect((await count(u2)).org).toBe("admin");
    } finally {
      await pg`delete from access.sso_group_mappings where id = ${m.id}`;
      await pg`delete from auth.team_member where team_id = ${tm}`;
      await pg`delete from auth.member where organization_id = ${org}`;
      await pg`delete from auth.team where id = ${tm}`;
      await pg`delete from auth.organization where id = ${org}`;
      for (const id of [u, u2]) await pg`delete from auth.user where id = ${id}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
