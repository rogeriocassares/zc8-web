---
title: Administration and operations
description: SRE, the organization's Administration (members, teams, apps, integrations and more) and the platform console.
---

## SRE

`/{org}/sre` (owners/admins). One page that says what is **up, down, failing or waiting**, computed from what
zc8 already records:
- network servers: API sync, MQTT logins, whether uplinks arrive;
- LoRaWAN gateways;
- output services;
- TV agents;
- Kiosk players;
- aircraft;
- pending commands;
- devices that went silent.

Platform admins also see the platform's services (from Prometheus). Each line links to where it's fixed.

## The organization's Administration

`/{org}/admin`, for owners and admins.

| Tab | What it does |
| --- | --- |
| **Members** | Members and invitations. An invitation needs a verified e-mail. **Who may be here:** who joins automatically (anyone of the verified email domains, or only listed addresses) and who is **blocked**. A blocked person can't be invited, join by domain or SSO, come in through group mappings or be a customer, and blocking ends a current membership at once. Owners can't be blocked. |
| **Teams** | Teams, their members (lead or member) and their **grants** on apps (role + scope). A team's **leads** also manage its people on the team's page (`/{org}/{team}/apps` › People): they add members of the organization and remove members. Making someone a lead stays here. Each team is a fold: its name, how many apps and members, and the apps it has; open it (or *Expand all*) to edit its grants and people. |
| **Organizations** | Enterprise plan (D149): the **enterprise account** this organization belongs to -- its organizations and its admins, who are admins of every one of them. An owner starts the account here (this organization becomes its home); the account's admins create organizations in it (on the Enterprise plan, the creator as owner), rename them and add or remove admins; its owners also name owners and take an organization out of the account (it stays, with its people and data). Platform admins still manage every account in /admin › Enterprise accounts. |
| **Apps** | Installed apps (from the plan) and app settings, such as "open to the whole organization". |
| **Integrations** | External systems zc8 talks to (below). |
| **Agents** | Our software on the organization's hosts: TV agents, kiosk players, lab PCs (below). |
| **Sites** | Enterprise plan: the organization's own zc8 installs and peer platforms (below). |
| **Domains** | The organization's own domain (white label). |
| **Developers** | Build on the organization's data (D90): **publishable keys** for browser apps (read-only, chosen devices and origins), **secret keys** for servers (scopes read, stream, commands, lake, video), the app template download (or `pnpm create zc8-app`) and copy-paste examples (curl, Python + DuckDB, OpenCV on RTSP, the SDK). |
| **Public site** | The text and links of the organization's and teams' home pages. |
| **Sign-in & keys** | Password on/off, SSO (OIDC/SAML), auto-join by e-mail domain. |
| **Customers** | Enterprise: people who use only the apps opened to customers (on the Apps tab, "Open to customers"; EV charging first) with only their own data. They never see the organization's devices, places, people or live data, aren't in teams, and don't take member seats (the plan has its own customer limit). An address of the organization's own email domain can't be a customer; claiming a domain later ends its customers. |
| **Plan** | Plan, usage and limits; **pay as you go** (D91): this month's data scanned, downloads and video minutes against the plan, and how much the organization allows spending beyond it (alerts at 80 % and 100 %). |

### Integrations

