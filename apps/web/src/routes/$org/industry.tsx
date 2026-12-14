import { createFileRoute } from "@tanstack/react-router";
import { requireApp } from "@/lib/require-app";
import { validateTeamSearch } from "@/lib/team-search";
import { Manufacturing } from "@/features/industry/Industry";
import { t } from "@/i18n";

// Manufacturing (DECISIONS.md D35; was "Industry Process", renamed D80): production and assembly lines.
// One org app since D43: ?team= = a team's view (its grant).
export const Route = createFileRoute("/$org/industry")({
  validateSearch: validateTeamSearch,
  beforeLoad: (ctx) => requireApp(ctx, "industry"),
  component: function ManufacturingRoute() {
    const { org } = Route.useParams();
    const { team } = Route.useSearch();
    return <Manufacturing org={org} team={team} />;
  },
  head: () => ({ meta: [{ title: `${t("apps.industry")} | zc8` }] }),
});
