---
title: "Measurement model"
description: "D128/D129: sensor types decide supply; supply points, meters and devices; a measurement point is a supply point or a place that something measures; vehicles with CAN buses and GPS."
---

**Status: decided and built 2026-12-17 (with the user)**: D128 (the sensor type decides supply, the sensor is attributed,
meters, vehicles, option B), then D129 (supply points). Not built yet: `can_signals` and the CAN decoder (waiting for a
vehicle's DBC file), editing a model's inputs in /admin › Catalog, a supply point's x/y on a floor plan (its map pin is
its own position).

## The words

| Word | Answers | Lives in | Example |
| --- | --- | --- | --- |
| **Sensor type** | What kind of quantity? | `sensor_types`, synced from `packages/go-parse/record/units.go` | `energy_a_plus`, kW·h, energy / total |
| **Sensor** | Which one, on which device? | `sensors` (per org: device, type, `device_index`) | meter 12's `energy_a_plus` |
| **Reading** | What value, and when? | InfluxDB / the lake (`sensor_type` + `device_id` + time), `LAST`, rollups | 1834.2 kW·h at 10:15 |
| **Input** | Which physical port of the device? | the model's catalog (`device_model_inputs`) | pulse input 1, analog input 1, the RS-485 bus, the CAN bus |
| **Device** | A box that sends (or receives) data. The main Inventory item | `devices` | KS3000, UC100, UC300, WS101, a weather station, a radio hydrometer |
| **Meter** | An instrument that measures and sends nothing; wired to a device's input | `assets` category `meter` + an Inventory item | a hydrometer without radio, an RS-485 energy meter, a 4-20 mA level probe |
| **Supply point** | A spot of a supply network, in a place (or inside another supply point) | `assets` category `supply` (no Inventory item) | an electrical panel, a circuit in it, a water tank, a building's water entrance |
| **Measurement point** | Not a record: the state of a supply point (or a place) that something measures | a device installed at it / a meter standing at it | QGBT-A once its KS3000 is installed |
| **Vehicle** | A mobile carrier of devices; its position comes from GPS | `assets` category `vehicle` + an Inventory item | a car, a race car, a tractor |

