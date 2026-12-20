// What a box is (D126; roles D128/D129): one list for things in Inventory, supply points and device models (the catalog's
// equipment_type), so a KS3000 (a device) and a Mult-K behind a UC100 (a meter) are both an `energy_meter`. The role
// decides the tree category a new one gets (categoryOfType):
//   supply       -- a supply point (D129): a spot of a supply network in a place -- a panel, a circuit in it, a tank, a
//                   water entrance. Devices are installed at it, meters stand at it; it is measured while one is there.
//   meter        -- measures (sends nothing by itself; a device of such a model is a meter that transmits)
//   transmitter  -- a device that reads meters through its inputs: a pulse counter, a Modbus gateway
//   vehicle      -- a mobile carrier of devices (its position = their GPS)
//   other        -- equipment that is none of these (valves, pumps, PCs, robots), defined later
// A supply point's utility (assets.utility) starts from `suggests` and is otherwise taken from the sensors attributed to it.
export type Utility = "energy" | "water" | "gas";
export type EquipmentRole = "supply" | "meter" | "transmitter" | "vehicle" | "other";
// D127: what a supply point measures -- consumption flows (supply tree, balance), a condition is a state (never summed)
export type SupplyMeasure = "consumption" | "condition";

export const EQUIPMENT_TYPES = [
  // supply points -- `measure` (D127/D133) comes from the type: consumption flows (fed by / serves / balance), a condition
  // (a level) is a state, never summed
  { code: "electrical_panel", role: "supply", suggests: "energy", measure: "consumption" }, // QGBT, QD
  { code: "circuit", role: "supply", suggests: "energy", measure: "consumption" }, // a circuit in a panel (a supply point inside the panel)
  { code: "transformer", role: "supply", suggests: "energy", measure: "consumption" },
  { code: "generator", role: "supply", suggests: "energy", measure: "consumption" },
  { code: "ups", role: "supply", suggests: "energy", measure: "consumption" },
  { code: "water_entrance", role: "supply", suggests: "water", measure: "consumption" }, // a building's water entrance
  { code: "water_branch", role: "supply", suggests: "water", measure: "consumption" }, // a pipe or riser feeding a building or floor
  { code: "water_tank", role: "supply", suggests: "water", measure: "condition" }, // a reservoir: tank or cistern (its level)
  { code: "gas_regulator", role: "supply", suggests: "gas", measure: "consumption" },
  // meters: stand at a supply point
  { code: "energy_meter", role: "meter", suggests: "energy" }, // kWh / power analyzer: KS3000, Mult-K
  { code: "current_meter", role: "meter", suggests: "energy" }, // amps only: CT clamps, current sensors
  { code: "hydrometer", role: "meter", suggests: "water" }, // LoRaWAN or mechanical
  { code: "gas_meter", role: "meter", suggests: "gas" },
  { code: "flow_meter", role: "meter", suggests: null },
  { code: "level_sensor", role: "meter", suggests: null },
  { code: "pressure_sensor", role: "meter", suggests: null },
  // transmitters (devices): read meters through their inputs
  { code: "pulse_counter", role: "transmitter", suggests: null }, // EM300-DI: counts for the meter it is wired to
  { code: "modbus_gateway", role: "transmitter", suggests: null }, // UC100: reads RS485 meters
  // vehicles
  { code: "vehicle", role: "vehicle", suggests: null },
  // other equipment
  { code: "pump", role: "other", suggests: null },
  { code: "valve", role: "other", suggests: null },
  { code: "solenoid_valve", role: "other", suggests: null },
  { code: "weather_station", role: "other", suggests: null },
  { code: "computer", role: "other", suggests: null }, // D107: a lab PC
  { code: "robot", role: "other", suggests: null },
] as const satisfies readonly { code: string; role: EquipmentRole; suggests: Utility | null; measure?: SupplyMeasure }[];

// The tree category a new thing of this type gets (D128/D129): supply points, meters, vehicles; the rest equipment.
export type ThingCategory = "supply" | "meter" | "vehicle" | "equipment";
export function categoryOfType(type: string | null | undefined): ThingCategory {
  const role = type ? BY_CODE.get(type)?.role : undefined;
  return role === "supply" ? "supply" : role === "meter" ? "meter" : role === "vehicle" ? "vehicle" : "equipment";
}

export type EquipmentType = (typeof EQUIPMENT_TYPES)[number]["code"];
export const EQUIPMENT_TYPE_CODES = EQUIPMENT_TYPES.map((x) => x.code) as [EquipmentType, ...EquipmentType[]];
const BY_CODE = new Map<string, { code: string; role: EquipmentRole; suggests: Utility | null }>(EQUIPMENT_TYPES.map((x) => [x.code, x]));

export const isKnownEquipmentType = (type: string | null | undefined): type is EquipmentType => !!type && BY_CODE.has(type);
// The supply a type proposes (a suggestion: a supply point's own utility always wins).
export const utilityOfEquipmentType = (type: string | null | undefined): Utility | null => (type ? (BY_CODE.get(type)?.suggests ?? null) : null);
export const roleOfEquipmentType = (type: string | null | undefined): EquipmentRole | null => (type ? (BY_CODE.get(type)?.role ?? null) : null);

// D133: what a supply point of this type measures -- from the type, never chosen; null = not a supply type (or none given).
export function measureOfType(type: string | null | undefined): SupplyMeasure | null {
  const x = type ? EQUIPMENT_TYPES.find((e) => e.code === type) : undefined;
  return x && "measure" in x ? x.measure : null;
}