The external systems zc8 talks to (D83). Each group is independent, has its own **Add**, and is an accordion item
that still says what is inside when closed (counts, what's online or failing). The open/closed state is remembered
in your browser.

| Group | What it holds |
| --- | --- |
| **Network servers** | **Connect ChirpStack / Connect ThingPark**, then the **LoRaWAN servers**, one item each (name, kind, devices, last sync or error). Open: sync, probe (ThingPark), API key, MQTT events, ThingPark's NATS MQTT login, ChirpStack certificates, and the mirror. |
| **Data storage** | **InfluxDB 3** servers (test, databases with class, role and retention, the one-click `{class}` + `audit_{class}` pair, delete with the name typed); **where data lives** (classes × organization/teams, D79); and the **InfluxDB services** that write and read, each linked to a server › database. A write service has its own **What to send**. |
| **Forwarding** | **Webhooks** (signed JSON batches) and **MQTT out**: configure, active, rotate its NATS identity, delete, and **What to send**: the organization, a team, a device group or a device (also other organizations' public data), optionally only some sensor types. |
| **Data exports** | A daily **Parquet** file of the organization's readings in its own S3-compatible bucket (AWS S3, Google Cloud Storage, MinIO, Ceph): `{prefix}/date=YYYY-MM-DD/readings.parquet`, for BigQuery, Snowflake, Databricks or DuckDB (D91). Pause, resume, delete; the secret key is never shown again. |
| **OpenProject** | **A planning tool zc8's tasks are registered on** (URL + API token; optional address people open). zc8 sends every change of its projects and tasks; OpenProject's changes come back through its webhook (a URL made here, shown once) and a pull every 5 minutes. **Import** brings its existing projects and work packages into zc8 once. Disconnecting keeps the tasks in zc8. |
| **MQTT brokers** | **Your organization's own MQTT broker as an input** (D112): devices that already publish there -- a KS-3000 Wi-Fi on `device/{device id}/telemetry` -- reach zc8 without being reconfigured. Address, optional login (the password is never shown again), topic with one `+` level (the zc8 device id); its state and last message. **Relay commands** (off by default) sends the meters' queued commands back out on that broker. |

There are no separate "integration profiles" anymore: each service carries its own *what to send*. Service types
nothing ever ran (MQTT/HTTP/gRPC inputs, gRPC push, ClickHouse) are gone; an input comes back as its own group
when it is built, the way network servers are. Secrets are write-only everywhere: the page only says whether one
is set. How InfluxDB writing and reading work: [InfluxDB: storage, writes and reads](/docs/engineering/influxdb/).

### Agents

Our software running on the organization's hosts (D83), in one list with kind, state, version and last contact:
**TV agents** (next to the cameras, managed here: URLs, versions, public hosts, MediaMTX settings, logs, update,
restart), **kiosk players** (paired and managed in the Kiosks app) and **lab PCs** (Places). An agent isn't
a device: a device produces data about the world; an agent does work for the platform and may bring devices in.

### Sites

On the Enterprise plan (platform admins always): zc8 installs the organization runs on its own hosts (a VM or a
Pi), each through its site agent `zc-agent` (D84). **New site** gives a one-time code; the site enrolls with it and
keeps its own key. Per site:
- **state:** online, last contact, release, host, data waiting to be sent, containers, health;
- **updates:** approve a signed release; it is applied in the site's maintenance window, after the canary sites,
  and rolled back by the site itself if it isn't healthy;
- **devices and apps:** which of the organization's devices and apps the site's own zc8 holds;
- **commands:** status, resync, logs, restart a service, back up (queued while the site is offline);
- **sign-in at the site:** type the site's address (https; http only on a private network) and the site's people
  sign in there with their account here and their role in this organization. Someone removed here is removed there and
  signed out. Any other sign-in at the site (its emergency administrator) is reported in the site's history; alert on
  it with a Sites rule, "Break-glass sign-in".

A **peer platform** is another zc8 that shares data into this organization (public data, named devices, or all).

## Accounts and plans

**Workspace or organization.** A Free or Pro tenant is a **workspace**: your home, or a company with its teams. An Education or Enterprise tenant is an **organization**: an institution with its own email domain and sign-in. Both work the same way; inside a workspace the screens say "workspace".

Anyone creates an account at `/signup` and picks a plan there. The account and the plan travel together, by e-mail or with **Continue with Google**:
- **Free:** the person's own workspace is ready as soon as the e-mail is confirmed. Each person can have one.
- **Pro** (when the platform sells it by card): after confirming, `/start` asks for the organization's name. The organization is created on Free and its **Plan** tab opens to pay. Until payment it works as Free.
- **Education, Enterprise**, and Pro when it isn't sold by card: `/start` shows the organization request with that plan, and a platform admin approves it.

People who join an existing organization (an invitation, or their institution's sign-in) get no workspace of their own. `/start` offers **Create my workspace** if they want one.

**An organization's email domain.** Education and Enterprise organizations always have one: the address of the person who asked for them (`someone@example.edu` → `example.edu`), set when a platform admin approves the request, or added in /admin › Organizations. Public mail providers (gmail.com, outlook.com…) can never be one. A domain, and every domain under it, belongs to one organization only.
- From approval, nobody else with an address of the domain can create a workspace or an organization. `/signup` and `/start` say whose domain it is, and the account waits for an invitation. The one exception: each person may ask for their own **personal Free workspace** on `/start` (to try their own devices), unless the organization turns that off in its Email domain section.
- Once the domain is verified in DNS, its people **join the organization automatically** when they sign in with a confirmed address. The organization's admins publish the TXT record shown in **Administration › Sign-in & keys › Email domain** and click Verify. People join as *member with no team* (or *viewer*, as the organization chooses), and its admins give them teams and apps. Someone an admin removes isn't added back.

Google creates an account only from `/signup`. On the sign-in page, a Google address with no account is sent to `/signup`.

## Platform console

`/admin`, for platform admins:
- **Organizations:** every tenant, creating one, changing plans. Its owner is the person you name: added at once if they have an account with a confirmed e-mail, otherwise invited. The platform admin who creates it doesn't become a member. **Set owner** gives an owner to an org that has none;
- **Requests:** requests for new organizations (from `/start`);
- **Plans:** what each plan allows and includes: every limit (teams, members, devices, places, inventory items, dashboards, alert rules, kiosk players, camera streams, domains, customers, how many per person; -1 = no limit), its apps, its monthly price and whether it is sold by card. Changing a plan's apps installs or removes them on every workspace or organization on it;
- **Platform admins:** who runs the installation. Adding or removing one asks for a fresh code, the platform always keeps one, and nobody removes themselves. The person needs an account with a confirmed e-mail first, then sets up two-factor before their powers work;
- **Settings:** every platform setting, such as e-mail, NATS, video and releases (D61). The environment keeps only the database URL and the secrets key.
- **Catalog:** device vendors, models and their sensors;
- **TV agents:** the shared ones, used by organizations with none of their own;
- **InfluxDB 3:** the shared InfluxDB servers, their databases, and which organization each database is assigned to;
- **Sites:** every managed site and peer platform, canary sites, and the signed **releases**;
- **Platform health:** Prometheus checks.

### Two-factor authentication

Anyone can turn on two-factor authentication with the shield next to their e-mail in the header. It uses an authenticator app and gives you backup codes. After that, signing in with a password asks for a code.

A platform admin **must** have it on. An admin account without it, or whose last code is more than 12 hours old, works as an ordinary account: `/admin` asks to set it up or for a code first.
- Changing platform settings and adding enterprise administrators need a code from the last 15 minutes. If yours is older, the page asks for one and then goes on.
- A trusted device skips the code at sign-in, but never for platform admin. Impersonating another user is off.
- Every platform admin gets an e-mail when an admin confirms from a new device, turns two-factor off, or a person becomes a platform admin.
- If you lose both the app and the backup codes, run `bun scripts/admin-2fa-reset.ts <email>` in `apps/api` on the server. It turns two-factor off for that account and ends its sessions, and the next sign-in sets it up again.
