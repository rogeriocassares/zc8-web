// Devices app tabs and who may see them (features/devices/DevicesApp.tsx).
// D100: exploring data is Data analysis' (its Builder mode was this app's Query tab); each device links there.
// D101: one device table -- sensors, Modbus channels, groups and installation are in each device's view; places are
// Places', equipment Inventory's (the Assets / Sensors / Channels / Groups tabs are gone).
export const DEVICES_TABS = ["devices", "tasks"] as const;
export type DevicesTabKey = (typeof DEVICES_TABS)[number];

export const REGISTRY_TABS: readonly DevicesTabKey[] = ["devices"];

export function availableDevicesTabs(o: { apps: readonly string[]; canAdmin: boolean }): DevicesTabKey[] {
  // Tasks (D63): the org's OpenProject mirror, for everyone with the Devices app.
  return o.apps.includes("devices") ? [...DEVICES_TABS] : [];
}

