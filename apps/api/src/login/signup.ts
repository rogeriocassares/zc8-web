// D120: who may create an account on this installation. Setting auth.signup:
//   open     anyone (the cloud; the default)
//   domains  also email sign-up, but only for auth.signupDomains (one per line or comma separated)
//   closed   only people invited to an org, and people of a domain an org verified with auto-join (signing in through
//            its SSO) -- the on-premises default (with deployment.licensed)
// Always allowed: the first run (no platform admin yet: /setup) and a platform admin creating an account.
// Licensed mode (deployment.licensed = true, on-premises): every feature on, no checkout, no plan limits.
import { and, eq, gt } from "drizzle-orm";
import { APIError } from "better-auth/api";
import { ownerDb as db } from "../db/client";
import { invitation, ssoProvider, user } from "../db/auth/schema";
import { setting } from "../settings/store";
import { licensed } from "../settings/deployment";
export { licensed };
import { orgLogin } from "./policy";

export type SignupMode = "open" | "domains" | "closed";
export function signupMode(): SignupMode {
  const v = (setting("auth.signup") ?? "").trim().toLowerCase();
  // unset: closed in licensed mode and at a site that signs its people in through its platform (D120: they come from
  // there, same ids; a local account is the break-glass admin's)
  return v === "open" || v === "domains" || v === "closed" ? v : licensed() || setting("sites.centralClientId") ? "closed" : "open";
}
const listed = () =>
  (setting("auth.signupDomains") ?? "")
    .split(/[\s,;]+/)
    .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean);

const covers = (list: string, d: string) =>
  list
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)
    .some((x) => d === x || d.endsWith(`.${x}`));

// null = may create the account; else why not.
export async function signupRefused(email: string, path: string | undefined): Promise<string | null> {
  const mode = signupMode();
  if (mode === "open") return null;
  if (path === "/admin/create-user") return null;
  const [anyAdmin] = await db.select({ id: user.id }).from(user).where(eq(user.role, "admin")).limit(1);
  if (!anyAdmin) return null; // first run (/setup)
  const e = email.trim().toLowerCase();
  const d = e.split("@")[1] ?? "";
  const [inv] = await db.select({ id: invitation.id }).from(invitation).where(and(eq(invitation.email, e), eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date()))).limit(1);
  if (inv) return null;
  // a domain an org verified and lets in automatically (they arrive through that org's SSO)
  for (const p of await db.select({ domain: ssoProvider.domain, org: ssoProvider.organizationId }).from(ssoProvider).where(eq(ssoProvider.domainVerified, true))) {
    if (p.org && covers(p.domain, d) && (await orgLogin(p.org)).policy.autoJoin) return null;
  }
  if (mode === "domains" && listed().some((x) => d === x || d.endsWith(`.${x}`))) return null;
  return mode === "domains" ? "on this installation, accounts are created by invitation or for its listed email domains" : "on this installation, accounts are created by invitation";
}

export async function enforceSignup(email: string, path: string | undefined) {
  const why = await signupRefused(email, path);
  if (why) throw new APIError("FORBIDDEN", { code: "SIGNUP_CLOSED", message: why });
}
