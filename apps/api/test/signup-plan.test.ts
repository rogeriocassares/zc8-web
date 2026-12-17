// D123: sign-up by plan. Free -> the personal workspace with the account; no plan (joining an org) -> none, /start
// offers one; Education/Enterprise -> kept for /start's request, which carries it to the approver; nonsense -> none.
import { describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { randomBytes } from "node:crypto";

process.env.MAIL_DISABLED = "true";
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("sign-up by plan", () => {
  test("free / none / enterprise / bogus", async () => {
    const pg = new SQL(url!, { max: 1 });
    const { auth } = await import("../src/lib/auth");
    const { onboarding, createWorkspaceFor, publicPlans } = await import("../src/login/onboarding");
    const tag = randomBytes(3).toString("hex");
    const password = `pw-${randomBytes(12).toString("hex")}`;
    const ids: string[] = [];
    const signUp = async (who: string, signupPlan?: string) => {
      const r = await auth.api.signUpEmail({ body: { name: who, email: `zz-plan-${who}-${tag}@example.com`, password, ...(signupPlan ? { signupPlan } : {}) } as never });
      ids.push(r.user.id);
      const [u] = await pg`select signup_plan from auth.user where id = ${r.user.id}`;
      const orgs = await pg`select o.slug from auth.member m join auth.organization o on o.id = m.organization_id where m.user_id = ${r.user.id}`;
      return { id: r.user.id, plan: u.signup_plan as string | null, orgs: orgs.length };
    };
    try {
      const plans = await publicPlans();
      expect(plans[0]?.code).toBe("free");
      expect(plans.find((p) => p.code === "free")?.kind).toBe("free");
      if (plans.some((p) => p.code === "enterprise")) expect(plans.find((p) => p.code === "enterprise")?.kind).toBe("request");

      const free = await signUp("free", "free");
      expect(free).toMatchObject({ plan: null, orgs: 1 }); // workspace made, plan done

      const none = await signUp("none");
      expect(none).toMatchObject({ plan: null, orgs: 0 }); // joining: nothing made
      expect((await onboarding(none.id)).canCreateWorkspace).toBe(true);

      const bogus = await signUp("bogus", "platinum-forever");
      expect(bogus).toMatchObject({ plan: null, orgs: 0 });

      if (plans.some((p) => p.code === "enterprise")) {
        const ent = await signUp("ent", "enterprise");
        expect(ent).toMatchObject({ plan: "enterprise", orgs: 0 });
        expect((await onboarding(ent.id)).plan).toMatchObject({ code: "enterprise", kind: "request" });
      }

      // "Create my workspace": once
      await pg`update auth.user set email_verified = true where id = ${none.id}`;
      const u = { id: none.id, name: "none", email: `zz-plan-none-${tag}@example.com` };
      expect("slug" in (await createWorkspaceFor(u))).toBe(true);
      expect("error" in (await createWorkspaceFor(u))).toBe(true);
      expect((await onboarding(none.id)).canCreateWorkspace).toBe(false);
    } finally {
      for (const id of ids) {
        const owned = await pg`select organization_id from auth.member where user_id = ${id} and role = 'owner'`;
        for (const o of owned) {
          await pg`delete from billing.subscription where reference_id = ${o.organization_id}`;
          await pg`delete from auth.organization where id = ${o.organization_id}`;
        }
        await pg`delete from auth.user where id = ${id}`;
      }
      // with a timeout: in a full run Bun's SQL client close() here waited forever (every query above had finished)
      await pg.close({ timeout: 1 });
    }
  });
});