"Channel" is no longer a general word: it stays only inside `modbus_channels` (a Modbus sensor's register mapping, D109).
"Equipment" is what is none of these (valves, pumps, lab PCs, machines) until they are defined. "Installation" is only
the act of installing a device (D86): its history, its panel.

## The rules

- **The sensor type decides supply** (`supply_utility`, `supply_role`), never the device model: one model can measure by
  itself and read a meter at the same time (a KS3000: its own energy, plus pulses from a hydrometer).
- **The sensor is attributed**, not the type: a three-phase meter has the same type three times, a UC100 can carry two
  meters that both report `energy_a_plus`.
- **A reading belongs to the supply point where its measuring element is.**
  - A **built-in** sensor (the device measures by itself) belongs to the supply point the device is installed at.
  - A sensor on an **input wired to a meter** belongs to the supply point the meter stands at, wherever the device is.
  - A sensor whose type is not supply (a button, a temperature) is attributed only when wired to a meter (a generator
    controller's fuel level follows the controller); otherwise it stays the device's.
- **Supply is measured at supply points, never straight in a place (option B).** A device that measures energy, water or
  gas by itself can't be installed in a room, a floor or a building: the installation route answers 409
  `needs_supply_point`, and Devices › Installation offers a new supply point there (type, name, code) and installs the
  device at it in one step. Rooms and floors take the other devices (an air sensor, a people counter, a pulse counter
  wired to a meter elsewhere): **a place with a device is measured too**, just not as supply.
- **A panel's circuits are supply points inside the panel** (QGBT-A › Circuit 1), each with its own device and history.
  A tank's level and its outflow are told apart by the sensor's role (condition vs. total), not by separate nodes; a
  supply point whose only readings are a state can be marked `condition` (never fed, never feeding, never summed).

| Case | Records | Where the readings go |
| --- | --- | --- |
| Hydrometer without radio + EM300-DI | meter (hydrometer) at the supply point "Entrance A"; device (EM300-DI) wired to it on its pulse input | Entrance A |
| Hydrometer with radio | one device installed at the supply point | that supply point |
| KS3000 in Panel W, its pulse input wired to a hydrometer at Entrance A | one device at Panel W; one meter at Entrance A | energy at Panel W, pulses at Entrance A |
| UC100 with two RS-485 meters | one device at Panel W; two meters on its RS-485 bus, each at its circuit | each meter's supply point |
| Weather station, WS101 button, air sensor | one device installed in the place | the device and the place; never in a supply tree |

## How things are created (the screens)

| To create | Where | What happens |
| --- | --- | --- |
| A supply point (a panel, a tank, a water entrance) | **Places › a place › What's here › + Supply point** (type, name, code), or **Energy / Water › Supply › Add a supply point** | `POST /api/registry/v0.1/supply-points` |
| A circuit inside a panel | the panel's card in What's here › **Circuit inside** | a supply point inside the supply point |
| A measured supply point | the supply point's card › **Install a device**, or the device's **Installation** panel (Devices, Inventory) | the device is installed at it; its sensors are attributed |
| A supply point and its device at once | the device's Installation panel: pick the place; for a device that measures supply it asks for the new supply point | `PUT .../devices/:id/installation {asset_id, supply: {name, type, code}}` |
| A meter (a hydrometer without radio) | **Inventory › New equipment** (type hydrometer), then its item › **Install at a supply point** | a meter standing at that supply point |
| A device's input wired to a meter | the device's **What it measures** panel › input › wired to | `PUT .../devices/:id/inputs/:input {meter_id}` |
| What feeds what | the supply point's card › **Supply**, or Energy / Water › Supply | `PUT .../supply-points/:id/supply {utility, fedBy, serves, measure}` |

## Meters: models and settings (D130)

- **The meter catalog** (`meter_models`, platform-wide, vendors shared with the device catalog): vendor, model, what it is
  (`energy_meter`, `hydrometer`...), utility, **interface** (`rs485` / `pulse` / `analog` / `mbus`) and, for RS-485, its
  default serial settings and its UC100 register profile (`apps/api/src/modbus/profiles.json`, from the UC100 workbook).
  Seeded: Kron Mult-K Série 2 and Mult-K NG (8N2, 9600), Schneider PowerLogic PM810MG and PM5500, ABB ETE-30 (the meter the
  UC100 list calls ETE-50; 8N2, 9600, to confirm), Saga Woltmann DN80 and Elster V170 (pulse). Register maps and pulse
  constants are never typed from memory. Platform admins edit the catalog in **/admin › Catalog › Meter catalog**.
- **Each meter's settings** (`meter_configs`, in its Inventory item › **Meter settings**): its model, serial number, and
  for RS-485 its **Modbus slave id** and serial settings (override the model's) and, for some models, its ratings. The
  item also says who reads it.
- **A pulse hydrometer's litres per pulse is its model's** (`meter_models.liters_per_pulse`), fixed and shown read-only on
  the meter: Saga Woltmann DN80 = 1000 L per pulse, Elster V170 = 1 L per pulse. Pulses are stored as sent (`pulse_count`);
  only dashboards and the supply balance turn them into m³. A meter that reports m³ itself keeps that value.
- **Connecting a UC100 to a meter**: the UC100's device view › Meters on the RS-485 bus › **Add meter** › *Meter*: a new
  one, or an existing meter -- its model picks the register profile, its slave id and supply point are filled in, and its
  serial settings are checked against the bus's (one RS-485 port, one setting). The meter then remembers its slave id. A
  UC100 reads several meters, one slave id each.
- **Ratings (ABB ETE-30)**: some models report relative to the meter's own configuration -- the ETE-30's register map (from
  the workbook, every register *inferred*: function code 03/04 and the address offset still to validate) gives
  raw × primary / 16384 for current, voltage and power, raw / 16384 for the power factor and raw × 50 / 8192 for the
  frequency. The meter's **ratings** (its primary current with the CT ratio, voltage and power, in Meter settings) are
  multiplied into each channel's scale when a UC100 connects; without them the UC100 refuses to plan it. Its split
  energy registers (MWh / kWh / Wh fields) and the Q / S unit selector are not mapped yet.
- **A meter has one utility**, from its model or type. A box that measures two utilities is two meters at two supply points.
- **Litres per pulse in the balance**: a pulse counter wired to a meter counts that meter model's litres per pulse before
  the Water settings' per-device value.
- **Native totalizers**: a meter that reports its own total water volume uses `water_volume` (m³, water / total);
  `water_flow` stays the EM300-DI's (its history keeps the name).
- Not built yet: a quantity rotation over a UC100's meters (to be designed: each step rewrites the UC100's channels by
  downlink), the ultrasonic SS-4 / SS-16 (their interface and register map are needed).

## Vehicles and drones

A vehicle is not a supply point, a meter or equipment: it is a **carrier** that moves.

- **Category `vehicle`** in the tree, with an Inventory item (it is property). Its parent is its **home place** (garage, hangar): where it
  belongs and where it is shown when there is no recent position.
- The boxes in it are **devices installed in it**, through the same installation route as everywhere (D100), so swapping a data logger or a
  tracker keeps the vehicle's history (`device_installations`).
- **Its sensors are never attributed to a supply tree**: supply needs a supply point. A charger at a supply point (D60) is supply; the car it
  charges is not.
- **Position = GPS.** The newest `latitude` / `longitude` (`LAST`) among the devices installed in it; older than 24 h, it is shown at its
  home place. Nothing is copied into the tree's coordinates.
- **ECUs and the CAN bus.** The data logger on the bus is the device; the CAN bus is one of its inputs (kind `can`); each ECU is a **bus
  node** (its name and source address), not a meter and not an Inventory item. Each decoded signal is a sensor, mapped by a `can_signals`
  row (bus, frame id, ECU, signal, start bit, length, byte order, factor, offset) like `modbus_channels`. Signal definitions come only from
  the vehicle's DBC file, never typed or guessed. This is also the step that moves vehicle telemetry onto the NATS pipeline (D85).
- **Drones stay devices** (D55): the aircraft is one box with its own GPS, attitude and battery.

## Database

| Change | What |
| --- | --- |
| `sensor_types.supply_utility`, `supply_role` | from the vocabulary (`units.go`): utility energy / water / gas / `any` (takes its meter's) / none; role `total` / `rate` / `condition` / none |
| `device_model_inputs` | a model's ports: kind `pulse` / `analog` / `digital` / `rs485` / `can`, and the sensor types each can produce (built in = no row). Filled only from decoders, profiles and manuals |
| `assets.category` | `place`, `supply`, `meter`, `vehicle`, `equipment` (D129: `installation` and `point` became `supply`) |
| `assets.utility`, `assets.measure` | a supply point's utility (from its type, else claimed by the first sensor attributed to it) and `condition` for one that only reports a state |
| `sensors.asset_id`, `meter_id`, `input` | the supply point a sensor is attributed to; the meter wired to its input |
| `sensor_attributions` (`supply_id`, `supply_name`, `meter_id`) | time ranges kept by a trigger on the sensor's attribution, so swaps keep history |
| `supply_links` (`supply_id`, `fed_by`), `supply_serves` (`supply_id`, `place_id`) | the supply tree (D108), renamed from `point_supply` / `point_serves` |
| `can_signals` (not built) | the CAN mapping of a sensor (above) |
| Readings | unchanged: no new InfluxDB tags. A supply point's history is the readings of the sensors attributed to it during each range |

## Code

- One function decides attribution: `apps/api/src/measure/attribute.ts` `attributeDevice` (called by the installation route, input wiring,
  UC100 Add meter and a meter's move, `attributeMeter`); `builtInUtilities` for option B.
- One way in per node: `registerSupplyPoint` (and `registerEquipment` delegates supply types to it), `registerPlace`, `registerEquipment`
  (meters, vehicles, equipment), `registerDevice`.
- Routes: `POST /api/registry/v0.1/supply-points`, `PUT .../supply-points/:id/supply`, `GET .../supply` (`supplyPoints`),
  `GET .../supply/balance`, `GET .../supply/live`, `GET .../devices/:id/measures` (`supplyPoint` per sensor).
- Types: `@zc8/types` `EQUIPMENT_TYPES` roles `supply` / `meter` / `transmitter` / `vehicle` / `other`, `categoryOfType`.

## Sensor types and supply

Every type not listed: no utility, no role.

| Sensor types | Unit | Utility | Role | Note |
| --- | --- | --- | --- | --- |
| `energy_a_plus` | kW·h | energy | total | active energy imported: the balance |
| `energy_a_minus` | kW·h | energy | total | active energy exported (generation) |
| `energy_q_plus`, `energy_q_minus`, `energy_s_total` | kvar·h, kV·A·h | energy | total | reactive / apparent: shown, not in the kW·h balance |
| `power_p_total`, `power_p1..3`, `power_q_total`, `power_q1..3`, `power_s_total`, `power_s1..3` | W, var, V·A | energy | rate | |
| `voltage_*`, `current_*`, `frequency`, `power_factor*` | V, A, Hz | energy | condition | |
| `frequency_bus` | Hz | energy | condition | the generator busbar's frequency: a transfer panel's bus side (DSE8660 MKII profile, via a UC100) |
| `fuel_level`, `engine_speed` | %, r/min | none | none | the generator's own (DSE8610 MKII profile) |
| `horimetre` | h | none | none | the KS3000's own hour counter |
| `water_flow` | m³ | water | total | named flow, but a cumulative volume (EM300-DI: pulses × conversion) |
| `water_volume` | m³ | water | total | a meter's own totalizer (an ultrasonic hydrometer over RS-485) |
| `water_level` | m | water | condition | unit not verified yet |
| `water_pressure` | raw | water | condition | uncalibrated |
| `pulse_count`, `c1_count`, `c2_count` | count | any | total | a counter takes its meter's utility; with no meter, not supply (KS3000 EDP-1/2 = `c1_count` / `c2_count`) |
| `current_loop`, `voltage_input` | mA, V | any | condition | an analog input: the probe (meter) gives utility and scaling |
| `pulse_conv`, `water_conv` | | none | none | configuration, not readings |
| `press_count`, `motion_count`, `people_*`, `wl_*`, `digital_output` | | none | none | buttons, people, WebLab rigs, a relay's state |
