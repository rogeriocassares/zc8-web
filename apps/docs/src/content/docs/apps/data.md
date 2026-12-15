---
title: Devices and data
description: The Devices app, the Sensor map, Live, Alerts and Reports — how data gets in and how people read it.
---

## Devices

`/{org}/devices` is the organization's registry. Everything else reads from it.

| Tab | What it holds |
| --- | --- |
| **Devices** | **One table of every device** (D101): model, serial or DevEUI, team, visibility, where it is installed, last activity; filter by group. Opening one shows its **device view**: identity and connection, installation, **sensors** (one row per measurement it sends, with unit and visibility), **Modbus channels** (for a Modbus controller: which register is which sensor), **groups** (Manage groups creates them). Places are seen in Places, equipment in Inventory -- each with its measurement points. **Needs a look** filters the ones never heard, silent for 7+ days or with no location. **Analyze** opens its data in Data analysis. Its **Installation** panel (Edit) is where it is installed, moved or removed -- the same panel Inventory and Places use (D100). **New device** asks for vendor and model; the model decides how it connects (LoRaWAN, MQTT, HTTP, NATS, camera, recorder, aircraft) and which fields to fill. |
| **Provisioning** | *Owners/admins*, in the table's last columns: team, visibility, enable/disable and the device's **credential** -- also in its device view (**Issue credential**: the token is shown once; for a KS-3000 Wi-Fi, with what to type in the meter). LoRaWAN devices and gateways get none: they send through their network server (D111). |
| **LoRaWAN** | **The mirror of each network server:** its devices, gateways, registration and commands, under each ChirpStack or ThingPark connection. |

**How data arrives:**
1. A device publishes over one of its connections.
2. zc8 **decodes it once**, using the model's decoder.
3. The reading is stored in InfluxDB and published live.

Device **kinds**: end device, gateway, camera, recorder (its channels are child devices) and aircraft.
**Commands** to LoRaWAN devices go out one downlink per uplink, and each is checked by the next uplink.

## Sensor map

`/{org}/maps` shows the campus on a satellite map: every asset with coordinates, and its devices' latest
values. Layers:
- **sensors;**
- **water and energy flows:** directed edges between buildings, animated by their meter (the old Flow Map);
- **Facilities requests:** red, yellow and green pins;
- **aircraft** from Drones.

Managers place assets and edit flows.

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
