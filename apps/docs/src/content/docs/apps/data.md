---
title: Devices and data
description: The Devices app, the Sensor map, Live, Alerts and Reports — how data gets in and how people read it.
---

## Devices

**Inventory › Devices** (`/{org}/inventory?tab=devices`, D133) is the organization's registry. Everything else reads from it. An organization with Devices but not Inventory sees only this tab; Live data is in the Live app.

| Tab | What it holds |
| --- | --- |
| **Devices** | **One table of every device** (D101): model, serial or DevEUI, team, visibility, where it is installed (Location), last activity and **last values** (its decoded measurements); filter by group. Opening one shows its **device view**: identity and connection, installation, **sensors** (one row per measurement it sends, with unit and visibility; a model whose sensors are all built in takes no new ones), **Modbus channels** (only for a Modbus controller -- UC100, UC300, UC501: which register is which sensor), **groups** (Manage groups creates them). Places and their supply points are seen in Places (What's here), meters, vehicles and equipment in Inventory. **Needs a look** filters the ones never heard, silent for 7+ days or with no location. **Analyze** opens its data in Data analysis. Its **Installation** panel (Edit) is where it is installed, moved or removed -- the same panel Inventory and Places use (D100). **New device** asks for vendor and model; the model decides how it connects (LoRaWAN, MQTT, HTTP, NATS, camera, recorder, aircraft) and which fields to fill. |
| **Provisioning** | *Owners/admins*, in the table's last columns: team, visibility, enable/disable and the device's **credential** -- also in its device view (**Issue credential**: the token is shown once; for a KS-3000 Wi-Fi, with what to type in the meter). LoRaWAN devices and gateways get none: they send through their network server (D111). |
| **LoRaWAN** | **The mirror of each network server:** its devices, gateways, registration and commands, under each ChirpStack or ThingPark connection. |

**How data arrives:**
1. A device publishes over one of its connections.
2. zc8 **decodes it once**, using the model's decoder.
3. The reading is stored in InfluxDB and published live.

Device **kinds**: end device, gateway, camera, recorder (its channels are child devices) and aircraft.
**Commands** to LoRaWAN devices go out one downlink per uplink, and each is checked by the next uplink.

**The device form (D141):** every device shows its identity and, on LoRaWAN, its network server; a NATS credential only for devices that talk to NATS themselves (not LoRaWAN). A device that only reads meters -- a UC100, a pulse counter -- is installed **with its meters**: its form is the meters it reads (*Meters on the RS-485 bus*, or the pulse inputs) and where they stand; its sensors and channels come from them. **Installed at (D144)** is a meter, never a place; D155: the meters are attached at their supply point in **Places** (the supply point's *Meters* › the meter › *Who reads it*) -- the Devices form lists them. A meter has **one reader** (the UC100 is the Modbus master, its meters the slaves -- two masters on one meter collide on the bus); a reader may read many meters. Other devices keep their installation, with sensors and Modbus channels folded away.

## Sensor map

`/{org}/maps` shows the campus on a satellite map: every asset with coordinates, and its devices' latest
values. Layers:
- **sensors;**
- **water and energy flows:** directed edges between buildings, animated by their meter (the old Flow Map);
- **Facilities requests:** red, yellow and green pins;
- **aircraft** from Drones.

Managers place assets and edit flows.

**Layers as chips (D136):** the layers are chips across the top of the map, as in Google Maps -- Sensors, Places,
Energy, Water, Cameras, Requests, Vehicles, Heat, each with its count; a click turns one on or off, the arrow on a
chip opens its options (Sensors: sensor types and groups; Energy: Voltage / Current / Power; Heat: the metric). The
managers' buttons that still belong here (report a problem; edit flows while they aren't drawn from the supply tree) follow
the chips (D138: no live-status, *flows from the supply tree* or *place cameras* chips any more), all on one
line: **<** and **>** slide it when it doesn't fit (D137). **Map | Satellite** is the square tile in the bottom-left corner, as in Google Maps (in 3D it turns the labels on or off; D139). 2D | 3D, tilt and *Set as default view* are in the bottom-right corner; the page fits the window, so they never need a scroll. A chip's options open right under it, above the side panels, which are narrow so the map comes first. Supply point names on the flow lines show only from zoom 18 (a dot before), and in 3D the flows move too: dots travel along each line in its direction, faster on a live line.

**Buildings group their devices (D136):** a device inside a building that has a map pin is not drawn on its own: it
is counted on the building's pin. Clicking the pin opens the building:
- **left:** the building's floors, rooms and zones, each with how many devices are in it;
- **right:** the picked place's numbers -- only the ones it has (D139: temperature, humidity, CO₂, people, occupancy, power... of the building, a floor or a room) -- its **supply points** with every reading their meters have now (power, current, voltage, power factor, energy, flow, level...; D141) and its devices, grouped by
  floor and room, each with its last values; a device opens its charts, numbers and commands in the same panel.
The open building's devices show on the map again, spread inside it. With no building open, the left panel is the
whole **Places tree** (with a search); clicking a place **flies the map to it** (its outline, its pin, or the nearest
place above it with one) and opens its building, or the place itself outside buildings. The panel can be hidden and
brought back with the **Places** button. When the picked place -- or the floor or building above it -- has an engineering plan (uploaded in Places), a **Plan** button opens it over the map, between the panels: rooms coloured by a metric (only the ones it has), devices on it; a room opens that room, a device its charts. On the **Energy** layer the lines show **Power** (kW) or **Current @ Voltage** (*50 A @ 220 V*: the phases summed, else the average current; the line-to-neutral voltage, else line-to-line).

**Place views and travelling (D144):** a site or building can have the **organization's view** -- whoever may edit the place picks it, frames it (2D or 3D, tilt and heading included) and clicks **Save as {place}'s view** (bottom right); everyone then flies there with that camera, and the map opens on the first site's view. **Set default** stays your own (this browser) and wins over the organization's opening view. The map **travels** between places: nearby it pans and zooms in in one move; to a site far away it rises, crosses and comes down (in 3D, up over the midpoint and down onto the place).

## Live

`/{org}/live` lists everything arriving right now, by device, asset or sensor. Click a reading to pin its
real-time chart at the top. The charts use the same chart group as every other app: zoom and pan, a linked
cursor, and detail loaded on zoom.

## Alerts

`/{org}/alerts` (the Alerts & Reports workspace). A **rule** watches one device's readings, optionally one sensor:
- **live rules** check every new reading;
- **query rules** check every few minutes on an aggregate (average, min, max, sum, increase, count, last) over a window, against a limit or as a % change from the previous window.

When a rule starts **firing** it opens an event and notifies:
- by **e-mail** to the rule's addresses;
- **in the platform:** owners, admins and the author.

A cooldown stops repeats. The `agent_offline` mode watches the field agents (Kiosk players, TV agents,
lab PCs) instead of a sensor.

The **site problem** mode (owners and admins) watches managed sites (D84): offline, data waiting to be sent,
disk full, a failed update, or behind the latest release.

Tabs: Overview, Rules, History.

## Reports

`/{org}/reports`. Server-rendered **PDF or spreadsheet** reports from templates over any selection of assets,
devices and sensors:
- **energy statement:** kWh and cost, utility-bill layout;
- **water statement:** m³;
- **data report:** statistics, trend charts, optional raw readings;
- **alerts report.**

Each one can be downloaded, e-mailed or **scheduled** (daily, weekly, monthly, in the organization's local
time). Scheduled work runs on one API replica at a time (the background-job leader).

## Data analysis

`/{org}/analysis` (D89–D91, D100): **the one place to explore data**, in two modes (each shown when the organization's plan has it):

- **Builder** (was Devices › Query): pick sensors, a period and a format -- chart, table, CSV, Parquet, PDF -- over the time-series API. A device's **Analyze** link opens it with that device's sensors picked; **Open in SQL** carries the selection over.
- **SQL:** **SQL over every reading the organization keeps**, for years, in the data lake.

| Part | What it does |
| --- | --- |
| **Tables** | `readings` (every reading: device, sensor type, time, value, team, asset), `devices`, `installations` (where each device was, and when), `assets`, `teams`, `device_models`, `sensor_types` (with their **SI units**). Click a column to insert it. Only the organization's own data is visible. |
| **Query** | One SELECT (DuckDB's SQL). **Run** (Ctrl/⌘ + Enter) shows up to 10,000 rows; **CSV** and **Parquet** download the whole result (up to 5 million rows). **Examples** start you off: daily averages, readings per asset, silent devices, hourly min/avg/max. |
| **Usage** | This month's data scanned and downloaded against the plan's allowance (pay as you go, D91). |

The same SQL works from scripts with a secret key that has the `lake` scope (`POST /api/v1/lake/sql`; Administration › Developers has examples).

**Modbus channels:** a Modbus controller (UC100, UC300) sends channel numbers, not quantities. Its readings are stored only for the channels configured on the device's **Modbus channels** tab, each as its sensor's type. Readings from unconfigured channels are dropped and counted.
