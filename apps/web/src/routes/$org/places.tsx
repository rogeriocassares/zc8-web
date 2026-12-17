import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceTabs } from "@/components/WorkspaceTabs";
import { PLACE_METRICS, type PlaceMetricKey } from "@zc8/types";
import { requireApp } from "@/lib/require-app";
import { PlacesApp } from "@/features/places/PlacesApp";
import { t } from "@/i18n";

// Places (DECISIONS.md D40, D42, D94). ?place= = the selected place (site, building, floor, room, zone, area),
// ?metric= = what the plans and the tree show (temperature, co2, people, occupied, power...),
// ?tab= schedule | software (default: the places), ?q= the software search, ?day= the schedule's day.
export type PlacesTab = "places" | "schedule" | "software" | "toPlace";
export const Route = createFileRoute("/$org/places")({
  validateSearch: (s: Record<string, unknown>): { place?: string; metric?: PlaceMetricKey | "none"; tab?: PlacesTab; q?: string; day?: string } => ({
    place: typeof s.place === "string" && /^[0-9a-f-]{36}$/i.test(s.place) ? s.place : undefined,
    metric: s.metric === "none" ? "none" : PLACE_METRICS.some((m) => m.key === s.metric) ? (s.metric as PlaceMetricKey) : undefined,
    tab: s.tab === "schedule" || s.tab === "software" || s.tab === "toPlace" ? s.tab : undefined,
    q: typeof s.q === "string" && s.q ? s.q.slice(0, 80) : undefined,
    day: typeof s.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.day) ? s.day : undefined,
  }),
  beforeLoad: (ctx) => requireApp(ctx, "places"),
  component: function BuildingsRoute() {
    const { org } = Route.useParams();
    const { place, metric, tab, q, day } = Route.useSearch();
    return (
      <>
        <WorkspaceTabs org={org} workspace="places" current="places" />
        <PlacesApp org={org} placeId={place} metricKey={metric ?? "temperature"} tab={tab ?? "places"} q={q ?? ""} day={day} />
      </>
    );
  },
  head: () => ({ meta: [{ title: `${t("apps.places")} | zc8` }] }),
});
