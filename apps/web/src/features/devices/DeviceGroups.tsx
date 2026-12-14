import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Tags } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { groupsCall, groupsQuery } from "@/lib/groups";
import { t } from "@/i18n";
import { GroupsTab } from "./GroupsTab";

// D101: groups were a tab of Devices; now a device shows the device groups it is in (tick to add / remove, for the
// groups the caller manages), and "Manage groups" opens the whole manager (new groups, place and sensor groups,
// visibility, group commands) in a side panel. Groups themselves: DECISIONS.md D58, apps/api src/routes/groups.ts.

export function ManageGroupsButton({ org }: { org: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Tags /> {t("devices.manageGroups")}
      </Button>
      {open && (
        <Sheet open onOpenChange={(o) => !o && setOpen(false)}>
          <SheetContent className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-3xl">
            <SheetHeader>
              <SheetTitle>{t("devices.manageGroups")}</SheetTitle>
              <SheetDescription>{t("devices.groupsHelp")}</SheetDescription>
            </SheetHeader>
            <div className="p-4">
              <GroupsTab org={org} />
            </div>
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}

export function DeviceGroups({ org, deviceId }: { org: string; deviceId: string }) {
  const qc = useQueryClient();
  const q = useQuery(groupsQuery(org));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groups = (q.data?.groups ?? []).filter((g) => g.kind === "device");
  async function toggle(groupId: string, member: boolean) {
    setBusy(true);
    setError(null);
    try {
      await groupsCall(member ? "DELETE" : "PUT", `/api/orgs/${org}/groups/${groupId}/members/${deviceId}`);
      await qc.invalidateQueries({ queryKey: ["groups", org] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex-1 text-sm font-semibold">{t("devices.groups")}</h3>
        <ManageGroupsButton org={org} />
      </div>
      {q.isSuccess && groups.length === 0 && <p className="text-sm text-muted-foreground">{t("devices.noGroups")}</p>}
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {groups.map((g) => {
          const member = g.members.includes(deviceId);
          return (
            <label key={g.id} className={`flex items-center gap-1.5 text-sm ${g.canManage ? "" : "opacity-60"}`}>
              <input type="checkbox" checked={member} disabled={busy || !g.canManage} onChange={() => void toggle(g.id, member)} />
              {g.name}
            </label>
          );
        })}
      </div>
      {error && <p className="mt-1 text-sm text-destructive">{error}</p>}
    </section>
  );
}
