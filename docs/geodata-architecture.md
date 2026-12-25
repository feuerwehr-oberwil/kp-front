# Geodata architecture

How per-station reference geodata (hydrants, Leitungskataster, canton WMS, …) flows from
external sources into the map. The governing rule: **no station data lives in this repo.** The
app ships only base maps + operational Lage layers; everything else is loaded into a deployment
at runtime from a station's own (often private) data.

See also [`CONFIGURATION.md`](CONFIGURATION.md) §2 (layer schema) and §9d (the `admin_geodata`
CLI). Restricted utility cadastre (gas/electricity/water/sewer) is held under data-sharing
agreements – it stays in a **private data repo**, never here.

## End to end

```mermaid
flowchart LR
  subgraph SRC["Sources"]
    GV["GeoView BL WFS (Nevis SSO)<br/>water · gas · sewer · electricity"]
    BFE["BFE · geo.admin.ch<br/>(PV, open data)"]
    FG["local FireGIS .dgf / .xtf<br/>(offline fallback)"]
    WMS["Kanton BL WMS<br/>(hazards · springs)"]
  end

  subgraph PRIV["private data repo (kp-front-data-<station>)"]
    FETCH["fetch_geodata.py<br/>WFS + identify, LV95 → WGS84"]
    CONV["leitungskataster_to_geojson.py<br/>(offline fallback)"]
    GJ["geojson/*.geojson<br/>(WGS84 [lng,lat])"]
    MAN["geodata.manifest.json<br/>(id · group · colour · symbol · file/tiles)"]
  end

  GV --> FETCH --> GJ
  BFE --> FETCH
  FG -. "convert-local" .-> CONV --> GJ
  GJ --- MAN
  WMS -. "URL only (no file)" .-> MAN

  subgraph DEP["deployment (one per station)"]
    STORE[("reference store<br/>/api/reference/geo:slug")]
    CFG[("deployment_config<br/>.referenceLayers")]
    FE["frontend"]
    MAP["Lage / Plan map"]
  end

  GJ -- "upload" --> STORE
  MAN -- "render config" --> CFG
  STORE --> FE
  CFG --> FE --> MAP
```

`just update` in the private repo runs the left half (fetch → validate → push); the deployment
serves the right half. `fetch_geodata.py` is the source-of-truth pull (GeoView BL WFS +
federal PV); `leitungskataster_to_geojson.py` is an offline fallback from local FireGIS files.
WMS layers carry only a tile-URL in the manifest – no file is stored.

## Ingest – three ways in, two things written

Every path writes the same two things: the **GeoJSON file** (→ reference store) and the **render
config** (→ `deployment_config.referenceLayers`). They differ in *where they run* and *what they
touch*, because file writes land on whatever host runs the code.

```mermaid
flowchart TD
  MAN["manifest + geojson/"]

  subgraph A["CLI · admin_geodata"]
    L1["load<br/>(server-side)"]
    L2["load --config-only<br/>(where DATABASE_URL reaches the DB)"]
    L3["push --base URL<br/>(workstation → server API)"]
  end
  UI["/admin → Kartenebenen<br/>(GeoJSON-Ebene anlegen / Datei ersetzen)"]

  STORE[("reference store<br/>(server volume)")]
  CFG[("referenceLayers<br/>(DB)")]

  MAN --> L1 --> STORE
  L1 --> CFG
  MAN --> L2 -. "config only" .-> CFG
  MAN --> L3 -->|"PUT /api/reference"| STORE
  L3 -->|"PUT /api/config"| CFG
  UI -->|"PUT /api/reference"| STORE
  UI -->|"PUT /api/config"| CFG
```

| Path | Runs | Files? | Config? | Use when |
| --- | --- | --- | --- | --- |
| `load` | **server-side** (storage = the server volume) | ✅ | ✅ | first seeding a deployment from a shell that has the data |
| `load --config-only` | wherever `DATABASE_URL` reaches the DB – inside the app container / on the server, or a managed DB with a reachable URL | – | ✅ | files already on the server; you only changed colours/labels/groups |
| `push --base URL` | workstation → server **API**, authenticated with `--admin-secret` / `KP_ADMIN_SECRET` | ✅ | ✅ | **refresh a live deployment's data** from your machine (`just geodata-push`) |
| `/admin` → Kartenebenen | browser → server API | ✅ (one file) | ✅ | **the everyday door**: add or replace a single layer without a terminal. A replace bumps the dataset version in place, so consumers keyed on `?v=` re-fetch. Needs an unlocked admin session – both writes are admin-only |

