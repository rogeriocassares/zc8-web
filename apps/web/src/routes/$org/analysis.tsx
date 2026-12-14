import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { meContextQuery } from "@/lib/me-context";
import { AnalysisApp, type AnalysisMode } from "@/features/analysis/AnalysisApp";
import { t } from "@/i18n";

// Data analysis (D89-D91, D100): Builder (entitlement `query`) and SQL over the org's data lake (`analysis`); open to an
// org with either. ?mode= picks one, ?sql= pre-fills the SQL editor, ?device= pre-selects a device's sensors in the
// Builder (Devices' "Analyze").
type Search = { mode?: AnalysisMode; sql?: string; device?: string };
export const Route = createFileRoute("/$org/analysis")({
  beforeLoad: async ({ context, location, params }) => {
    const me = await context.queryClient.ensureQueryData(meContextQuery);
    if (!me) throw redirect({ to: "/login", search: { redirect: location.href } });
    const apps = me.orgs.find((o) => o.slug === params.org)?.apps ?? [];
    if (!apps.includes("analysis") && !apps.includes("query")) throw notFound();
  },
  validateSearch: (s: Record<string, unknown>): Search => ({
    mode: s.mode === "builder" || s.mode === "sql" ? s.mode : undefined,
    sql: typeof s.sql === "string" ? s.sql.slice(0, 20_000) : undefined,
    device: typeof s.device === "string" && /^[0-9a-f-]{36}$/i.test(s.device) ? s.device : undefined,
  }),
  component: function AnalysisRoute() {
    const { org } = Route.useParams();
    const { mode, sql, device } = Route.useSearch();
    return <AnalysisApp org={org} mode={mode} initialSql={sql} device={device} />;
  },
  head: () => ({ meta: [{ title: `${t("apps.analysis")} | zc8` }] }),
});
