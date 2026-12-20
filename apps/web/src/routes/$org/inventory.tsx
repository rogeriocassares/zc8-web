import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { meContextQuery } from "@/lib/me-context";
import { validateTeamSearch, type TeamSearch } from "@/lib/team-search";
import { publicOrgPageQuery } from "@/lib/public-content";
import { InventoryApp, type InventoryTab } from "@/features/inventory/InventoryApp";
import { t } from "@/i18n";

// Inventory (DECISIONS.md D39; was Warehouse until D81). ?team= = a team's instance (only its stock), ?item= = an open item
// (what a scanned QR label lands on, via /w/{id}), ?tab=locations|settings. D133: ?tab=devices = the Devices table (the
// `devices` entitlement; an org with Devices but not Inventory opens only that tab), ?device= opens a device's view.
const TABS: InventoryTab[] = ["items", "devices", "equipment", "locations", "costs", "documents", "tasks", "settings"];
export const Route = createFileRoute("/$org/inventory")({
  validateSearch: (s: Record<string, unknown>): TeamSearch & { tab?: InventoryTab; item?: string; device?: string } => ({
    ...validateTeamSearch(s),
    tab: TABS.includes(s.tab as InventoryTab) ? (s.tab as InventoryTab) : undefined,
    item: typeof s.item === "string" && /^[0-9a-f-]{36}$/i.test(s.item) ? s.item : undefined,
    device: typeof s.device === "string" && /^[0-9a-f-]{32,36}$/i.test(s.device) ? s.device : undefined,
  }),
  // like requireApp, for either entitlement: inventory, or devices (its Devices tab)
  beforeLoad: async ({ context, location, params }) => {
    const me = await context.queryClient.ensureQueryData(meContextQuery);
    if (!me) throw redirect({ to: "/login", search: { redirect: location.href } });
    const apps = me.orgs.find((o) => o.slug === params.org)?.apps ?? [];
    if (!apps.includes("inventory") && !apps.includes("devices")) throw notFound();
  },
  component: function InventoryRoute() {
    const { org } = Route.useParams();
    const { tab, team, item } = Route.useSearch();
    const { data } = useSuspenseQuery(publicOrgPageQuery(org));
    return <InventoryApp org={org} orgName={data.org.name} team={team} tab={tab ?? "items"} itemId={item} />;
  },
  head: () => ({ meta: [{ title: `${t("apps.inventory")} | zc8` }] }),
});
