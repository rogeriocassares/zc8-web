// D123: sign-up by plan (src/login/onboarding.ts).
//   GET    /api/public/plans               the plans /signup shows, each with what choosing it does (free/checkout/request)
//   GET    /api/me/onboarding              { plan (still to act on) | null, canCreateWorkspace }
//   DELETE /api/me/onboarding              not now: forget the plan picked at sign-up
//   POST   /api/me/workspace               "Create my workspace" (Free, one per person)
//   POST   /api/me/onboarding/org          { name, slug? } a checkout plan's organization, on Free until paid
import { Elysia, t } from "elysia";
import { auth } from "../lib/auth";
import { clearSignupPlan, createOrgForCheckout, createWorkspaceFor, onboarding, publicPlans } from "../login/onboarding";

type Set = { status?: number | string };
async function signedIn(request: Request, set: Set) {
  const s = await auth.api.getSession({ headers: request.headers });
  if (!s) set.status = 401;
  return s;
}

export const onboardingRoutes = new Elysia()
  .get("/api/public/plans", async () => ({ plans: await publicPlans() }), { detail: { summary: "Plans offered at sign-up", tags: ["public"] } })
  .get("/api/me/onboarding", async ({ request, set }) => {
    const s = await signedIn(request, set);
    if (!s) return { error: "sign in required" };
    return onboarding(s.user.id);
  })
  .delete("/api/me/onboarding", async ({ request, set }) => {
    const s = await signedIn(request, set);
    if (!s) return { error: "sign in required" };
    await clearSignupPlan(s.user.id);
    return { ok: true };
  })
  .post("/api/me/workspace", async ({ request, set }) => {
    const s = await signedIn(request, set);
    if (!s) return { error: "sign in required" };
    if (!s.user.emailVerified) {
      set.status = 403;
      return { error: "confirm your email first" };
    }
    const r = await createWorkspaceFor(s.user);
    if ("error" in r) {
      set.status = r.status;
      return { error: r.error };
    }
    set.status = 201;
    return r;
  })
  .post(
    "/api/me/onboarding/org",
    async ({ request, set, body }) => {
      const s = await signedIn(request, set);
      if (!s) return { error: "sign in required" };
      const r = await createOrgForCheckout(s.user.id, body.name, body.slug);
      if ("error" in r) {
        set.status = r.status;
        return { error: r.error };
      }
      set.status = 201;
      return r;
    },
    { body: t.Object({ name: t.String({ minLength: 2, maxLength: 120 }), slug: t.Optional(t.String({ maxLength: 60 })) }) },
  );
