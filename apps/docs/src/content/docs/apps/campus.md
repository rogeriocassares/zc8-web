---
title: Campus operations
description: Energy & Water, Places, Facilities, Inventory, Safety and xEV Charging as they work today.
---

## Energy & Water

A workspace with two apps.

**Energy Center** (`/{org}/energy`) reads the electrical meters: devices sending a kWh counter
(`energy_a_plus`) or total active power.

| What it shows | How it's computed |
| --- | --- |
| **Consumption** | Per local day, from counter increases (resets ignored). |
| **Demand** | Power averaged per **15 minutes** and summed across meters (the utility's billing window); month peak. |
| **By sector** | Each meter's top-level place. |
| **Power quality** | Latest voltages, currents, power factor and frequency. |
| **Cost** | kWh × tariff, projected to month end; 6 months of history. |

**Aqua Center** (`/{org}/water`):
- **hydrometers:** pulse counters, converted to m³ with each meter's liters per pulse;
- **tanks:** level in %, volume and low/high status once capacity is set;
- daily consumption against last month, consumption by building, flow over the last hour, a tank wall with 24 h trends.

How they work:
- **Fast loading:** both centers load in parts:
  - the live part;
  - closed days, from daily rollups stored in PostgreSQL and cached in the browser;
  - months.
- **Charts tab:** one chart per place or supply point.
- **Supply points (D129):** a **supply point** is a spot of the energy, water or gas network in a place -- an electrical panel, a circuit inside it, a water tank, a building's water entrance. Devices are installed at it, meters stand at it, and from then on it is **measured** (a *measurement point* is that state, not a separate record). Swapping the device keeps the supply point's history and totals. Create them in **Places › What's here › + Supply point**, or here in **Supply › Add a supply point**.
- **Supply tab (D108):** what feeds what, separate from where things are. Each supply point has a **utility** (energy, water, gas), the supply point that **feeds** it (the main inlet feeds a floor panel, the panel feeds its circuits) and the **places it serves** (a circuit -> the rooms it supplies). The tab shows the tree with each supply point's live value and this month's consumption, and the **unmetered** share at every level (a supply point's consumption minus the ones below it); a warning means the ones below add up to more than their parent -- a wrong meter, multiplier or wiring. Supply points still unlinked are listed below to wire. **Add a supply point** asks where it is (a place, or a supply point: then it is a circuit inside it, fed by it), what it is (type, name, code) and the **meter** that measures it (D137); what feeds it is set by dragging it in the tree. **Edit** (on every row) changes its name, code and type -- the type decides the utility (energy is energy, water is water, gas is gas) and what it measures -- and its **meters**: only meters are offered, an Inventory meter (a KRON Mult-K NG, a hydrometer) or a device that is a meter (a KS3000), never the device that only reads one. An Inventory meter shows who reads it (*Read by UC100 … #3*) or a warning; **Who reads it** picks the device and opens, in place, the UC100's *Add meter* with this meter chosen, or the pulse inputs to wire. The data comes from that device but is kept as the meter's, at the meter's supply point -- swap the UC100 and the meter's history stays. The places a supply point *serves* aren't edited anymore (they were only displayed; nothing summed them). **Drag and drop (D134):** drag a supply point onto another to have it fed from there, above or below one to put it beside it in that order, or onto the header to move it to the top; an unlinked one dropped into the tree takes the tab's utility. Rewiring keeps the past: links are kept with dates. **Who edits supply:** the owners and admins, the leads of the supply point's team, and the **managers of the app** -- a team granted Energy (electricity, gas) or Water as *manager* in Administration › Teams. A supply point measured through a controller's channel (a UC100 reading a meter over RS-485) counts like a device installed there (D109).
- **Consumption and condition (D127):** a supply point measures either a **consumption** -- it flows (kWh, m³): something feeds it, it serves places, it adds up in the balance -- or only a **condition** -- a state of where it is (a tank's level, a line's pressure): listed under **Conditions**, never feeding, never serving, never summed; it may **hang on the chain** (D135): fed by a water point (a reservoir filled from the entrance or a branch), so the map draws its line, while the balance stays the consumption points'. Which one comes from the supply point's **type** (D133), never chosen: a **reservoir** (tank or cistern) measures its level -- a condition; every other type a consumption. Only a supply point without a type is set by hand.
- **What is measured (D128/D129):** whether a reading is supply comes from its **sensor type** (energy in kWh, water volume, a tank's level...), never from the device's model. A device's **built-in** sensors measure at the supply point it is installed at: install a KS3000 at a panel and its energy is that panel's. A device that measures energy, water or gas by itself always goes to a supply point -- installing it straight in a room is refused, and its Installation panel offers to create the supply point there. A **meter** measures and sends nothing (a hydrometer without radio, an RS-485 meter, a level probe); it stands at a supply point and a device's **input** is wired to it -- in the device's **What it measures** panel -- so a pulse counter at the panel, wired to a hydrometer at the water entrance, counts water at the entrance. Sensors that aren't supply (a button, a temperature) stay the device's, and a room with such a device is measured by it too. **Vehicles** carry devices: their home is a place and the map shows them where the newest GPS fix of their devices says.
- **The map's flow lines** are drawn from the same supply tree once it exists (D135). A supply point stands where the sensor map puts it: on its device's marker when something measures it -- so the lines run through the measurement points -- else at its place's position (the place's coordinate or a spot inside its outline). Water lines show live m³/h and reach the reservoirs hanging on the chain. With the **Energy** layer on, its options pick what its lines show: **Power** (total active power, kW) or **Current @ Voltage** (*50 A @ 220 V*, D139); the choice is remembered in the browser.
- **Teams:** `?team=` shows a team's slice.
- **Who does what:** operators create alerts and reports; managers change settings (tariff, liters per pulse).

## Places

`/{org}/places` (Places workspace, with Facilities).

- **Places (D93):** Places is where the organization's **place tree** is made, and only here, by its managers: **sites** (a campus), **buildings**, **floors**, **rooms**, **zones** and **outdoor areas** (a soccer field, a crop field, a parking lot). Inventory, Irrigation and the other apps pick from this tree. A room's sensors and a hallway's motion sensor are installed there (a floor's panel is a supply point inside it, shown with its name), and values roll up from rooms to floors to buildings.
- **Edit several at once (D114):** **Select places** on top of the tree, tick them (or "+ the N inside" the open place) and **Edit**: owning team, where they are, area, and for rooms, zones and areas their use, capacity and booking -- every field keeps each place's value unless you change it, and the change goes to all of them or to none.
- **Spaces (D94):** a space is a place people use -- a room, a zone or an outdoor area. It has a use (classroom, lab... sports field, parking, garden, crop field), a capacity and booking: a soccer field is booked like a room.
- **What's here (D129):** every place's page lists, each with how to fill it: its **supply points** (one card each: code, name, type, utility, *measured* or *not measured yet*, its devices and meters, the circuits inside it; from the card: **Install a device**, **Circuit inside**, **Supply** links, **History**, **Name / code**, **Delete**); the **devices installed in this place** itself (an air sensor, a people counter: the place is measured by them); and the **meters, vehicles and equipment** kept there. **+ Supply point** creates one (type, name, code). **+ Add here** searches the organization's devices and things -- the ones in no place first -- and puts the chosen one here (or moves it here, saying where it is now). **Remove** takes a thing out of the place; **Uninstall** takes a device out. Every change keeps its history (placements, device installations).
- **Meters on equipment, picked not typed (D127):** **Meter** on an equipment row in What's here (or a device's **Installation**) installs a device into it and asks what it measures: one of its existing points, a new one from the presets of its type (a panel: Inlet, Circuit n, Outlet; a tank: Outlet, Level, Inlet; a pump or valve: Flow, Pressure; a silo: Level, Temperature), or a name of your own. The point is made with what it measures (a consumption or a condition) and the supply its type suggests, or reused when one of that name is already there; a room's sensor goes directly in the room.
- **Heat (maps and plans):** the Sensor map's **Heat** layer colors every place that has a position (its pin or its outline) by a value -- temperature, humidity, CO₂ and the other Places metrics -- with the same good / warning / bad bands as the Places chips; rooms without a position count in the place above them (2D map). On a floor plan each device placed on it shows its own value: a colored dot with a halo and its reading, so several sensors in one room read as a heat field.
- **Pin and outline (D94, D105):** sites, buildings and outdoor areas have a **pin** and can have an **outline** on the satellite map. **Pin** mode: click to put the pin, drag it to move it. Until you place it by hand, the pin sits in the middle of the outline. **Outline** mode: click to add corners, drag to move them, click a corner to select it and **Delete corner**; **Undo / Redo** every change (Ctrl/⌘+Z), **Clear**, **Fit**. The map opens fitted to the outline. A new place inside another opens on that place, with its outline drawn as a guide. **Search an address** (top right of the map) goes there; in Pin mode the pin goes there too. It uses the Google Maps key with the Geocoding API enabled. The Sensor map draws outlines and pins, and places what has no position of its own (a room) inside the nearest outlined place above it.
- **Find:** the box above the tree finds a place by code (`A-2` lists A-2, A-201...) or by name.
- **Codes (D103, D125):** each place may have a **code** that identifies it while the name describes it; unique in the organization, letters and digits, parts joined by a hyphen. Codes are **formatted, not typed**. A floor has its **level**, and a room, zone or area its **number** as written on the door (`308`, `20`, `01`, an apartment `1`). Each building, or its site, picks its **numbering**. **Floor codes:** *hundreds* `W300`, *floor number* `W-3`, or none. **Room codes:** *number on the door* `W-308` / `U-20`, *floor + unit* `A-111` (floor 11, apartment 1), or none. The building's code is the prefix when it has one, so a lone residential building without one gets floors `11` and apartments `111`. The form fills the code in and keeps it in step; a code written in the name (`Bloco W` → `W`) is used when there is nothing to format. Changing a building's numbering or code, or a floor's level, updates the codes below that followed it. A code you type yourself always stays. The code is for people (labels, search, signage); links, QR codes and installations use the place's permanent id, so renumbering breaks nothing. Each code shows as a tag before the name. The tree's **Code / Name / Both** chips choose what it shows, and the tree can be widened by dragging its edge.
- **The tree (D102, D104):** **All sites** lists every place. **Drag** a place onto another: over its upper part to put it **before**, its lower part **after** (reorder, or move next to it), its middle **into** it; onto *All sites* to put a site, building or area at the top. A line shows where it lands, a ring means into. Only who may create places (org owners/admins, team leads, the org's building managers) drags, only into places they may edit; a place goes only where its kind fits (a room in a floor or building, an area in a site, building or area...), never into itself.
- **Places tab:** floor plans (uploaded images) with each room drawn on them, colored by the chosen metric: temperature, CO₂, humidity, occupancy, energy.
- **Schedule tab:** bookings of rooms and outdoor spaces.
- **Find software tab:** which lab PCs have a program installed and whether they are in use. The PCs report through `pc-agent` with a `zpc1_` token.
- **Lab PCs (D107):** a PC is the organization's property: it is created in **Inventory › Equipment** with type `computer` (its item: number, serial, cost, invoice) and put in a room there -- moving it keeps its history. A room's page lists its PCs; the room's managers, or whoever may edit the PC in Inventory, keep its hostname, OS, software list (typed by hand, or reported by the agent) and agent token. Name, room and cost are changed in Inventory.
- **Who opens it:**
  - installed for the **whole organization** (students and staff, no team needed);
  - **manager teams** (their grants) run places, plans, devices, computers and the schedule, optionally for some buildings only.

## Facilities

`/{org}/facilities`:
1. **Anyone reports** a problem with few fields: category, one line, where (map point, asset or words), urgency, photos.
2. The **facilities team triages** it: category, priority with response and resolution deadlines, duplicates, rejection.
3. It dispatches **work orders** to technicians: instructions, schedule, holds, close-out.
4. The person who reported it **follows** the request until it's closed.

Requests show as pins on the Sensor map. Tabs: Requests, Work orders, Settings (categories, deadlines).
Roles: viewers report, operators are technicians, managers run the team.

## Inventory

`/{org}/inventory` (was "Warehouse" until D81). The organization's **property
register**: one record (an **item**) per physical object the organization owns, with its **inventory number**. It is not a
stock of consumables (no quantities); a storeroom is just one of its locations.

- **Items:**
  - **inventory number:** either from the organization's own property register (the number on its printed barcode label, typed or scanned, never invented by zc8) or zc8's own sequence (prefix + number), chosen in Settings;
  - maker serial, RFID EPC;
  - status: in stock, in use, installed, maintenance, lost, retired. **In use** = lent to a *person* (checked out, with who has it and until when; it comes back with *Return*). **Installed** = mounted in a *place, supply point or equipment* in the field (no person, no due date; for a device it follows where the device is installed);
  - who holds it and until when;
  - its **cost**, recorded one item at a time, as it was bought (see Costs below);
  - the **device** or **equipment** it *is*, and where that is installed.
- **Supply points live in Places (D129):** they have no Inventory item -- they are spots of a network, not property. In Inventory, the **Measures** column says what a device or a meter measures and where ("QGBT-A · Panel A"), and a meter, vehicle or piece of equipment changes place from its item: *Install at a supply point* (a meter), *Change home* (a vehicle), *Move* (the rest).
- **Meter settings (D130):** a meter's item has **Meter settings**: its model (from the meter catalog: Kron Mult-K Série 2 / NG, Schneider PM810MG / PM5500, ABB ETE-50, Saga Woltmann DN80, Elster V170), serial number, and -- RS-485 -- its Modbus slave id and serial settings (8N2...), or -- pulses -- its litres per pulse from the emitter's label; and which device reads it. **Read by (D140):** the RS-485 settings are the meter's -- its model decides the register map; slave id, serial settings and ratings are set here. **Attach a UC100** in the meter's *Read by*: it shows the sensor types it will register (or, when that UC100 already reads the meter's slave id, the channels it adopts; channels only typed into the UC100's settings for that slave are replaced by the meter's map), and **Attach and send** registers them and sends the UC100's settings by downlink at once (Commands shows the job; the next uplinks bring the values, kept as the meter's, at its supply point). **Detach** removes them. The same panel opens from Energy / Water › Supply › Edit › a meter › *Who reads it*. On the UC100's own page, a slave read without a meter shows **Associate with a meter**: the chosen meter takes that slave id and is attached the same way.
- **One list, with filters (D126):** the **Items** tab lists everything -- **Devices** (they send their own data), **Meters** (they measure and send nothing), **Vehicles**, **Equipment** (valves, pumps, PCs) and **Other things** (tools, furniture, spare parts). Filter by kind, **type** and **supply** (energy, water, gas). The **Measures** column shows the supply points a device or a meter measures; a meter also shows the device that reads it. Open an item for its details, cost, documents and its place: one action named for what it does. On Equipment, **Group by place** shows equipment by where it stands. **New equipment** registers a meter, a vehicle or other equipment -- its item, where it stands and whether it moves; supply points are created in Places. The **Storage** tab holds cabinets, shelves and bins, each inside a place of Places; Inventory doesn't create sites, buildings or rooms.
- **Types (D126, D129):** what a box *is* comes from one list, the same for devices, things and supply points, grouped by role. The role decides what a new one becomes. **Supply points (D133):** energy -- electrical panel, circuit, transformer, generator, UPS; water -- water entrance, water branch, reservoir; gas -- gas regulator. **Supply › Add a supply point** offers only the types of its utility and picks *where* from the places tree. **Meters:** energy meter, current meter, hydrometer, gas meter, flow meter, level sensor, pressure sensor. **Transmitters** (device models that read meters): pulse counter, Modbus gateway. **Vehicles.** **Other equipment:** pump, valve, solenoid valve, weather station, computer, robot. "Other" keeps a type outside the list as written. A supply point's utility starts from its type (a panel: energy, a tank: water). A device's type comes from its catalog model (a KS3000 is an energy meter; set in /admin › Catalog).
- **One way in (D88):** a device is registered once, from the catalog's models only: in Devices, or here with **Receive device** (the same form). Inventory doesn't create devices as plain items; a device's item shows its maker, model, serial and category from Devices, read-only. Virtual devices (computed, no hardware) have no item.
- **Every device is also an item here (D86):** registering a device creates its item. With zc8's numbering it gets the next number. With the organization's own numbering it shows "to be labeled" until the label is scanned. An item received and labeled before its device was registered becomes that device when its number is given to the device (Devices: edit the device, type or scan the number).
- **One box, one record (D94):** a box that sends data is a **device**; one that doesn't is a **meter**, a **vehicle** or **equipment**; each has exactly one **item** (D128). A LoRaWAN hydrometer is a device only (its catalog model says it's a hydrometer); a pulse counter on a mechanical hydrometer is a device wired to a meter. **Places** and **supply points** (Places) are not things you own: they have no item.
- **Installation history (D86, D100):** a device is installed, moved or removed in its **Installation** panel -- one panel, the same in Devices (Edit), in Inventory (a device's item) and behind Places' What's here -- and each change records when, who and why. A device shows where it has been; a place or a supply point shows what measured it and when. When installing a device that measures supply in a place, the panel creates the supply point on the spot (type, name, code). Readings keep where they were taken: moving a sensor doesn't move its old data.
- **One source of truth for "where":** a device's item is installed where the device is installed. Moving the device moves the item (status *installed* / *in stock*). Deleting a device -- from Devices or its item from Inventory -- deletes both, and its copy on the network server (ChirpStack; ThingPark: you're told to delete it there), D143; use **Retire** to keep a unit that left service.
- **Scanning:** a USB/Bluetooth barcode reader (it types the number) or the phone camera (QR, Code 128, Code 39, EAN-13, Data Matrix) finds the item.
- **Storage:** cabinets, shelves and bins, each inside a place.
- **History:** every move is recorded.
- **Tasks (D63, D110):** the organization's **OpenProject** work packages, when OpenProject is connected: open, closed or all, what each one concerns (an item, a device, a place, a sensor), **New task** (created in OpenProject, never in zc8) and the devices **not installed yet**, each with its installation task or a button to open one. An item's sheet and a device's view list their own open tasks.
- **zc8's labels:** QR codes open `/w/{id}`, the item, for whoever may see it.
- **Costs (D98):** each item has its own cost, as it was bought: the currency (R$, US$ or €), the unit price, shipping, and tax lines (a name with a percentage, applied to price + shipping, or an amount -- e.g. II 60%, IPI 15%, ICMS R$ 120). The **exchange rate** into the organization's currency (Settings) is that of the acquisition date: zc8 fills in Brazil's Central Bank closing rate (PTAX; a weekend or holiday uses the business day before, and says which) and you can type the rate actually paid instead. zc8 keeps all of it and computes the **landed cost** (price + shipping + taxes, times the rate). Set it from the item (Cost › Set cost).
- **Installation costs (D98):** what installing an item cost -- labor, materials, travel, other -- each line in its own currency with the rate of its date, tied to the item and the place, point or equipment it went into.
- **Costs tab and installation report:** totals of the items you can see (landed cost, how many are priced, in service and lost or retired, what was paid as prices, shipping and taxes, what was paid in each currency, installation costs) and breakdowns by status, kind, category, team, place and month of acquisition; the items still without a cost, to open and price. The **installation report** gives, per place, the landed cost of what is installed there plus what installing cost; pick a place to see every item and cost line with its rate, or download it as CSV.
- **Documents (D98):** invoices, warranties and manuals -- a PDF or an image of up to 10 MB, with number, supplier, date and amount. Attach one from an item (Documents in its panel) or in the **Documents** tab, where one invoice is linked to every item it covers (by inventory number, serial or QR). The files are kept in the database with the items, behind the same access rules. The Costs tab shows how much is priced without an invoice.
- **Teams:** each team keeps its own items (`?team=`); team leads edit their team's.

## Safety

`/{org}/safety`. The safety committee (CIPA in Brazil) and the campus's safety numbers:
- **Workplace incidents** (work) and **public incidents** (visitors): the month-by-month cross of incidents by severity, KPIs, categories.
- **Monthly reports** per system.
- **Lobby panels** (`/{org}/safety/panel/work` and `/panel/public`, D76): full-screen panels for the reception TVs. From the panel page:
  - **Public link:** shown once, revocable, opens at `/s/{token}`;
  - **Show on a kiosk:** adds the panel to a Kiosk playlist.
- **Privacy:** nothing in Safety is public by itself anymore. A kiosk player may read only the panels its screens show.

## xEV Charging

`/{org}/ev`. The organization's EV chargers, run by zc8's own **OCPP** server (`services/input/ocpp`, OCPP 1.6J
and 2.0.1):

| Tab | Who | What |
| --- | --- | --- |
| **Charge** | Every member | Start and stop **their own** charging. |
| **My charging** | Every member | Energy and cost per session. |
| **Statement** | Every member | The monthly statement. |
| **Manage** | Managers | Chargers (each gets its own OCPP password), prices, RFID cards, the statement of everyone. |

**Smart charging:** zc8 can cap the chargers' current (charging limits). Meter readings become normal
readings (provider `ocpp`).
