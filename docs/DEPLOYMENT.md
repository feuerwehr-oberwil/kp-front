# DEPLOYMENT – self-hosting KP Front

**Status:** Two supported paths, both tested: **docker-compose on a VPS** (§3) and
**Railway** (the repo Dockerfile + a handful of service settings – §3a). Same image, same
auto-migrate-on-boot behaviour – pick by who runs the server. Decisions it encodes: Docker,
auto-migrate on boot (D8), local-volume storage (D10), one-instance-per-station (D3),
individual accounts (D5).

> **On Railway, read [§3a](#3a-railway-in-order) before you deploy anything.** Two of the
> platform's defaults are wrong for this image – the volume mount path and the container user –
> and both fail *before* the app serves a single request, so no screen this app owns can tell
> you about it. §3a is the procedure in order; everything from §4 onwards applies to both paths.

---

## 1. What you're deploying

One **deployment = one fire station** with its own database – no shared multi-tenancy. The
stack:

```
┌──────────┐   ┌─────────────────┐   ┌────────────┐
│ frontend │ → │ backend (API)   │ → │ Postgres   │
│ (static) │   │ FastAPI         │   │            │
└──────────┘   │ + asset storage │   └────────────┘
               │ (local volume)  │
               └─────────────────┘
```

Plus optional external services you bring credentials for: Divera (alarms/roster), Traccar
(live vehicle GPS). Base maps, weather, and the geocoder are public swisstopo/MeteoSwiss
services – no credentials. The Karte's weather layer (the radar) needs outbound HTTPS to
`data.geo.admin.ch`; without it, or outside Switzerland, set `WEATHER_LAYER_ENABLED=false`. It holds the last hour of radar in memory (~1 MB).

## 2. Requirements

### What machine

One station, one box. The stack is two containers – the app image (the SPA and its API in one
process) plus Postgres – with Caddy as an optional third.

| | Minimum | Recommended |
| --- | --- | --- |
| CPU | 1 core, x86-64 or arm64 | 2 cores |
| RAM | **1 GB** | **2 GB** |
| Disk | 20 GB **SSD** | 64 GB SSD, more if you upload many plans |
| OS | anything with Docker Engine + Compose v2 | Debian 12/13 |

**Both architectures are published:** the image is built for `linux/amd64` and `linux/arm64`,
so a small VPS, a mini PC, a retired laptop or a Raspberry Pi 5 all work. 32-bit ARM (armv7 –
a Raspberry Pi 3, or a Pi 4 running a 32-bit OS) is **not** built and will not run; on a Pi,
install a 64-bit OS.

The app process and an idle Postgres together sit comfortably under 500 MB, which is why 1 GB
is a genuine minimum. What grows is **uploaded plans and incident media** in the `storage`
volume – size the disk from that, not from the application. The Replay's snapshots live there
too. Every save keeps one gzipped copy of the incident: about 100 MB for a 24-hour Einsatz of
normal size, and a few GB for a Grossereignis
([`testing/fat-incident.md`](testing/fat-incident.md)). The app files of the last 20 builds are there too
(`app-files/`, 5–30 MB): updates reach the devices as patches of them. That folder is never in a backup,
and you can delete it at any time – the next update then loads whole files.

**Use an SSD, and do not run this from a microSD card or a USB stick.** Postgres writes
continuously even when nobody is using the app, and cheap flash fails by silent corruption
rather than by stopping. If the box lives in the Gerätehaus, put it on a UPS.

### HTTPS is not optional here

For HTTPS: a domain pointed at the host. The bundled **`tls` profile runs Caddy** and gets a
certificate automatically (Let's Encrypt / ZeroSSL) – no manual cert work. Or front it with
your own reverse proxy / Traefik.

Plain HTTP over the LAN is **not** an equivalent fallback for this application. KP Front is a
PWA, and four of its features exist only in a browser "secure context": the **service worker**
(offline cache), **web push** (alerts when the app is closed), **geolocation**, and
**microphone access** for voice memos. Deploy it on `http://10.x.x.x` and all four are gone
silently – on the application whose whole purpose is bad connectivity. If the host has no
public address, use a DNS-01 certificate for an internal name, or Caddy's `tls internal` and
install the root certificate on every device (on iOS that is two steps: install the profile,
*then* enable it under General → About → Certificate Trust Settings).

### Database

Postgres: **bundled in the compose file** (the `db` service), or point `DATABASE_URL` at a
managed Postgres and drop the `db` service.

## 3. Quick start (self-host)

Everything ships in the repo root: `docker-compose.yml`, `.env.example`, `deploy/Caddyfile`.

```bash
# 1. Get the compose file + templates (a tagged release is the safe choice, not main)
git clone https://github.com/feuerwehr-oberwil/kp-front.git && cd kp-front
git checkout "$(git tag -l 'v*' --sort=-v:refname | head -n1)"   # newest release; pick an older tag if you prefer

# 2. Configure secrets. Use the script – it generates all FOUR required values, and the
#    fourth (SEED_PIN) is the one people miss. Plain bash + docker: a station server needs
#    no `just`, no `uv`, no `pnpm`:
./scripts/init-env.sh       # POSTGRES_PASSWORD + SECRET_KEY + ADMIN_SECRET + SEED_PIN
#                           # note down the ADMIN_SECRET and SEED_PIN it prints – nothing shows them again
#    …or ./scripts/setup.sh, which asks for the domain, the port and whether to schedule
#    nightly backups, decides COOKIE_SECURE, APP_BIND, the tls profile and KP_FRONT_TAG from
#    the answers, starts the stack, and then mints the Web Push pair into the encrypted
#    credential store (never into .env, which would lock it in /admin). Webhook secrets are
#    chosen when the external alarm system is connected – SETUP.md §1.

# 3a. Plain HTTP on APP_PORT (LAN / behind your own proxy). Pull + migrate + seed on boot (D8):
docker compose up -d
#     On a trusted LAN with no TLS, set COOKIE_SECURE=false in .env so login cookies work.
#     Port already taken? See "APP_PORT and APP_BIND" below.

# 3b. …or automatic HTTPS on a public domain (set DOMAIN in .env first):
docker compose --profile tls up -d
#     Also set APP_BIND=127.0.0.1 – see below.

# 4. The first incident editor account is seeded from backend/app/seed_users.json on
#    first boot: user "fu" (Führungsunterstützung), stored role editor. Its PIN is the
#    SEED_PIN from your .env – in production the backend REFUSES to fall back to the seed
#    file's public 000000. Change the PIN after first login.
```

> **⚠️ Filling `.env` in by hand: `SEED_PIN` is required, and forgetting it is not a soft
> failure.** `cp .env.example .env` copies four empty Required values, and every one of them
> has to be filled: `POSTGRES_PASSWORD`, `SECRET_KEY` (`openssl rand -hex 32` – keep it
> **stable**, it signs JWTs and peppers PINs), `ADMIN_SECRET` (`openssl rand -hex 24`; empty =
> `/admin` disabled), and **`SEED_PIN`** (6–12 digits, not 000000/123456).
>
> Leave `SEED_PIN` empty and nobody can log in – **in one of two shapes**, depending on which
> image you run: current releases restart-loop (§8), while the old **v0.6.0** image came up
> green with an empty roster. Both shapes, and the one fix, are in
> [`SETUP.md` §1](SETUP.md).
>
> `KP_FRONT_TAG` (which release to run, default `latest` – §5) and the rest are optional; see §4
> and `CONFIGURATION.md §6`. **`./scripts/init-env.sh` fills all four and refuses to clobber an
> existing `.env`, which is why it is the recommended path** – or `./scripts/setup.sh`, which
> runs the same code and then decides the networking questions with you.

> **Production hardening is automatic** under compose: the app runs with `ENVIRONMENT=production`,
> which makes `SECRET_KEY` mandatory (no silent per-restart rotation), enables Secure cookies
> (unless you opt out with `COOKIE_SECURE=false`), and hands schema ownership to Alembic.

### `APP_PORT` and `APP_BIND`

Two host-level settings that a fresh install runs into immediately:

- **`APP_PORT` (default 8000) must be free on the host.** If anything else already listens
  there – a KP Rück stack, another compose project, a dev server – `docker compose up -d` stops
  with `Bind for 0.0.0.0:8000 failed: port is already allocated`. Nothing is broken: check with
  `ss -tlnp | grep :8000`, set another port in `.env` (`APP_PORT=8100`), and run it again. Two KP
  stacks on one host need two different `APP_PORT`s (and only one of them can own 443 – see
  kp-rueck's `RUNNING-BOTH.md`).
- **`APP_BIND` (default `0.0.0.0`) decides who can reach that port.** Docker publishes ports via
  its own NAT rules, which are consulted *before* `ufw`'s – `ufw deny 8000` does **not** close a
  published port. `APP_BIND` is the knob that does.

| Deployment shape | `APP_BIND` | Why |
| --- | --- | --- |
| Plain HTTP on a trusted LAN (3a) | `0.0.0.0` | the tablets have to reach it |
| `--profile tls`, Caddy in front (3b) | `127.0.0.1` | Caddy reaches the app over the compose network, not through this port – without it the app is served in **plaintext straight past the TLS you just set up** |
| Your own reverse proxy on the same host | `127.0.0.1` | same reason |
| Reverse proxy on a *different* host | `0.0.0.0` | plus a firewall rule at the cloud provider, not `ufw` |

**Every row of that table except the first also needs `TRUSTED_FORWARDED_HOPS=1`** – one per
trusted proxy in front of the app. It is what makes `X-Forwarded-For` believable, and every
per-source rate limit (the login PIN, the Erfassungs-Poster capture) is keyed off the address it
yields: left at `0`, the whole world shares the proxy's one bucket and the throttle is gone.
`./scripts/setup.sh` writes the `1` whenever you pick a domain; set it by hand if you wrote
`.env` yourself.

### Published images vs. building from source
The compose file **pulls a published image** –
`ghcr.io/feuerwehr-oberwil/kp-front:${KP_FRONT_TAG:-latest}` (`linux/amd64` and `linux/arm64`,
so an ARM host is a real option) – so a station VPS needs nothing but Docker: no Node, no uv, no
build step. Every `v*` tag is built, booted and smoke-tested by CI before it is pushed
(`.github/workflows/release.yml`), and the same gate runs on every commit to `main`, so a
Dockerfile regression can't reach a release.

> Releases predating the arm64 build are **amd64 only** – see the `Added` entry in
> [`CHANGELOG.md`](../CHANGELOG.md). On an ARM machine those pull with
> `no matching manifest for linux/arm64/v8`; run them with
> `DOCKER_DEFAULT_PLATFORM=linux/amd64` under emulation, or take a newer release.

Pick what `KP_FRONT_TAG` follows, in `.env`:

| Value | Follows | For |
| --- | --- | --- |
| `X.Y.Z` (a full version) | nothing – exactly this build | production stations that update deliberately |
| `X.Y` (a series) | patch releases in that series | stations that want fixes but not features |
| `latest` (default) | every release | evaluation, demo instances |

Which versions exist is the [releases page](https://github.com/feuerwehr-oberwil/kp-front/releases);
`latest` is the newest *release*, never `main`.

**To build from source instead** (contributors, or a patched fork), keep the tracked compose
file unchanged and install its gitignored override:

```bash
cp docker-compose.override.yml.example docker-compose.override.yml
GIT_SHA=$(git rev-parse --short HEAD) BUILD_TIME=$(date -u +%Y-%m-%dT%H:%M:%SZ) \
  docker compose up -d --build
```

`./scripts/setup.sh --build` performs the same setup. Rebuild after each `git pull`; without
`--build`, Compose keeps running the previous local image.

Then open the app and **log in by picking your name + PIN**. For station setup, **start in the
browser**: making the deployment yours – name, colours, logo, doctrine, accounts, crew, vehicles,
map layers, object plans, checklists and every integration key – is forms at `/admin`, and a
station can run its whole life that way (`SETUP.md` §3). The CLIs in `CONFIGURATION.md`
(`admin_config`, `admin_geodata`, `admin_objects`, …) are the same rows as a file, for a
configuration you want reviewable, versioned or reproducible on a second deployment, and for
loading a whole library rather than one item at a time. There is **no setup
wizard** (D7). Incident roles are `editor`/`viewer`
(renamed from the legacy `commander` value 2026-06-30). Deployment administration is **separate
from the incident role**: the `/admin` UI and admin-write API/CLI are unlocked with the
**`ADMIN_SECRET`** env var (not the editor PIN). If `ADMIN_SECRET` is unset the admin surface is
disabled (fail-closed), so set it before you need to administer the station.

## 3a. Railway, in order

The other supported path. Railway builds this repository's `Dockerfile` and runs **one** service;
the database and the asset volume are the platform's. Same image, same auto-migrate-on-boot, same
one-station shape – `docker-compose.yml`, `.env` and `scripts/setup.sh` are the compose path only
and Railway users can ignore all three. What is different is that several platform defaults do
not fit this image. The service settings in step 1 are the quiet ones; the volume mount and the
container user (steps 3 and 4) fail *before* uvicorn binds, so there is no `/ready`, no log page
in the app and no error screen – only a service that keeps restarting.

Do it in this order. Steps 3 and 4 are the ones people discover afterwards.

1. **Create the service from the repository.** New project → *Deploy from GitHub repo* (or
   `railway init` and `railway up` from a checkout). Then, **before the first deploy**, set the
   builder, the healthcheck, the restart policy, the replica count and sleeping on the service –
   the exact values are in *Railway service settings for kp-front* below. The repository carries
   none of them: Railway stops reading config-as-code (`railway.json`) on 2026-12-01, so a new
   service starts from Railway's own defaults – no healthcheck and an `ON_FAILURE` restart
   policy, the shape of the 2026-08-08 outage. The **region** is yours to pick on the same page.
2. **Add Postgres to the same project** (New → *Database* → *PostgreSQL*) and reference it from the
   app service: `DATABASE_URL=${{Postgres.DATABASE_URL}}`. There is no bundled `db` service here.
3. **Attach a volume and mount it at `/mnt/data`.** Not optional, and not `/data`: the image bakes
   `MEDIA_STORAGE_DIR=/mnt/data/storage` (`Dockerfile`), and that one directory holds the uploaded
   plan PDFs, incident photos and voice memos, the reference blobs **and** the pre-migration dumps
   (§5). Mounted anywhere else, the app writes into the container filesystem, which the next deploy
   throws away.
4. **Set `RAILWAY_RUN_UID=0` on the service, before the first deploy.**

   ```bash
   railway variable set RAILWAY_RUN_UID=0 --service <app-service>
   ```

   The image runs as uid 10001 (`Dockerfile` · `USER app`), and Railway mounts volumes
   **root-owned**. The Dockerfile pre-creates `/mnt/data/storage` owned by the app user precisely
   so an *empty* volume inherits that ownership, but Railway's mount lands on top of it, so the
   app user cannot create a thing under `/mnt/data`. `RAILWAY_RUN_UID=0` is the documented
   platform override that runs the container as root there; compose self-hosters keep the non-root
   user and need none of this.

   > ⚠️ **What this looks like when it is missing is a crash loop with no HTTP surface at all** –
   > not a `/ready` that reports storage as broken. On a fresh database every migration is pending,
   > so `backend/start.sh` enters the pre-migration-dump branch, tries `mkdir -p
   > /mnt/data/storage/backups` as uid 10001, fails on the root-owned mount, and **aborts the boot
   > deliberately** («cannot create backup dir …») rather than migrating an un-backed-up database.
   > That happens before `exec uvicorn`, so nothing ever listens, the healthcheck has nothing to
   > probe, and the deploy dies on `healthcheckTimeout`. The reason is one line in the **deploy
   > logs** and nowhere else. The restart-branch symptom – a running app whose `/ready` reports
   > `storage: error` – is the *other* shape of the same cause, and it only appears once there is
   > nothing left to migrate.
   >
   > `ALLOW_MIGRATION_WITHOUT_BACKUP=1` silences the abort and is the wrong fix here: it trades a
   > loud first boot for a station that has no media storage and no migration safety net. Fix the
   > mount and the uid.
5. **Set the variables.** Four are required – the same four the compose path generates into `.env`,
   for the same reasons – and Railway counts as production (auto-detected from its own injected
   variables, `backend/app/config.py` · `is_production`), so the two production rules apply
   in full: `SECRET_KEY` is mandatory and `SEED_PIN` is mandatory while seeding is on.

   | Variable | Value | Missing it means |
   | --- | --- | --- |
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` | no database, nothing boots |
   | `SECRET_KEY` | `openssl rand -hex 32` | **refuses to boot.** Keep it stable – it signs JWTs, peppers PINs and seals the credential store (§6) |
   | `SEED_PIN` | 6–12 digits, not `000000`/`123456` | **refuses to boot** while `SEED_DATABASE` is on (the seed file's PIN is public) |
   | `ADMIN_SECRET` | `openssl rand -hex 24` | everything runs and `/admin` is disabled, fail-closed, with nothing saying so |

   ```bash
   railway variable set SECRET_KEY="$(openssl rand -hex 32)" --service <app-service>
   railway variable set ADMIN_SECRET="$(openssl rand -hex 24)" --service <app-service>
   railway variable set SEED_PIN=<6–12 digits> --service <app-service>
   ```

   Nothing else is required. `PORT` is injected by Railway and read by `start.sh`;
   `ENVIRONMENT`/`APP_ENV` are unnecessary because Railway is detected; `MEDIA_STORAGE_DIR` is
   already correct as long as step 3 was done. Optional but usually wanted: `PUBLIC_URL` (the
   deployment's public origin, so outbound webhooks can carry absolute links) and
   `TRUSTED_FORWARDED_HOPS=1` – Railway's proxy is the one trusted hop, and without it the
   per-source login throttle keys every request on the proxy's address instead of the real
   client (the backend warns at startup about that shape). **Integration
   credentials do not belong here** – Divera, Traccar, Web Push, STT, CARTO, the webhook secrets
   and the monitor ping go into `/admin` → Verbindungen, encrypted in the deployment's own
   database and changeable without a redeploy (§4).

6. **Deploy, then verify two URLs, not one.**

   ```bash
   curl -s https://<service>.up.railway.app/ready          # {"status":"ok","database":"ok","storage":"ok"}
   curl -s https://<service>.up.railway.app/api/auth/roster # a non-empty list of accounts
   ```

   `/ready` green says the database is reachable and the volume is writable. It says **nothing**
   about whether anybody can log in – that is the roster, and an empty `[]` there means seeding
   never ran (§8 and [`SETUP.md` §1](SETUP.md)). Then open the app, log in as `fu` with your
   `SEED_PIN`, and continue at `/admin` exactly like a compose station ([`SETUP.md` §3](SETUP.md)).

> **Railway service settings for kp-front, and why** (2026-08-08, after a 25-minute outage on 0/1
> replicas). These live in the **service settings** – the service's *Settings* tab in the
> dashboard, or Railway's API – and **not in this repository**. Until 2026-10 a committed
> `railway.json` carried them; Railway stops reading config-as-code on 2026-12-01, so the values
> were moved onto the services (production `kp-front` and the demo `kp-front-demo` carry the same
> set) and the file was deleted. If you run this repository on Railway yourself, set exactly
> these:
>
> | Setting | Value |
> | --- | --- |
> | Builder · Dockerfile path | `Dockerfile` · `Dockerfile` (the repo root) |
> | Healthcheck path · timeout | `/ready` · `300` seconds |
> | Restart policy | `ALWAYS` |
> | Replicas | `1` |
> | App sleeping (serverless) | off |
> | Region | your choice |
>
> Restart policy `ALWAYS` – a station server has no successful exit, so a clean shutdown must
> be restarted too; `ON_FAILURE` only covers a crash and left production stopped. `1` replica
> remains the supported topology: the local asset volume is not shared replica-safe. Scheduler jobs
> themselves are protected by a PostgreSQL advisory-lock leader; standby replicas retry every 10
> seconds and take over after the leader connection dies, so a transient overlap cannot double-fire
> Divera polling, push sweeps, resets or heartbeats. Sleeping off – an app that sleeps is an app
> that is not there when the pager goes off. Healthcheck `/ready` because it is the endpoint that
> says the database is reachable and the volume writable (step 6), with a `300`-second timeout
> because migrations run on boot and a long history needs the room. **The region is deliberately
> not prescribed** – that one is the deployer's choice.
>
> What changed with the move: a committed file used to win over the dashboard on every deploy, so
> a hand edit on the service could not quietly undo the values above. That protection is gone –
> whatever the service settings say is what runs, and a change there is the change. Two things
> hold either way: a Railway setting only takes effect **after the service redeploys**, and a
> restart policy nobody has tested is a belief – stop the container on a non-production service
> once and confirm it comes back by itself.

⚠️ **A failed Railway healthcheck does not keep the previous deployment serving.** Treat any deploy
that changes the runtime user, the volume mount or the healthcheck as a maintenance window. And on
Railway the database is managed, so the backup story is §6's Railway paragraph – the PAIRED
backup (`uv run python -m app.backup`: the database and the storage volume together, moved
off-host and verified). A `pg_dump` alone, and the automatic pre-migration dumps on the volume,
recover the rows but none of the photos, Sprachnotizen, plans or filed Rapport-PDFs.

### A staging copy on Railway

A place to try an idea on the station's real data without touching the station: a second
Railway **environment** of the same project, with its own Postgres, its own volume and its own
URL. A different origin is a different PWA, so a tablet can have both installed side by side.

```bash
railway environment new staging --duplicate production \
  --service-config <app-service> source.branch staging \
  --service-config <app-service> variables.HEALTHCHECK_PING_URL.value "" \
  --service-config <app-service> variables.ADMIN_SECRET.value "$(openssl rand -hex 24)" …
railway environment link production          # `new` re-links the checkout to the new environment
railway variable set SEED_PIN=<digits> PUBLIC_URL=https://<app-service>-staging.up.railway.app \
  --service <app-service> --environment staging
railway ssh keys add                          # once, for the copy below
./scripts/railway-staging-refresh.sh          # prod → staging: database + volume, then the cuts
```

KP Front's own staging is `https://kp-front-staging.up.railway.app` (deployed from the `staging`
branch, a separate PWA on prod's data, with push and webhooks cut); `just staging-refresh` runs
the refresh above and overwrites whatever was tested there.

- **Code** reaches staging through the `staging` branch: merge into it, never force-push (other work in flight lives there).
  `main` and prod are untouched, and the CI gate does not apply. Keep the branch **up to date with
  `main`** (`git merge origin/main`): the copy carries prod's migration state, and staging code
  older than that does not boot on it.
- **Keep `SECRET_KEY` identical** (the duplicate copies it). It peppers every PIN and seals the
  stored credentials, so with a different key nobody can log in to the copy.
- **Give staging its own** `ADMIN_SECRET`, `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`
  (`app.gen_vapid`), `PRINT_AGENT_SECRET` and the two inbound webhook secrets. Leave
  `HEALTHCHECK_PING_URL` **empty**, because the copy would otherwise keep prod's dead-man's switch
  green. `SEED_PIN` only lets the empty first boot come up; after the copy the accounts exist.
- **What the refresh cuts**, in the same transaction as the restore: prod's push subscriptions
  (every Divera alarm staging polls would otherwise reach the crew's phones a second time),
  `alarms.webhooks`, the agent keys, and the stored copies of the credentials listed above. It also renames the
  app to «KP Staging». And it empties the Einsatz-Ablage and Objektbesuche destinations and
  deletes the `sharepoint_export_*` write registration: staging's own scheduler would otherwise
  file into prod's SharePoint and could replace a Rapport version there. The cuts live in
  `scripts/railway-staging-cuts.sql` (tested against PostgreSQL). Read-only feeds (Divera poll,
  Traccar, the SharePoint import, STT, CARTO) keep working, so staging sees the same alarms and
  vehicles.
- **Staging never writes to an external archive**, whatever its database says: on the Railway
  environment `staging` (or `ENVIRONMENT=staging`) the app refuses every SharePoint export
  (`config.external_delivery_allowed`). To test the export there on purpose, point it at a test
  site and set `STAGING_EXTERNAL_DELIVERY=1`; the refresh refuses to run while that or a
  `SHAREPOINT_EXPORT_*` variable is set.
- **A refresh overwrites staging completely.** Prod is only read, via `pg_dump` and `tar -c`
  over `railway ssh`. `--db-only` skips the volume.
- **Stop it between test sessions** (`just staging-down`, `just staging-up`). The scheduler and
  the Divera poll keep it busy, so Railway's App Sleeping never kicks in and an idle staging
  bills like a second prod. Stopping removes the running deployments only; the database volume,
  the storage volume and the variables stay. A push to `staging` starts the app again, but not
  its Postgres, so run `staging-up` before you test.
- **Not cut:** the plaintext link and poster keys on `deployment_config`. A prod QR code points
  at prod's host, so it never reaches staging, but a prod link pasted onto the staging host opens
  there.

## 4. Configuration split

| What | Where | Who |
|------|-------|-----|
| Host + boot secrets | `.env` (env vars) | operator, at deploy time |
| Integration credentials | `/admin` → Verbindungen, encrypted in the DB – **or** `.env`, which wins | operator or technical deployment owner, any time |
| Station config + assets | forms at `/admin`, writing the DB/reference store directly; or a private config/data repo → CLI, for config as code | technical deployment owner |
| Per-incident settings | in-app | any user, during an incident |

Full env reference: `.env.example` (compose) and `CONFIGURATION.md §6` – plus §6b for the tokens
that look like env vars and are not (Erfassungs-Poster, Statistik-Export, Einsatz-Link). Minimum to boot via
compose: `POSTGRES_PASSWORD` + `SECRET_KEY` (≥32 chars) + `SEED_PIN` (6–12 digits – without it
nobody can log in, see §3); `DATABASE_URL` is assembled from the Postgres vars
automatically. For a managed Postgres, set `DATABASE_URL` directly instead. Set `ADMIN_SECRET`
(≥16 chars) too, or the `/admin` surface stays disabled – so four values, all four generated by
`./scripts/init-env.sh`.

### Integration credentials are no longer an `.env`-only story

Seventeen of the optional variables in `.env.example` – every Divera, Traccar, Web Push,
speech-to-text and webhook setting, plus `CARTO_API_KEY`, `PRINT_AGENT_SECRET` and
`HEALTHCHECK_PING_URL` – can
instead be set at `/admin` → **Verbindungen**, stored encrypted in this deployment's own database
and applied **without a restart**. `SETUP.md` §5 is the operator's version, including which
variables deliberately stay env-only and why; `API.md` has the endpoints.

Three things that matter at deploy time:

- **`.env` still wins, so an existing deployment changes behaviour not at all.** A variable with
  a value in the file is what every consumer gets, and its browser field then reports itself as
  server-set and refuses to save (409). Filling a line in is how you deliberately keep a value out
  of the admin UI's reach; leaving one blank is not "off", it is "whoever administers this station
  decides".
- **`./scripts/setup.sh` mints the VAPID pair into that store**, not into `.env` (`SETUP.md` §1).
  `./scripts/setup.sh --credentials` re-runs that one step against an already-installed
  deployment. Webhook secrets are set when the external alarm system is connected because they
  are write-only and the same freshly chosen value must be given to both sides.
- **Rotating `SECRET_KEY` makes every stored credential unreadable** on top of breaking every
  PIN – §6.

### Running the CLIs on a host that has only Docker

The `admin_*` CLIs and `gen_vapid` are usually described as `cd backend && uv run python -m …`,
which needs the `uv` toolchain and a checkout. **On the server you need neither** – the runtime
image *is* a `uv` image with the backend installed in it and `DATABASE_URL` already in its
environment, so the same commands run inside the container that is already there:

```bash
docker compose exec app uv run python -m app.gen_vapid          # a VAPID pair, no toolchain
docker compose exec app uv run python -m app.admin_config show      # what this deployment holds
docker compose exec app uv run python -m app.admin_config history   # …and what it replaced
docker compose exec app uv run python -m app.admin_config restore <id>
docker compose exec app uv run python -m app.admin_objects show
docker compose exec app uv run python -m app.admin_geodata show
```

This is the whole diagnostic and generation half of `CONFIGURATION.md`, on a station server
with nothing installed but Docker.

⚠️ **What this does *not* cover is `load` / `push` of your own files.** Those read a manifest
and the PDFs, GeoJSON or JSON it points at, and those files are on *your* machine, not in the
container – so config-as-code still means `uv` on a workstation (`SETUP.md` §3). The dividing
line is simple: reading and generating works in the container; publishing something you wrote
does not.

## 5. Updating

### Deployment doctrine: pin a release, update deliberately

**Run a fixed release, never `main` and never bare `latest`, once the station is actually
running incidents.** Set `KP_FRONT_TAG` in `.env` to a version `X.Y.Z` (the image tag has no
`v`; the Git tag `vX.Y.Z` does) from the
[releases page](https://github.com/feuerwehr-oberwil/kp-front/releases) (§3's table above has the
three shapes it accepts). `latest` is the right choice only for evaluation and demo instances that
have nobody depending on them mid-shift.

With a pin in place, **updating is something you decide to do, not something that happens to
you** – nothing in this stack ever moves `KP_FRONT_TAG` on its own, so a station stays on the
image it chose until an operator edits `.env` and runs `docker compose pull`. Do that between
incidents, never during one: pick a quiet moment, take a backup first (§6 – migrations only run
forward, see below), then update. This is the doctrine a field-test review asked for in writing
(08.09.2026): *"Produktive Installationen dürfen während eines Einsatzes nicht automatisch
aktualisiert werden. Jede Feuerwehr soll eine feste Release-Version einsetzen und Updates bewusst
ausserhalb des Einsatzbetriebs auslösen."*

Two things back that doctrine beyond "please don't":

- **The app itself never reloads a running session out from under an operator.** A fresh deploy
  installs and waits (`registerType: 'prompt'`, `vite.config.ts`); the only automatic, no-prompt
  activation happens in the boot window right after a page loads, before any interaction – there
  is nothing running yet to interrupt – or when the Einsatz on screen was saved by a NEWER build:
  that view is read-only until the newer build is in, so the app fetches it and reloads by itself,
  and says «Neuere App-Version nötig» only when it cannot (30.10.2026). Once someone is mid-session, a waiting build is only ever
  surfaced as the calm «Update verfügbar» message (in the Einsatz and on «Karte & Objekte», the
  home with no Einsatz open), and nothing happens until a person decides:
  either the next full close-and-reopen, or – since 16.09.2026, everywhere but iOS – one tap on
  **«Jetzt aktualisieren»** in that banner or beside the build stamp at the foot of the menu.
  The button exists because closing the app is not always enough: a waiting build activates only
  once *every* client of the origin is gone, and a forgotten browser tab on the same site keeps
  the old one alive. iOS keeps the restart wording – the in-place path wedges in iOS standalone
  (the reason it was removed for everybody on 2026-07-09). This is enforced in code, not merely
  by convention – [`src/lib/swUpdate.ts`](../src/lib/swUpdate.ts) and
  [`src/components/UpdateBanner.tsx`](../src/components/UpdateBanner.tsx).
- **A published tag has already passed the whole gate.** `.github/workflows/release.yml` builds
  the image only after `needs: gate` on the complete `.github/workflows/ci.yml` suite for that
  exact tag – frontend build + lint + unit tests, backend ruff + mypy + `alembic upgrade head` +
  pytest, and a real build-boot-smoke-test of the production container – so pulling a newer tag
  never means pulling one whose migrations or tests never ran.

**Rollback path:** GHCR keeps every previously published tag – nothing is deleted when a new one
ships – so rolling back is redeploying the prior `X.Y.Z` (no `v`) in `KP_FRONT_TAG`, the same two
commands as an update. The one caveat is the database: migrations are forward-only, and an older
image cannot resolve a schema revision it does not recognise, so a plain tag edit is only safe
when the previous image already understood the current schema. Take a `scripts/backup.sh` backup
*before* every update for exactly this reason – see the **Rollback** bullet below and
[Rolling back across a schema upgrade](#rolling-back-across-a-schema-upgrade) for the full
procedure once a migration is involved.

```bash
docker compose pull
docker compose up -d                  # add --profile tls if you run Caddy
```
Pinned to a specific version? Edit `KP_FRONT_TAG` in `.env` first, then run the two commands.
Release notes: <https://github.com/feuerwehr-oberwil/kp-front/releases>.

**What the version number tells you** (see `CHANGELOG.md` for the full table): a **PATCH** bump
is fixes only and always safe; a **MINOR** bump adds features and migrates automatically; a
**MAJOR** bump needs you to read the notes first, because something requires operator action.
While the version is 0.x, operator action bumps MINOR instead – so on a 0.x MINOR bump, read the
Upgrade notes before you update (`CHANGELOG.md`, «Why still 0.x?»).

- The new image carries its DB migrations; **they run automatically on boot** (D8, via
  `start.sh` → `alembic upgrade head`). When a migration is actually pending, `start.sh`
  first writes a **pre-migration dump** to `<MEDIA_STORAGE_DIR>/backups/pre-migrate-*.sql.gz`
  (newest 5 kept), so a bad migration is recoverable even without external backups.
  **This is not best-effort: if the dump cannot be written, the boot is refused** rather than
  migrating an un-backed-up database. The usual causes are a root-owned volume and a `pg_dump`
  older than the server (the client major is baked into the image; a managed host that upgraded
  Postgres under you does this). The container will say which. Override with
  `ALLOW_MIGRATION_WITHOUT_BACKUP=1` only when you have a backup by other means – and take one
  first (§6). ⚠️ On compose that variable has to be handed to the container on the command line;
  `docker-compose.yml` does not name it, so a line in `.env` reaches interpolation and nothing
  else:

  ```bash
  docker compose run --rm -e ALLOW_MIGRATION_WITHOUT_BACKUP=1 app   # same start.sh: migrates, then
                                                                    # serves in the foreground – Ctrl-C
  docker compose up -d                                              # …once the migration has landed
  ```

  On Railway it is an ordinary service variable – set it, deploy, then remove it again.
- **Each update is a short pause.** One volume holds the files, so the old version stops before the new
  one starts. On the stop signal the old one waits 3 s for open requests, then cuts them
  (`--timeout-graceful-shutdown` in `backend/start.sh`). A cut request without an answer yet gets
  a 502, like a proxy gives during the pause: the devices keep queued entries, saves and photos and
  send them again (`backend/app/cut_requests.py`). Right after the start the server asks Divera for alarms it missed.
- **The whole batch of pending migrations runs in ONE transaction**, so there is no
  half-migrated schema to clean up: either they all land or none do.
- **Rollback:** changing `KP_FRONT_TAG` alone works only when the previous image recognises
  the database's current migration revision. An older image cannot resolve a newer revision,
  even if the schema change was additive. Startup refuses before touching migration backups;
  `ALLOW_MIGRATION_WITHOUT_BACKUP=1` does not bypass revision resolution. Returning to the
  image that migrated the database preserves current data. Restoring a verified pre-upgrade
  backup (§6) is a separate recovery operation and can discard work recorded after that backup;
  use the explicit [schema rollback procedure](#rolling-back-across-a-schema-upgrade) below.
  There is no automatic downgrade, and no revision stamping to hide an unknown revision.
- **Which build am I running?** `/admin` → System shows the version, commit and environment;
  the app menu carries the same stamp (`vX.Y.Z · <sha> · <date>`) on the tablet itself.
- **Postgres major upgrades** (e.g. 16→17) are *not* automatic – a 16 data volume won't be
  read by a 17 server. Stay on `postgres:16` for the life of the volume; to move majors, take a
  `pg_dump` (see §6), start a fresh volume on the new major, and restore.
- Watch the release notes for any breaking config changes.

## 5.5 Knowing when it is down

Nothing tells you by itself. `restart: unless-stopped` reacts to a container that *exits*, not
to one that is merely broken – an app answering 503 because its disk is full stays up and stays
wrong, and the compose healthcheck has no consumer that alerts anybody.

The app has a **dead-man's switch** built in and switched off. Point `HEALTHCHECK_PING_URL` at a
ping URL (healthchecks.io is free and enough) – at `/admin` → **Verbindungen**, where it takes
effect immediately, or in `.env`, which wins and locks the field (§4) – and it pings **every 60 s**
after its database and storage readiness checks succeed (`backend/app/scheduler.py` – the
heartbeat job is registered with `seconds=60`). Failed or timed-out checks withhold the ping.
This checks the service's data layer; an independent HTTPS check is still needed to detect
a broken public route or certificate.
A station that runs but needs a person is reported too: while the «Braucht Aufmerksamkeit» list
(`backend/app/attention.py`, the first card at `/admin` → System) holds an item – Einsätze the
Einsatz-Ablage could not file, an Einsatz whose newest Rapport it could not keep, a print job failed in the last
24 h, a configured connector offline for 30 min, a webhook message that never arrived in the last
24 h, the storage volume with less than 10 % free (until it has 12 % again) – the job POSTs to
`<ping URL>/fail` with the list as the body, so the monitor alerts
and its mail says why (area, count and since; the error texts stay on the card, as an Ablage
error can carry an Einsatz's SharePoint path). That is the healthchecks.io convention; a monitor without a `/fail`
endpoint sees no ping and alerts after its grace time. Client errors stay on the card only.
The monitor mails when its state changes, not per item: an item that comes while another one is open
is in the next body and on the card, and the all-clear comes when the whole list is empty.
While it is unset it is also the «Überwachung» row on the «Einrichtung» card a fresh admin
lands on, so it is hard to leave undone by accident.
Configure the check to match: **period 1 min, grace ~3 min**, which alerts about four minutes
after the app goes quiet and still absorbs a single dropped ping (a failed ping is logged and
swallowed, so the next attempt is 60 s later). A longer period is not wrong, it just buys the
outage more time. When the pings stop, the monitor tells *you* – instead of an Einsatzleiter
telling you at 03:00, holding a tablet that shows a spinner.

Worth watching alongside it: **disk**. `/admin` → System reports storage use, and the volume is
shared by media, the reference blobs and the pre-migration dumps. A full volume flips `/ready`
to 503, which on compose does not restart anything. Under 10 % free the heartbeat above says so
before that; the disk of the database, when it is a different one, is not watched.

## 6. Backups & data protection

- **Back up two things, together:** the Postgres database and the asset volume
  (`MEDIA_STORAGE_DIR`, the `storage` volume). A DB restored against an older/newer volume
  leaves media rows pointing at missing blobs – capture both at the same time.
- **`scripts/backup.sh` does both** (dump + volume tarball into one directory, with
  retention via `BACKUP_KEEP`, default 14 – settable in `.env`, which is the only place cron
  will ever see it). It writes **`db-<stamp>.sql.gz` and `storage-<stamp>.tar.gz`**; those two
  names are what `scripts/restore.sh` pairs up, so leave them alone. The current image must
  include `app.backup`; keep host scripts and image on the same release.
- **Incident edits continue during capture.** Before the SQL snapshot starts, a shared volume
  guard makes file deletion retain obsolete originals. After the dump, the helper pins the
  complete files with hardlinks; compression reads those fixed inodes while the app continues
  writing new versions. Old files are reclaimed after pinning, or by the next backup if the
  helper was killed. Repeated uploads use immutable keys, including content-addressed branding.
  Derived caches may be newer than the SQL snapshot; original referenced files remain available.
- **Allow temporary disk space for the compressed pair and replaced files.** Hardlink pinning
  does not copy every original, but compressed output is staged on the storage volume before
  transport to the backup directory. Full-disk or interrupted capture fails without publishing
  a pair or rotating previous backups. A later run removes the abandoned staging directory.
  Prior migration backups and internal scratch files are excluded from the asset archive.
  The helper also works while the app is stopped; it needs the database and storage volume.
- ⚠️ **Three things in `/admin` look like backups and are not.** The **Arbeitsmappe** `.xlsx` is
  list-shaped station data only – no config, no assets, no keys – and re-importing it restores
  none of the rest. **Sicherung → Export** and **«Letzte Änderungen»** cover the whole
  configuration document and every version of it that ever existed, which is the right tool for
  an admin who overwrote something, and no help at all for a dead disk: neither holds an incident,
  a photo, an audio note or a plan PDF. Only the pair above does.

### The schedule

`./scripts/setup.sh` **offers** to install it during a first install, and will install it on
its own against an existing deployment:

```bash
./scripts/setup.sh --backup-cron        # adds the line, then runs it once to prove it works
```

It adds one line to the invoking user's crontab, and then runs that exact command under
`env -i` – cron's near-empty environment – because **`docker: command not found` at 03:30, into
a log nobody reads, is the usual reason a backup job turns out never to have run**.

⚠️ **The proof run only happens for a line the script installed.** It first checks whether this
user's crontab already mentions `scripts/backup.sh`; if it does – including the hand-pasted line
below – it reports «leaving it alone» and returns without testing anything. So the paste-it-
yourself route does **not** get the verification, and that is yours to do: run the line's own
command once under `env -i PATH=… HOME="$HOME"` before you rely on it, and check
`./scripts/doctor.sh` a day later.

If you prefer to paste it yourself, `crontab -e`:

```bash
# Daily at 03:30, keep two weeks. The PATH belongs ON THE JOB, not as a bare `PATH=` line in
# the crontab: a bare assignment is global to the file and silently overrides – or is
# overridden by – whatever else the operator keeps in there.
30 3 * * * cd /opt/kp-front && PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin ./scripts/backup.sh /var/backups/kp-front >> /var/backups/kp-front/backup.log 2>&1
```

The script reads `POSTGRES_USER` / `POSTGRES_DB` from the deployment's `.env` (not from the
calling shell), so a station that changed either one is backed up correctly under cron too.
`./scripts/doctor.sh` reports whether a schedule exists **and** whether it has actually
produced a recent file – an installed line that has never written anything is not a backup.

```bash
# Manual run of the same coordinated procedure:
./scripts/backup.sh /var/backups/kp-front
```

### Restoring

**`scripts/restore.sh` is the procedure.** It restores the database and the storage volume
together, refuses half a pair, integrity-checks both archives *before* dropping anything,
takes a safety copy of what it is about to replace, and counts rows and files afterwards
rather than declaring success:

```bash
./scripts/restore.sh --dry-run backups/db-2026-08-15-033001.sql.gz   # always first
./scripts/restore.sh           backups/db-2026-08-15-033001.sql.gz   # type 'restore' to confirm
```

It finds `storage-<same stamp>.tar.gz` next to the dump by itself. `--db-only` restores a
database alone – that is for the **pre-migration dumps** (§5), which have no storage half; on
an ordinary backup it leaves you with rows pointing at the wrong blobs, and it says so.

The app is stopped **before** its pre-restore safety copy, so that copy includes the final
committed writes before replacement. If stopping or the safety copy fails, nothing is restored;
the app stays stopped. Fix the backup failure and retry. Only when the current database or
storage cannot be backed up, explicitly add **`--skip-safety-copy`**. The confirmation then warns
that the current state will have **no safety copy** to return to; the script never chooses this
exception automatically. It does not skip validation of the backup being restored. By default the
script starts the configured image after restoration; **`--no-start` leaves it stopped** and
prints the restored database revision. A failed restart or readiness check exits nonzero.

The runtime's `pg_dump` 18 also captures the supported PostgreSQL 16 Compose database. Its
header includes `SET transaction_timeout = 0;`, a setting PostgreSQL 16 does not have. Restore
checks the target server version before changing data and, only for targets below 17, omits
that exact statement from the initial dump preamble. It leaves object definitions, literal
COPY data and every other SQL statement untouched; `ON_ERROR_STOP` still stops on any other
error. This is not permission to restore a newer PostgreSQL server's schema into an older major.

Backup and restore share a host-side operation lock next to the resolved environment file
(`.kp-front-operation.lock`). Overlapping invocations stop before changing the deployment;
the restore's own safety backup explicitly joins its parent's lock. Environment files in the
same directory intentionally share this exclusion, and the lock remains outside the storage
volume that restoration replaces. Normal exits and handled interruption release only the
invocation's own lock. A killed process can leave a stale lock: the refusal prints its recorded
operation/PID and the removal command. **Confirm no backup or restore process or maintenance
container is still running before removing it**; the scripts never steal a lock automatically.

> ⚠️ **Do not restore by piping a dump into `psql` on a stack that has booted.** The app runs
> its migrations on boot, so the database already has every table – and `psql` without
> `ON_ERROR_STOP` prints one "already exists" per object, carries on, and **exits 0** on a
> restore that put nothing back. `restore.sh` drops the schema first and stops at the first
> error, which is the difference between a restore and a mess.

- **Do one restore drill** into a fresh stack before relying on the files – the incident
  record is only provably recoverable once you've actually restored it. `--dry-run` is not the
  drill; it is the rehearsal for the drill. The repository runs one every Monday with example data
  (`.github/workflows/restore-drill.yml`): it proves the scripts and the image of the current
  version, not your box, your disk or that your `SECRET_KEY` is written down somewhere safe.
- On **Railway** the database is managed. A SQL dump alone is not a complete deployment
  backup. Coordinated capture requires running `uv run python -m app.backup` in an environment
  with both the deployment database connection and its mounted storage volume; its stdout is
  a transport tar containing `db.sql.gz` and `storage.tar.gz`. Transfer and verify both off-host.
  The Compose scheduling script does not manage Railway volumes; the encrypted off-site backup below
  runs inside the app and covers both halves. Automatic pre-migration dumps
  (§5) are an additional database-only safety copy, not a substitute for the paired backup.
- Single-instance isolation means **all your station's data is in your DB** – strong story for
  cantonal data-protection. If you process personal/operational data, follow your canton's DSG
  guidance. Minimum operational stance for an internal station release: keep exports and database
  backups access-controlled, document who can restore them, and define how long incident records,
  roster data, GPS traces, uploaded plans, photos, and audio notes are retained.

### Encrypted off-site backup to SharePoint

Optional, off by default, and the only backup here that leaves the machine without a host script. It
is also the scheduled backup for a managed host such as Railway. Every night the app dumps the
database, encrypts it and uploads it into one SharePoint folder, with every file that is not there yet.

- **What is kept:** the backups of the last 30 days and the first one of each month for a year. A file
  that was deleted in the app leaves the backup when the last kept night that needs it expires.
- **Who can read it:** only the holder of the private key. The server holds the public key and cannot
  read its own backups. Whoever may open the folder sees dates, sizes and random names.
- **When it runs:** at 01:17, 02:17, 03:17 and 04:17 (Europe/Zurich), until one succeeded. The first
  night copies all files, one at a time; what a night does not finish, the next one continues. While
  an Einsatz runs, the first copy waits, also between two files. Later only more than 200 MB of new
  files wait; a normal night goes through.
- **When it fails:** `/admin` → System shows the last backup. After two days without a success,
  counted from the switch-on, «Braucht Aufmerksamkeit» lists it and the heartbeat monitor (§5.5)
  reports the station as failed. Both also report a backup that works but cannot delete old ones.
- **When a file is missing in the storage:** the backup is made without it, and the log names the file.
- **Where it never runs:** a staging copy, a Railway environment that is not named `production`, a
  development machine and the public demo, whatever their settings say.
- ⚠️ **A cloned project** looks like the live one. Remove the `OFFSITE_BACKUP_*` settings from it before
  it starts: two apps in one folder delete each other's files.
- **What it needs:** temporary space on the storage volume for the encrypted dump and the largest file.
- ⚠️ `SECRET_KEY` is not in it (see below).

**Set it up**, once:

1. Create the key pair on your own computer: `age-keygen -o kp-front-backup.txt`. The file holds the
   private key: store it in the password manager and on paper, and never on the server. **Without it
   every backup is worthless.** The line `# public key: age1…` is the setting `…_AGE_RECIPIENT`.
2. Create a folder for the backups in SharePoint that only the responsible persons can open. The app
   makes its own subfolder. KP Rück can use the same folder.
3. In Entra, register an app for this purpose only, with the Microsoft Graph **application**
   permission `Files.SelectedOperations.Selected` and admin consent, and a client secret. Note the
   secret's expiry date: the backup stops on it.
4. Grant this app the role `write` on that one folder. An administrator sends
   `POST /drives/{drive-id}/items/{folder-id}/permissions` with
   `{"roles": ["write"], "grantedToV2": {"application": {"id": "<client id>"}}}`, for example in
   Graph Explorer. The same drive id and folder id are the settings below.
5. Set all six variables and create the container again (`docker compose up -d`; a `restart` keeps the
   old settings. Railway deploys by itself). A half-set group stops the start and names what is missing.
   `OFFSITE_BACKUP_TENANT_ID`, `OFFSITE_BACKUP_CLIENT_ID`, `OFFSITE_BACKUP_CLIENT_SECRET`,
   `OFFSITE_BACKUP_DRIVE_ID`, `OFFSITE_BACKUP_FOLDER_ID`, `OFFSITE_BACKUP_AGE_RECIPIENT`.
6. The next morning, check `/admin` → System, then **do one restore** as below before you rely on it.

The app may also delete in this folder, because it removes expired backups. SharePoint keeps deleted
files in its recycle bin for 93 days, so a stolen app secret does not end every copy at once.

**Restore.** The target must be empty: a new database without tables and an empty storage directory
(`lost+found` and similar files of the volume itself may be there). The script refuses anything else.
⚠️ No app may run on the target during the restore: the script cannot see that.

1. Copy the whole backup folder, the subfolder `kp-front-files` included, to the machine that restores
   (OneDrive sync, or «Download» in the browser and unpack it). Put the private key file beside it.
2. Prove the backup first. This changes nothing. Repeat it about once a quarter:
   a night does not read the files again that are already in the folder, so only this finds a file that
   was damaged there later:

   ```bash
   docker run --rm -v /path/to/copy:/backup:ro -v /path/to/keys:/keys:ro -v /path/to/new-storage:/storage \
     ghcr.io/feuerwehr-oberwil/kp-front:<tag> \
     .venv/bin/python -m app.offsite_restore --app kp-front --folder /backup \
     --key /keys/kp-front-backup.txt --storage /storage --check
   ```

3. Run it again without `--check` and with the target: `-e RESTORE_DATABASE_URL` (exported before, so
   the password is in no command line). `--set <name>` takes an older night than the newest.
   For a database in Docker Compose, which has no public address, add `--network <project>_default`
   before the image name (`docker network ls` shows the name).
4. It checks every file against its checksum, moves the files into place, then restores the database in
   one transaction and compares the number of rows of every table. A wrong key, a missing file or a cut
   file stops it, and the target stays as it was. If the machine stops in between, look into the
   database first with `psql`: `SELECT pg_advisory_lock(7340217);` waits until a restore that still runs
   there has ended, then `\dt` lists the tables. No tables: empty the storage directory and run it again. Tables: the
   restore was finished, keep the files and go on with step 5. Exit code 0 is a complete backup; **3
   and «INCOMPLETE»** mean that files were already missing when the backup was made; the script
   names them. Both directories must be readable, and `/storage` writable, for uid 10001, the user of
   the image. For a volume that this machine cannot mount, restore into a local directory and copy its
   content there.
5. Start the app with the **same `SECRET_KEY`** as before, log in, open an Einsatz and its photos.

`scripts/offsite-drill.sh <image>` runs the whole way with example data and without SharePoint; the
weekly restore drill includes it.

### Rolling back across a schema upgrade

An older image cannot run a database whose migration revision it does not recognise. The
supported recovery is an **explicit restore of a backup taken before that upgrade**, followed
by selecting the matching older image. This replaces the running record: **work recorded after
the backup will no longer be in the running database**. The pre-restore safety copy preserves
the current state separately; it is not automatically merged into the recovered deployment.

Before a planned upgrade, take a paired `scripts/backup.sh` backup and record the image version
that produced it. Prefer that pair for rollback. The automatic pre-migration dump has no storage
half: `--db-only` cannot recover a photo or plan whose file was removed after the dump. Keep
`SECRET_KEY` unchanged throughout.

Keep the **current image selected while restoring**. Its maintenance container takes the
safety copy even with the app stopped. Do not select an older image first: it may not contain
the current backup helper.

```bash
# Rehearse against the paired backup taken before the upgrade; then explicitly confirm restore.
./scripts/restore.sh --no-start --dry-run backups/db-<stamp>.sql.gz
./scripts/restore.sh --no-start           backups/db-<stamp>.sql.gz

# If only the automatic pre-migration DB dump is available, use these instead:
./scripts/restore.sh --db-only --no-start --dry-run pre-migrate-<stamp>.sql.gz
./scripts/restore.sh --db-only --no-start           pre-migrate-<stamp>.sql.gz
```

The restore reports the recovered schema revision and leaves the app stopped. Now **edit
`KP_FRONT_TAG` in `.env` to the previous version that matches that backup**, then:

```bash
docker compose pull app
docker compose config --images           # check the app image really is the selected version
docker compose up -d                     # add --profile tls if Caddy also needs to be started
./scripts/doctor.sh
```

A source-build override can replace the image named by `KP_FRONT_TAG`; resolve that before
starting. For a non-default environment file, pass the same `--env-file <path>` to restore and
every Compose command. Do not simply run `up` against the newer image after restoring: it would
immediately migrate the recovered database forward again. Once running, log in and open a
restored incident and its photos before returning the deployment to service. On Railway the
same ordering applies through its database/volume restore and deployment controls; the Compose
script does not manage Railway resources.

### ⚠️ Back up `.env` somewhere else – `SECRET_KEY` is the key to two things

The dump and the volume tarball hold the data. They do **not** hold `.env`, and `SECRET_KEY` is
what makes the data usable:

- It **peppers every PIN hash.** Restore a database without the same `SECRET_KEY` and every
  account is locked out, with no way to tell that from "wrong PIN".
- It **derives the key every stored integration credential is encrypted under** (§4). Under a
  different `SECRET_KEY` those rows cannot be opened at all: Divera, Traccar, Web Push, STT, both
  webhook intakes and the monitor ping report themselves in «Verbindungen» as
  «unlesbar, bitte neu setzen» and stay off until somebody types each one in again. That is
  deliberately loud rather than silent – an undecryptable value is never shown as merely
  "not configured" – but it is still every integration down at once.

Which is the same never-rotate rule as always, with one more consequence attached. That
encryption is also why a stolen dump is worth less than it looks: the ciphertext is in the
backup and the key never is. Keep a copy of `.env` wherever you keep the ADMIN_SECRET – a
password manager, a sealed envelope in the Magazin – not only on the box the backups are
protecting.

## 7. "Can you host it for us?"

**Not today.** KP Front is self-hosted only: you run it, you own the data, and there is no
service to buy. Running one station needs a small VPS and the steps in `SETUP.md` – no build
toolchain, no ongoing maintenance beyond `docker compose pull` and a backup job.

If that is genuinely out of reach for your corps, say so in a
[discussion](https://github.com/feuerwehr-oberwil/kp-front/discussions). Whether a managed
offering is ever worth setting up depends on how many stations are in that position, and right
now we don't know.

## 8. Troubleshooting

**Start with `./scripts/doctor.sh`.** It is read-only – it starts nothing and writes nothing,
so it is safe to run during an incident – and it recognises the failures below by name: a port
collision, a restart loop, an unwritable volume, a dead database, a green stack with an empty
roster, a nearly full storage volume, and a backup schedule that is missing or has stopped
producing files. It prints the command that fixes what it finds. It is the same diagnosis
`setup.sh` gives on install day, which used to be the only day you could get it.

- **The `app` container restarts in a loop (`docker compose ps` shows it Restarting):** read the
  reason – it is in the logs, not on any screen the app serves.

  ```bash
  docker compose logs app | tail -n 40
  ```

  Most often on a first boot: **`SEED_PIN is required in production`**. Seeding runs before the
  app can serve anything (`backend/app/main.py` · `await seed_users()`, outside any try/except)
  and refuses to seed the seed file's publicly-known PIN (`backend/app/seed.py` ·
  `resolve_seed_pin`), so the process exits and `restart: unless-stopped` starts it again. Set a
  6–12-digit `SEED_PIN` in `.env` (not 000000/123456 – those are rejected too) and apply it:

  ```bash
  docker compose up -d          # add --profile tls if you run Caddy
  ```

  Nothing is lost: the migrations already ran, the refusal only stops the account seeding, and
  seeding runs again on the next boot because there is still nothing to seed over. The other
  lines worth looking for in the same output: a missing `SECRET_KEY`/`POSTGRES_PASSWORD`
  (compose names them in the error), and a refused pre-migration dump (§5).

  ⚠️ On the old **v0.6.0** image this same cause produces no restart loop at all – seeding is
  wrapped in a `try/except` there, so the stack comes up green with an empty roster and the
  only trace is a *"Seeding failed (continuing)"* line. If everything is healthy and nobody can
  log in, that is what you are looking at: [`SETUP.md` §1](SETUP.md) has both shapes and the fix.
- **`Bind for 0.0.0.0:8000 failed: port is already allocated`:** something else on the host owns
  the port. Set a free `APP_PORT` in `.env` and run `docker compose up -d` again – see §3.
- **Reference WMS does not load:** browser requests go directly to the configured WMS/WMTS.
  The provider must allow browser access from your deployment origin. If it does not, use a
  provider-supported public endpoint or proxy the layer through infrastructure you control.
- **Hydrants / Leitungskataster appear shifted:** check the uploaded coordinate reference system.
  KP Front expects runtime GeoJSON positions in WGS84 (`EPSG:4326`). Convert LV95/LV03 source data
  during import; do not relabel Swiss projected coordinates as latitude/longitude.
- **Everyone is logged out or PINs stop working after restart:** `SECRET_KEY` changed. Restore the
  previous stable value if possible. If it is gone for good, the way back is
  **`python -m app.reset_roster`** – it rewrites every user in the seed file with a PIN you pass,
  and deactivates everyone not in it, so run it with the *target* deployment's `SECRET_KEY` and
  `DATABASE_URL` (`CONFIGURATION.md` §9g has the exact invocation and the caveats). On a
  Docker-only host it needs no toolchain either:
  `docker compose exec app uv run python -m app.reset_roster`. Check `/admin` → Verbindungen in
  the same pass: the stored credentials are encrypted under a key derived from that same value,
  and they will be showing «unlesbar» (§6).
- **`ADMIN_SECRET` is lost – nobody can open `/admin`:** this one is **not** a
  never-rotate secret, and it is the exception worth knowing. It encrypts nothing and signs
  nothing; it is simply the value the admin login is compared against. Put a new one in `.env`
  (`openssl rand -hex 24`, ≥16 chars) and restart the app – `docker compose up -d`, or set the
  variable on the Railway service, which redeploys. Nothing else is affected: no PIN, no stored
  credential, no config version, no incident. Existing admin sessions are revoked immediately:
  each admin JWT carries a fingerprint of the current `ADMIN_SECRET`, and every protected request
  checks it (`backend/app/auth/security.py` · `admin_secret_fingerprint`). A browser that was
  already logged in is sent back to the admin login on its next request. (Compare `SECRET_KEY`
  above, where the same move is an outage.)
- **Migration failure on boot.** The app never finishes starting, so nothing it serves can help
  you – this is a terminal procedure by definition. In order:

  ```bash
  docker compose logs app | tail -n 60 > ~/kp-front-migration-failure.log   # 1. keep the reason
  docker compose stop app                                                   # 2. stop the loop

  # 3. The safety dump the failed boot already took for you, newest 5 kept, INSIDE the volume:
  docker compose run --rm --no-deps -T app ls -1t /data/storage/backups
  docker compose run --rm --no-deps -T app cat /data/storage/backups/pre-migrate-<stamp>.sql.gz \
      > pre-migrate-<stamp>.sql.gz          # copy it OUT before you touch anything

  # 4. If recovery needs the pre-upgrade DB, restore WITHOUT restarting the newer image:
  ./scripts/restore.sh --db-only --no-start --dry-run pre-migrate-<stamp>.sql.gz
  ./scripts/restore.sh --db-only --no-start           pre-migrate-<stamp>.sql.gz
  ```

  `run --rm --no-deps` rather than `exec` in step 3 on purpose: the app container is not
  running, and that is the only reason you are here. A failed migration transaction leaves
  the old schema intact, so restoring may be unnecessary; first read the actual error. When
  restoration is needed, follow [the schema rollback procedure](#rolling-back-across-a-schema-upgrade)
  to select the matching older image **after** restoring and before any restart. **Do not delete the Postgres volume as a
  recovery shortcut** – it is the thing you are trying to save.

---

*See also: `CONFIGURATION.md` (what data to provide), `ARCHITECTURE.md` (how it fits together).*
