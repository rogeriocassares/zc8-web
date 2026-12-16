import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";
import { Header } from "@/components/Header";
import { requirePlatformAdmin } from "@/lib/require-org-admin";
import { platformOrgsQuery } from "@/lib/admin-api";
import { PlatformAdmin } from "@/features/admin/PlatformAdmin";
import { t } from "@/i18n";
import { useQuery } from "@tanstack/react-query";
import { meContextQuery } from "@/lib/me-context";
import { AdminGate } from "@/components/two-factor";

// Platform console (zc8 operators only).
export const Route = createFileRoute("/admin")({
  validateSearch: (s: Record<string, unknown>): { tab?: string } => (typeof s.tab === "string" ? { tab: s.tab } : {}),
  beforeLoad: (ctx) => requirePlatformAdmin(ctx),
  // D122: nothing to load until the second factor is set up / confirmed (the API refuses it)
  loader: async ({ context }) => ((await context.queryClient.ensureQueryData(meContextQuery))?.user.adminPending ? null : context.queryClient.ensureQueryData(platformOrgsQuery)),
  component: function PlatformRoute() {
    const { tab } = Route.useSearch();
    const pending = useQuery(meContextQuery).data?.user.adminPending;
    return (
      <AppShell>
        <Header />
        {pending ? <AdminGate pending={pending} /> : <PlatformAdmin initialTab={tab} />}
      </AppShell>
    );
  },
  head: () => ({ meta: [{ title: `${t("nav.platform")} | zc8` }] }),
});