**The storage caveat (why `push` and `--config-only` exist):** a plain `load` writes the GeoJSON
to its *local* `MEDIA_STORAGE_DIR`. Run on any host other than the server (a laptop with a
reachable `DATABASE_URL`, say) it would point the DB rows at files the server can't see.
`--config-only` skips the files, but it still writes the DB directly, so it runs where
`DATABASE_URL` reaches the database – inside the app container on a compose deployment, whose
Postgres publishes no port ([`STATION-DATA.md`](STATION-DATA.md)), or anywhere for a managed DB
with a reachable URL. From a workstation, `push` is the path (files go through the API, server
writes its own volume). GeoJSON is validated as a
**WGS84 `[lng,lat]`** FeatureCollection – LV95-looking coordinates are rejected at every entry.

## Runtime render

```mermaid
flowchart LR
  GET["GET /api/config"] --> RES["resolved config<br/>(deploymentConfig.ts)"]
  RES --> RLF["referenceLayersFromConfig()"]
  RLF --> DI["deriveInitial()<br/>built-in layers + config layers (deduped by id)"]
  DI --> ST["layers state"]
  ST --> ML["MapLayers"]
  ML -->|"geojson: fetch /api/reference/geo:slug (bbox-cropped)"| STORE[("reference store")]
  ML -->|"wms/wmts: raster tiles"| EXT["canton WMS"]
  LS["workspace layerState<br/>(persisted visibility)"] --> DI
```

At boot the frontend fetches `/api/config`, turns `referenceLayers` into `LayerDef`s, and merges
them with the built-in base + operational layers (`deriveInitial`). Because a layer's **`id`** is
the key for persisted `layerState`, the same ids in the manifest mean a station's saved layer
visibility carries across a data refresh. GeoJSON layers fetch from the reference store
(bbox-cropped to the incident); WMS/WMTS layers draw raster tiles straight from the canton.

**The server cuts each crop once** (`api/reference · _cached_crop`): at alarm time every device
warms the same layers for the same box, and the service worker revalidates them on every app
start. The process keeps the gzipped crop per (storage key, box) – 25 MB cap, oldest out – and
requests that arrive during a cut wait for it. A replaced layer gets a new storage key, so a kept
crop is never stale. The crop carries a weak `ETag` (build + storage key + box) and
`Cache-Control: private, no-cache`: a device that still has it gets a 304 without any cut.

**Who does the GeoJSON fetch** (review round 7): the app, not MapLibre — `lib/layerData` streams
the file while the layer is switched on, counts the bytes against the `Content-Length`, parses it
once and hands the collection to the source. MapLibre pointed at the URL would download it a
second time inside its worker and, worse, say nothing meanwhile: a station's «Leitungen» is
megabytes, and the Ebenen row stood there unchanged until it was done. The row now carries the
app's own `ShellLoader`, «Wird geladen … 1.2 MB von 3.4 MB» and a determinate bar (`LayerPanel`). The size it
divides by is the endpoint's own `X-Raw-Bytes` header, never `Content-Length`: the API gzips
anything over 1 KB, so `Content-Length` counts compressed bytes while the browser's stream hands
out decoded ones — dividing by it claimed «3.4 MB von 900 KB». Without a raw size the loader
stands alone, an empty file says «Keine Daten in dieser Ebene», and a
refused one says so and is retried by switching the layer off and on. Parsed collections stay in
memory, so a second toggle costs nothing.

**The first view, under the opening cover** (25.12.2026). An Einsatz opens behind the snail
(`lib/bootCover`), and the snail waits for the Karte's first complete frame. While it stands,
nobody sees the map, so the map opens in one go:

- it is **born with the frame it ends on** (`lib/mapView` · `firstViewState`), not on the
  Einsatzort with a second view after it;
- its first style **already holds the one base raster on screen** (`lib/baseRasters` ·
  `firstMapStyle`), so the tiles leave with the map and not after two React passes. Theme, base or
  link moved meanwhile → `lib/useOpeningTiles` · `useBornStyle` paints or hides that raster before it
  asks for a tile, and `MapLayers` adds the right one as always;
- its tiles come **without their 300 ms fade** (`useTileFade`); one second after the cover the fade is back;
- the drawings, the labels and the frame are worked out **once the style stands**, while the tiles are
  on their way. A tablet turned meanwhile is framed again at `load`.

Tried and measured without a gain on a tablet: the symbol pack and MapLibre's worker asked for with the
app's chunk. The map then mounts in the workspace's first render, and every render of the start
carries it.

⚠️ The cover lifts on the first `idle` **after** the first React pass that follows `load`
(`lib/useMapOpening`). An earlier `idle` can be a base map without its Lage. A map that opens in
view (Karte & Objekte, a map rebuilt after a lost WebGL context) keeps the old order: base first
and fading in, drawings with `load`.

## Why it's shaped this way

- **No station data in the repo** → clean open-source, no licensing/security exposure; each
  station brings its own data via the manifest.
- **Single-tenant** (one deployment = one station) → config is a single `deployment_config` row;
  no per-tenant layer scoping.
- **Manifest = one contract** → the same file drives the CLI, the API push, and documents the
  render config; `id`s tie data, config, and persisted visibility together.
