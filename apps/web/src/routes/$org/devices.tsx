import { createFileRoute, redirect } from "@tanstack/react-router";

// The Devices app lives in Inventory › Devices (D133). This path stays for links already out there (OpenProject tasks
// open ?device=, D110): it forwards, keeping the device.
export const Route = createFileRoute("/$org/devices")({
  validateSearch: (search: Record<string, unknown>): { device?: string; team?: string } => ({
    device: typeof search.device === "string" && /^[0-9a-f-]{32,36}$/i.test(search.device) ? search.device : undefined,
    team: typeof search.team === "string" ? search.team : undefined,
  }),
  beforeLoad: ({ params, search }) => {
    throw redirect({ to: "/$org/inventory", params: { org: params.org }, search: { tab: "devices", ...(search.device ? { device: search.device } : {}), ...(search.team ? { team: search.team } : {}) } as never, replace: true });
  },
});
