// What a box is (D126, roles D127): one list for equipment (Inventory) and device models (the catalog's equipment_type),
// so a KS3000 (a device) and a Mult-K behind a UC100 (equipment) are both an `energy_meter`.
//   structure  -- holds measurement points: a panel, a tank, a silo (equipment)
//   instrument -- measures: installed AT a measurement point (a device, or equipment that sends nothing itself)
//   other      -- neither (a gateway, a vehicle, a PC)
// The supply (energy, water, gas) belongs to the measurement POINT (assets.utility), never to a box. `suggests` is only
// what a type proposes for the points made in / with it (a panel -> energy, a tank -> water). Generic ones suggest
// nothing: a level sensor in a water tank is water because its point is, the same model in a silo is no supply at all;
// a pump, a valve, a pulse counter likewise. What is measured (kWh, m, bar) stays the sensors' job.
export type Utility = "energy" | "water" | "gas";
export type EquipmentRole = "structure" | "instrument" | "other";
// D127: what a point measures -- consumption flows (supply tree, balance), a condition is a state (never summed)
export type PointMeasure = "consumption" | "condition";

export const EQUIPMENT_TYPES = [
  // structures: hold points
  { code: "electrical_panel", role: "structure", suggests: "energy" }, // QGBT, QD
  { code: "transformer", role: "structure", suggests: "energy" },
  { code: "generator", role: "structure", suggests: "energy" },
  { code: "ups", role: "structure", suggests: "energy" },
  { code: "water_tank", role: "structure", suggests: "water" },
  { code: "cistern", role: "structure", suggests: "water" },
  { code: "gas_regulator", role: "structure", suggests: "gas" },
  { code: "silo", role: "structure", suggests: null }, // grain, feed: stored material, not a supply
  { code: "pump", role: "structure", suggests: null },
  { code: "valve", role: "structure", suggests: null },
  { code: "solenoid_valve", role: "structure", suggests: null },
  // instruments: measure at a point
  { code: "energy_meter", role: "instrument", suggests: "energy" }, // kWh / power analyzer: KS3000, Mult-K
  { code: "current_meter", role: "instrument", suggests: "energy" }, // amps only: CT clamps, current sensors
  { code: "hydrometer", role: "instrument", suggests: "water" }, // LoRaWAN or mechanical
  { code: "gas_meter", role: "instrument", suggests: "gas" },
  { code: "flow_meter", role: "instrument", suggests: null },
  { code: "level_sensor", role: "instrument", suggests: null },
  { code: "pressure_sensor", role: "instrument", suggests: null },
  { code: "pulse_counter", role: "instrument", suggests: null }, // EM300-DI: counts for the meter it is wired to
  // other
  { code: "modbus_gateway", role: "other", suggests: null }, // UC100: reads RS485 meters
  { code: "weather_station", role: "other", suggests: null },
  { code: "computer", role: "other", suggests: null }, // D107: a lab PC
  { code: "vehicle", role: "other", suggests: null },
  { code: "robot", role: "other", suggests: null },
] as const satisfies readonly { code: string; role: EquipmentRole; suggests: Utility | null }[];

export type EquipmentType = (typeof EQUIPMENT_TYPES)[number]["code"];
export const EQUIPMENT_TYPE_CODES = EQUIPMENT_TYPES.map((x) => x.code) as [EquipmentType, ...EquipmentType[]];
const BY_CODE = new Map<string, { code: string; role: EquipmentRole; suggests: Utility | null }>(EQUIPMENT_TYPES.map((x) => [x.code, x]));

export const isKnownEquipmentType = (type: string | null | undefined): type is EquipmentType => !!type && BY_CODE.has(type);
// The supply a type proposes for its points (a suggestion: the point's own utility always wins).
export const utilityOfEquipmentType = (type: string | null | undefined): Utility | null => (type ? (BY_CODE.get(type)?.suggests ?? null) : null);
export const roleOfEquipmentType = (type: string | null | undefined): EquipmentRole | null => (type ? (BY_CODE.get(type)?.role ?? null) : null);

// The points a new structure usually has (the new-equipment form proposes them; names are the user's to change).
export function defaultPointsOf(type: string | null | undefined): { name: "inlet" | "outlet" | "level"; measure: PointMeasure }[] {
  switch (type) {
    case "electrical_panel":
    case "transformer":
    case "generator":
    case "ups":
    case "gas_regulator":
      return [{ name: "inlet", measure: "consumption" }];
    case "water_tank":
    case "cistern":
      return [
        { name: "outlet", measure: "consumption" },
        { name: "level", measure: "condition" },
      ];
    case "silo":
      return [{ name: "level", measure: "condition" }];
    default:
      return [{ name: "inlet", measure: "consumption" }];
  }
}

// Point presets (D127): what is measured, picked instead of typed. Each knows whether it flows (consumption) or is a
// state (condition); "circuit" is numbered (Circuit 1, 2...). The names are translated by the web (pointNames.*).
export const POINT_PRESETS = {
  inlet: "consumption",
  outlet: "consumption",
  consumption: "consumption",
  circuit: "consumption",
  flow: "consumption",
  level: "condition",
  pressure: "condition",
  temperature: "condition",
} as const satisfies Record<string, PointMeasure>;
export type PointPreset = keyof typeof POINT_PRESETS;

// The presets offered for points in equipment of this type (first = the usual one).
export function pointPresetsOf(equipmentType: string | null | undefined): PointPreset[] {
  switch (equipmentType) {
    case "electrical_panel":
    case "transformer":
    case "generator":
    case "ups":
      return ["inlet", "circuit", "outlet"];
    case "water_tank":
    case "cistern":
      return ["outlet", "level", "inlet"];
    case "silo":
      return ["level", "temperature"];
    case "pump":
    case "valve":
    case "solenoid_valve":
      return ["flow", "pressure"];
    case "gas_regulator":
      return ["inlet", "pressure"];
    case "hydrometer":
    case "gas_meter":
    case "energy_meter":
    case "current_meter":
    case "flow_meter":
      return ["consumption"];
    default:
      return ["consumption", "level", "pressure", "temperature"];
  }
}

// What a device of this type usually measures (pre-selects the preset when it is installed on equipment).
export function presetForDevice(deviceType: string | null | undefined, offered: PointPreset[]): PointPreset {
  const want: PointPreset[] =
    deviceType === "level_sensor" ? ["level"] : deviceType === "pressure_sensor" ? ["pressure"] : deviceType === "energy_meter" || deviceType === "current_meter" ? ["inlet", "circuit", "consumption"] : deviceType === "hydrometer" || deviceType === "pulse_counter" || deviceType === "flow_meter" || deviceType === "gas_meter" ? ["outlet", "consumption", "flow", "inlet"] : [];
  return want.find((p) => offered.includes(p)) ?? offered[0] ?? "consumption";
}
