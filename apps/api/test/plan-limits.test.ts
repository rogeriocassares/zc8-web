// D124: plan limits on what grows without end, and the plan editor. A throwaway plan with tiny limits on a throwaway
// org: places, inventory items and alert rules stop at the cap with the plan's message; the four real plans have the
// decided shape (Free: 2 teams + Places/EV; Pro: 1 per person + Drones; Enterprise: customers).
import { describe, expect, test } from "bun:test";
import { SQL } from "bun";

process.env.MAIL_DISABLED = "true";
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("plan limits", () => {
  test("the decided plans", async () => {
    const pg = new SQL(url!, { max: 1 });
    const rows = await pg`select code, max_teams, max_per_owner, max_customers, included_apps from billing.plans where code in ('free','pro','education','enterprise')`;
    const by = Object.fromEntries(rows.map((r: { code: string }) => [r.code, r])) as Record<string, { max_teams: number; max_per_owner: number; max_customers: number; included_apps: string[] | null }>;
    expect(by.free!.max_teams).toBe(2);
    expect(by.free!.included_apps).toEqual(expect.arrayContaining(["places", "ev", "devices"]));
    expect(by.free!.included_apps).not.toContain("drones");
    expect(by.pro!.max_per_owner).toBe(1);
    expect(by.pro!.included_apps).toEqual(expect.arrayContaining(["drones", "inventory"]));
    expect(by.pro!.included_apps).not.toContain("safety");
    expect(by.education!.included_apps).toEqual(expect.arrayContaining(["safety", "weblab"]));
    expect(by.education!.included_apps).not.toContain("sre");
    expect(by.enterprise!.included_apps).toBeNull();
    expect([by.free!.max_customers, by.pro!.max_customers, by.education!.max_customers]).toEqual([0, 0, 0]);
    expect(by.enterprise!.max_customers).toBeGreaterThan(0);
    await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
  });

  test("counted limits stop at the cap", async () => {
    const pg = new SQL(url!, { max: 1 });
    const org = Bun.randomUUIDv7();
    const code = `zz-lim-${org.slice(-6)}`;
    await pg`insert into billing.plans (code, name, max_places, max_items, max_alert_rules, max_dashboards, max_streams) values (${code}, 'zz', 1, 0, 0, 2, 0)`;
    await pg`insert into auth.organization (id, name, slug, created_at) values (${org}, 'zz limits', ${code}, now())`;
    await pg`insert into billing.subscription (id, plan, reference_id, status) values (${Bun.randomUUIDv7()}, ${code}, ${org}, 'active')`;
    try {
      const { checkLimit, limitUsage } = await import("../src/billing/limits");
      const { ownerDb } = await import("../src/db/client");
      const { registerPlace } = await import("../src/places/register");
      expect(await checkLimit(org, "places")).toBeNull();
      await ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org, kind: "site", name: "Campus" } as never));
      expect(await checkLimit(org, "places")).toContain("allows 1 places");
      await expect(ownerDb.transaction((tx) => registerPlace(tx as never, { orgId: org, kind: "site", name: "Another" } as never))).rejects.toThrow("allows 1 places");
      expect(await checkLimit(org, "items")).toContain("allows 0 inventory items");
      expect(await checkLimit(org, "alertRules")).toContain("alert rules");
      expect(await checkLimit(org, "dashboards")).toBeNull();
      expect(await checkLimit(org, "dashboards", undefined, 3)).toContain("dashboards"); // adding 3 at once
      expect((await limitUsage(org)).places).toEqual({ max: 1, used: 1 });
    } finally {
      await pg`delete from public.assets where organization_id = ${org}`;
      await pg`delete from billing.subscription where reference_id = ${org}`;
      await pg`delete from auth.organization where id = ${org}`;
      await pg`delete from billing.plans where code = ${code}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
