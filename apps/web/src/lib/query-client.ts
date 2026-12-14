import { QueryClient } from "@tanstack/react-query";

// The app's one query cache (main.tsx gives it to React and the router).
export const queryClient = new QueryClient();

// After any successful write, everything on screen may be stale: one screen's change often shows in another's list
// (a device's team in the Devices table, an installed device in Inventory and Places...), and screens used to
// refresh only the queries they knew about. So every write marks the whole cache stale: queries on screen refetch now,
// the others when next used. A burst of writes (several devices installed) refreshes once.
let pending: ReturnType<typeof setTimeout> | null = null;
export function writeHappened() {
  if (pending) return;
  pending = setTimeout(() => {
    pending = null;
    void queryClient.invalidateQueries();
  }, 50);
}
