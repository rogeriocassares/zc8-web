import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { meContextQuery } from "@/lib/me-context";
import { DevicesApp } from "@/features/devices/DevicesApp";
import { DEVICES_TABS, availableDevicesTabs, type DevicesTabKey } from "@/features/devices/tabs";
import { validateTeamSearch, type TeamSearch } from "@/lib/team-search";
import { t } from "@/i18n";

// The Devices app: registry (with provisioning for admins) + query in one place (features/devices/DevicesApp.tsx).
// Not its own entitlement: open to anyone who may use at least one of its tabs -- the `registry`
// or `query` app, or org owner/admin. Each tab is gated again inside, and the API enforces all of
// it independently.
// ?device= opens that device's view (links from OpenProject tasks, D110).
type Search = TeamSearch & { tab?: DevicesTabKey; device?: string };

export const Route = createFileRoute("/$org/devices")({
  validateSearch: (search: Record<string, unknown>): Search => ({
    ...validateTeamSearch(search),
    tab: DEVICES_TABS.includes(search.tab as DevicesTabKey) ? (search.tab as DevicesTabKey) : undefined,
    device: typeof search.device === "string" && /^[0-9a-f-]{32,36}$/i.test(search.device) ? search.device : undefined,
  }),
  beforeLoad: async ({ context, location, params }) => {
    const me = await context.queryClient.ensureQueryData(meContextQuery);
    if (!me) throw redirect({ to: "/login", search: { redirect: location.href } });
    const o = me.orgs.find((x) => x.slug === params.org);
    const canAdmin = me.user.platformRole === "admin" || o?.role === "owner" || o?.role === "admin";
    if (availableDevicesTabs({ apps: o?.apps ?? [], canAdmin }).length === 0) throw notFound();
  },
  component: function DevicesRoute() {
    const { org } = Route.useParams();
    const { tab } = Route.useSearch();
    return <DevicesApp org={org} tab={tab} />;
  },
  head: () => ({ meta: [{ title: `${t("apps.devices")} | zc8` }] }),
});
