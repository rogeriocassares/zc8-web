import { notFound, redirect } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { meContextQuery } from "./me-context";

// beforeLoad guards for the admin console. Same 404-not-403 posture as requireApp; the API
// enforces the same rules again (apps/api/src/routes/{admin,platform}.ts).
type Args = { context: { queryClient: QueryClient }; location: { href: string }; params?: { org?: string } };

async function me({ context, location }: Args) {
  const ctx = await context.queryClient.ensureQueryData(meContextQuery);
  if (!ctx) throw redirect({ to: "/login", search: { redirect: location.href } });
  return ctx;
}

export async function requireOrgAdmin(args: Args) {
  const ctx = await me(args);
  const role = ctx.orgs.find((o) => o.slug === args.params?.org)?.role;
  // D118: the billing manager opens the console too (the API serves it the plan and usage only)
  if (ctx.user.platformRole !== "admin" && role !== "owner" && role !== "admin" && role !== "billing") throw notFound();
  return ctx;
}

export async function requirePlatformAdmin(args: Args) {
  const ctx = await me(args);
  if (ctx.user.platformRole !== "admin") throw notFound();
  return ctx;
}
