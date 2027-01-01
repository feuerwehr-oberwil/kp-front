# API reference

KP Front's backend is a single FastAPI service that **serves the SPA same-origin** and exposes
its HTTP API under `/api/*`. There is no separate API host and no CORS surface apart from the visit beacon
(`POST /api/hit`, below) – one deployment
is one station (single-tenant). Most users never touch the API directly: the app is the client,
and per-station setup goes through `/admin` in a browser, or through the
[admin CLIs](#configuration--data-cli) where a station wants its config as reviewable files. This
page is for integrators and contributors.

## OpenAPI schema

The full contract is committed as [`openapi.json`](openapi.json) (regenerate with `just openapi`).

The frontend reads its wire types off the same file: `just openapi` also writes
`src/lib/api/schema.d.ts` (`pnpm openapi:types`, kept fresh by `src/lib/api/schema.test.ts`), and
the types in `src/lib/api/*` are aliases of it (`src/lib/api/wire.ts` · `Out<…>` / `In<…>`), so a
field renamed or retyped on the server fails `tsc` in the client. Where the client deliberately
differs – a field an older cached copy lacks, a field only the device writes – the alias says so
(`CachedWithout`, an intersection). A response the server types only as `dict` stays hand-typed in
the client; a hand-typed request body is checked against the server's model with `Fits`.

Interactive docs (`/docs` Swagger, `/redoc`, `/openapi.json`) are served **in development**. In
production they are **off by default** – set `EXPOSE_API_DOCS=true` to enable them on a deployed
instance for integration work.

| Environment | `/docs`, `/openapi.json` |
| --- | --- |
| dev (`uv run uvicorn …`) | always on |
| production | off, unless `EXPOSE_API_DOCS=true` |

## Authentication

PIN-kiosk flow issuing JWTs as **httpOnly cookies** (single-origin, so no tokens in JS):

1. `GET /api/auth/roster` – public list of login tiles (active users, no secrets).
2. `POST /api/auth/login` `{user_id, pin}` – sets `access_token` + `refresh_token` cookies.
3. `POST /api/auth/refresh` – rotates the pair; `POST /api/auth/logout` revokes them.
4. `GET /api/auth/me` – the current user.

**Two authorization layers:**

- **Incident role** – `editor` (can mutate incident state), `el` (Einsatzleiter function,
  since 2026-09-07: reads everything, writes ONLY the record domains – attendance/shifts/bands,
  mittel, checklists, reportMeta/attachments/reportSignatures/handoverSignatures – through `PUT …/workspace/record`, plus journal
  rows, record-vocabulary events, media uploads and, since 2026-09-10, the Einsatzdaten
  correction: `PATCH /incidents/{id}` restricted to `EL_META_FIELDS` (title, type, priority,
  text, address, lat, lng, started_at, is_exercise) – the lifecycle fields `status`,
  `is_archived` and `report_done_at` stay editor-only), and `viewer` (read-only). Mutating
  incident endpoints require `editor`; the record slice, journal/event appends, media
  uploads and the Einsatzdaten fields of the incident PATCH admit `el` too.
- **Deployment admin** – the `/admin` surface and admin-write endpoints (config, branding,
  system, user CRUD, geodata/objects) require an **admin session**, unlocked by the deployment
  `ADMIN_SECRET` via `POST /api/admin/login` `{secret}` – separate from the editor PIN, and
  fail-closed when `ADMIN_SECRET` is unset. See [CONFIGURATION.md](CONFIGURATION.md) §5.

## Endpoint groups

| Prefix | Purpose | Auth |
| --- | --- | --- |
| `/api/auth/*` | login / refresh / logout / me; user CRUD (`/users`) | public · admin (user CRUD) |
| `/api/auth/microsoft/*` | optional «Mit Microsoft anmelden»: `start` redirects to the tenant, `callback` sets an ordinary account session – never an admin one ([`microsoft-login.md`](microsoft-login.md)) | public · 404 until configured |
| `/api/admin/*` | admin-session login / logout | secret |
| `/api/admin/session` | whether admin is configured at all and whether this browser holds an admin session – never the secret | public |
| `/api/config`, `/api/branding`, `/api/system` | deployment config (`PUT` needs `If-Match`; `POST /validate` is the dry run; a write that would empty a populated section is 409 unless `?force=true`; `/history` lists earlier saves and `…/{id}/restore` brings one back), branding assets (a picture over the pixel limit is **413**, as at `/api/media`), maintenance status incl. connector states and the `setup` block | read: a short public list without a session (`partial: true` – branding, demo switch, Microsoft-login switch), the document with one (config) · admin (writes) |
| `/api/integrations/credentials*` | integration credentials + their audit trail (see below) | admin |
| `/api/integrations/*` (the rest) | the Objektbesuche organizer API: catalogue, objects by the organizer's own ids, visit programmes and lists, the change feed, visits, reports and photos ([`object-visits.md`](object-visits.md)) | organizer key (`Authorization: Bearer`, fail-closed) |
| `/api/station-workbook/*` | the station-data `.xlsx` – export, preview, import (see below) | admin |
| `/api/incidents/*` | incident CRUD, workspace sync, the journal (`…/{id}/journal`), append-only events (`…/{id}/events`, `snapshot`, `samples`, `state`, `verify`); `GET …/workspace?have=<rev>` may answer what changed since that revision instead of the blob, and `PUT …/workspace/changes` is the full save sent as what it changes ([`sync-and-offline.md`](sync-and-offline.md#the-difference-instead-of-the-blob-25122026)); `PUT …/workspace/record` is the record slice an `el` session may write; a workspace save (full, `…/changes`, `…/trupps` or `…/record`) stamped with an older `schemaVersion` than the stored blob is **409 `workspace_older_build`** – the slices send `schemaVersion` since 30.10.2026, one without it counts as 3 ([`sync-and-offline.md`](sync-and-offline.md)); whole-incident hard delete is the narrow exception | editor (mutations, incl. deleting an **Übung** created as one) · `el` (record slice, journal, Einsatzdaten) · admin (hard delete of a real, archived Einsatz) |
| `/api/objects/*`, `/api/reference/*` | object library + plans, reference geodata layers, checklist diagrams (over the pixel limit: **413**, as at `/api/media`); `GET /api/reference/{id}/alignments?v=N` serves the station-approved fit of one plan revision. `GET /api/reference` and `GET /api/reference/{id}` answer `If-None-Match` with a 304; `?form=c1` = a `geo:` layer or register in columns ([`geodata-architecture.md`](geodata-architecture.md)) | read auth · admin (writes) |
| `/api/reference/objects`, `/api/reference/building` | «Karte & Objekte»: every station object (key boxes included) with plans, floors and last visit; the Gebäude card's register facts for any point, no incident ([`karte-objekte.md`](karte-objekte.md)) | account sessions + admin · never a link (403) |
| `/api/admin/plan-alignments/*` | the pre-computed plan alignments: list (metadata only – never the building outlines), outline (one sheet’s reference geometry, drawn per review tile), preview (`?thumbnail=true`), approve (with optional corrected pairs), reject, retry, undo, and `PUT …/floors` – the whole Geschoss list of one revision, replaced as one document: each row is a `page` + signed `index` + `part` (a storey drawn in several pieces – two wings of one 1. OG – has one row per drawing, each with its own `clip` and `join`; absent = 0). Nothing reaches an incident before an approval. Every row carries `marker_notes` (list and detail): what this revision's own `§` markers said – `warnings[]` as codes plus `storeys_found`/`storeys_written`/`geo_pairs`, `null` on an unmarked sheet – so a plan that prepared nothing can say why | admin |
| `/api/plan-scales` | the station document (Massstäbe, Georeferenzen, measured sheet aspects); `PUT` carries `If-Match`, a stale token is 409 – a headerless PUT is still accepted for one release | auth |
| `/api/sharepoint/*` | the SharePoint pull: status per area, run now, probe the tenant | admin |
| `/api/media/*` | photo / audio / file upload (editor and el) and serve (auth, viewer within its window); a photo, a recording (WebM, Ogg, WAV, MP3, M4A) and a PDF are stored only when their first bytes carry that type's signature (415 otherwise) – a signature check, not a guarantee the file plays. A photo over the pixel limit (`app/image_safety.py`: a baseline JPEG 268 MP, PNG and progressive JPEG 64 MP, WebP 24 MP) is **413**; `GET …/thumb` answers **404** for a photo it cannot thumbnail, never the original. `GET …/page` is a Tafel photo page's picture (docs/board-templates.md › Foto-Seiten): an upright JPEG ≤ 2200 px, photos only, stored once as `<key>.page.jpg` – **404** like the thumbnail (never the original), **503** while its render waits; on no link allowlist | editor · el (upload) · auth (serve) |
| `/api/media/{id}/transcribe`, `…/transcription*` | the speech-to-text job, its unreviewed segments and the decisions on them | editor |
| `/api/personnel/photos`, `/api/personnel/{id}/photo` | the crew's small photos: all of them in one answer (`If-None-Match` → 304), set, remove ([`roles-and-access.md`](roles-and-access.md#crew-photos)) | account sessions + admin · never a link (403) · admin (writes) |
| `/api/personnel/*`, `/api/divera/*`, `/api/traccar/*` | roster, alarm/roster pull, vehicle GPS | editor |
| `/api/weather`, `/api/geocode/*` | wind badge, address search and reverse geocoding (backend-proxied); `/api/weather/layer` and `/api/weather/radar/{key}.png` serve the MeteoSwiss precipitation radar the server downloaded | auth · public (the radar PNG) |
| `/api/overpass/*` | building outlines for «Umrisse», proxied to the Overpass mirrors | auth |
| `/api/push/*` | VAPID public key, Web-Push subscribe / unsubscribe | auth |
| `/api/alarms`, `/api/firehub/*` | generic alarm intake (`POST /api/alarms`, `…/milestones`) and the FireHub webhook – each auto-opens an incident ([`ALARM-INTEGRATIONS.md`](ALARM-INTEGRATIONS.md)) | `ALARM_WEBHOOK_SECRET` (`?secret=` or `X-Webhook-Secret`, fail-closed) |
| `/api/capture/*` | the Erfassungs-Poster: reachable incidents, roster (names and ranks, no Divera id), the config parts its form reads (`/config`), the attendance part of the workspace, journal, Rapport-Beilage; `/secret` mints, rotates or disables the poster token | poster token (fail-closed) · admin (`/secret`) |
| `/api/stats/*` | `GET /incidents` – the read-only statistics export ([`STATS-EXPORT.md`](STATS-EXPORT.md)); `/secret` manages its token | stats token (fail-closed) · admin (`/secret`) |
| `/api/object-visits/*` | Objektbesuche field API: catalogue, visits, attachments, revisions, report PDF | auth (writes per `objectVisits.captureRoles`; never a link session) · admin (read) |
| `/api/admin/object-visits/*` | Objektbesuche admin view: every visit, the delivery outbox and retry, notify settings, destination test, ZIP export | admin |
| `/api/incidents/{id}/report/pdf`, `…/tafel/pdf`, `…/zeitplan/pdf`, `…/handover/pdf` | `POST` – render the Einsatzrapport, the Tafel, the Zeitplan and the sheet «Übergabeprotokoll» (the receiver's copy of «Übergabe Einsatzort», one page) as PDF (read-only output). The Rapport and the «Übergabeprotokoll» answer with `X-Signatures-Left-Off`: the signatures that were sent and are not on the paper (`el`, `kdt`, `handover`) | auth |
| `/api/print/status`, `/api/print-jobs/{id}`, `/api/incidents/{id}/report/print`, `…/zeitplan/print` | the station print relay behind «Ausdrucken»: `status` says whether a relay is configured and its agent is online; the two `POST`s queue the server-composed Rapport or Zeitplan PDF (`…/report/print/prewarm` warms the tile cache first); `GET /api/print-jobs/{id}` is the job's state, `DELETE` cancels a queued one. Off (`available: false`) without the `PRINT_AGENT_SECRET` credential. The Erfassungs-Poster has twins under `/api/capture/*` | auth (a viewer's Rapport carries its own Einsatz's media only; cancel: editor any job, others only their own) |
| `/api/print-agent/*` | the on-site print agent's side of the relay, pull-only: `POST /claim` long-polls for the oldest queued job (and is the heartbeat), `GET /jobs/{id}/file` fetches its PDF, `POST /jobs/{id}/status` reports printed or failed | `X-Print-Agent-Secret` header (fail-closed: 403 while unset) |
| `/api/incidents/{id}/positions` | «Standort teilen»: `POST` reports the caller's own position (one row per person, overwritten), `DELETE …/{person_id}` stops sharing, `GET` is the command post's list. Ephemeral, never on the record; off in demo mode | auth · the alarm link may `POST` and `DELETE` its own, never `GET` · editor (remove somebody else's) |
| `/api/incidents/{id}/building` | the Gebäude card of an Einsatz: GWR and BFE register facts, the Einsatzobjekt's Sofortmassnahmen and Bemerkungen, its last Objektbesuch ([`building-card.md`](building-card.md)) | auth |
| `/api/incidents/{id}/signature-check` | does a Rapport signature hold for the signed part this page shows? For a view link, whose crew list is cut; reads only, 409 when the page's copy is behind | session or view link |
| `/api/incidents/{id}/view-link`, `…/atemschutz-link`, `…/einsatz-link` | read, mint and revoke the per-Einsatz links an editor shares; the view link ends after 90 days (`expires_at`), and a `POST` then makes a new one ([`roles-and-access.md`](roles-and-access.md)) | editor |
| `/api/incidents/{id}/offline-attachment` | `POST` [the original of an offline Einsatz](#offline-original) to its running match | editor who opened the offline Einsatz |
| `/api/incidents/{id}/atemschutz-link/confirmation` | `GET` reads the handover time. `POST` confirms the handover. A retry returns the first confirmation time. | current Atemschutz QR for this Einsatz only |
| `/api/incidents/{id}/media.zip` | every photo and recording of one Einsatz as a ZIP | auth |
| `/api/incidents/{id}/presentation` | the Präsentationsmodus: `GET` the live poll (`client`, `known`, `since`, `wait=1`), `POST` start, `DELETE` end, `POST …/signal` join · leave · view · pointer – in memory, never stored ([`presentation.md`](presentation.md)) | auth (poll, signal – the view and alarm links too) · editor (start, end) |
| `/api/incident-link/*` | exchange an alerting system's link token for a read-only session on one incident (`/l/<token>`); the two **standing** links – the Stations-Terminal (`/l/t<secret>`, enrolls a device cookie) and the fixed Atemschutz URL (`/l/s<secret>`) – bind to whichever Einsatz is open; key management and rotation for all three | station keys (session) · admin (keys) · fail-closed |
| `/api/diag/client-error` | client error sink (bounded, logged at WARNING) | none |
| `/api/diag/boot` | one log line per app launch with the device's own boot timings – throttled per source, bounded, logged only, nothing stored | none |
| `/api/diag/export` | the Diagnose-Datei: the last 50 sanitised crashes, to attach to a bug report | auth (never a link session) |
| `/api/hit`, `/api/admin/visits` | visit statistics, counting only with `VISIT_STATS=true` (the public demo): `POST /api/hit` is the beacon – a kind and a key from a closed allow-list, always 204, the one route that answers allow-listed landing-page origins cross-origin, and not in `openapi.json`; `GET /api/admin/visits?days=` reads the daily aggregates ([`PRIVACY.md`](../PRIVACY.md#counting-visitors-without-recognising-them)) | none (`/hit`) · admin (read) |

The exact request/response shapes are in [`openapi.json`](openapi.json) / the live `/docs`.

For attendance changes, the poster can send an operation ID in `X-Capture-Op` on
`PUT /api/capture/incidents/{incident_id}/workspace`. A `GET` with the same header adds
`receipt` to the response. It is `current` if the change still stands, `superseded` if a later
save touched the same person or role, and `missing` if the server has no matching save.
The receipt reflects the returned workspace revision. The poster checks it before undoing
a change or retrying an attendance or role write after a lost reply. Without the header,
the response omits `receipt`. Only a workspace write produces a `workspace.save` event.
The event batch endpoint ignores that reserved type, as it does `weather.observe`.

**Three routes outside `/api/*`**, all unauthenticated because the caller has no session to
offer – a container runtime, a monitor, or the browser itself:

| Route | Purpose |
| --- | --- |
| `GET /health` | liveness, static by design. Returns `status`, `service`, `version` **plus `commit` and `built_at`** – the build, not just the release, so a from-source `main` is distinguishable from a three-day-old published image (`Settings.build`) |
| `GET /ready` | readiness: probes the database *and* the storage volume. Point container and platform healthchecks here – `/health` reports ok with an unreachable database. `vehicles_with_tracker` is the number of station vehicles that find their GPS tracker (null: not known); it never changes the status, a monitor compares it with the number it expects |
| `GET /manifest.webmanifest` | the PWA manifest, **generated per deployment** rather than served from `dist/`: the build-time file is the base and the station's `identity.appName`, `locale`, `accentColor` and app icons are overlaid on it. Never 500s (any garbage degrades to the built manifest), never cached, never authenticated |

## Offline original

After [the operator confirms a match](sync-and-offline.md#the-model), send one multipart request.
The `payload` field holds up to 16 MiB of JSON.
Include `source` with its original `id`, `owner`, `started_at`, `journal`, `media` and `lines`.
The server also accepts `workspace`, `audit` and `kroki`.
Send one `files` part per `media` entry, in order, with its actual content type.
The files together and the finished ZIP must each fit within 100 MiB.

| Response | Meaning |
| --- | --- |
| 201 | The server returns `source_id` and `incident_id`. An exact retry returns the same pair even after closure. |
| 409 `stale_match` | The target disappeared or no longer matches. Review the current `matches`, which can be empty. |
| 409 `offline_attached` or `offline_published` | The source id already belongs to a different submission. `incident_id` identifies the Einsatz. |
| 413, 415 or 422 | Check the size, file types and completeness of the original. |

After a lost reply, keep the destination until the server confirms the original or returns a definitive refusal.
Only `stale_match` or `offline_not_filed` with the same `source_id` and `incident_id` restores editing.
The server checks for a concurrent receipt before it returns either refusal, including after a PDF failure.

The ZIP holds `original.json`, numbered files under `dateien/` and `manifest.json`.
The manifest pairs each file with its metadata, byte count and SHA-256 digest.
The PDF uses `lines` and `kroki` for display. These two fields do not affect the receipt.

## Integration credentials – `/api/integrations/*`

The integration settings a station may set from `/admin` → Verbindungen instead of `.env` –
exactly the fields in `FIELDS` in [`backend/app/credentials.py`](../backend/app/credentials.py):
the Divera keys, Traccar, VAPID, STT, CARTO, the alarm webhook secret, the print agent secret, the monitor
ping URL, the
three Azure app registrations (SharePoint pull, SharePoint export, Microsoft sign-in), the
Objektbesuche organizer key, the station index and the roster snapshot. Stored encrypted
(AES-256-GCM, key derived from `SECRET_KEY` via HKDF) and live without a restart. Contract and
reasoning: [`CONFIGURATION.md` §6](CONFIGURATION.md#6-environment-variables-secrets--infra--operator-not-admin).

| Route | Purpose |
| --- | --- |
| `GET /api/integrations/credentials` | every settable credential and where it comes from – `CredentialState[]` |
| `PUT /api/integrations/credentials/{name}` | set or replace one – body `{ "value": "…" }` (1–2048 chars) |
| `DELETE /api/integrations/credentials/{name}` | clear the stored value; the integration falls back to off |
| `GET /api/integrations/credentials-audit` | `?limit=` (default 30, capped at 200) – `CredentialAuditEntry[]`: `name`, `label`, `action`, `source`, `at`, `by` (null = nobody was signed in behind it), newest first. **The record, never the values.** |

All four require an **admin session** – the same `ADMIN_SECRET` gate as the rest of `/admin`,
not the editor PIN. `{name}` is the lowercase field name (`divera_access_key`,
`vapid_private_key`, `alarm_webhook_secret`, …); an unknown one is `404`.

Three rules the shapes encode:

- **Secrets are write-only.** `CredentialState` carries `configured` and `source`
  (`env` | `stored` | `unset` | `unreadable`), and `value` **only** for a field flagged
  non-secret (`secret: false` – URLs and sources, public keys, Azure tenant/client ids, the STT
  model and language, the CARTO browser key, the Microsoft-login allow-list; the list is
  `FIELDS`). There is no admin level at which a Divera key becomes readable – setting and
  rotating from a phone at 3am beats SSH, exfiltrating from one does not.
- **`.env` wins.** A field the environment supplies reports `source: "env"` and refuses both
  `PUT` and `DELETE` with **409**, naming the env var in `CredentialState.env` so the page can
  say where the value comes from. "Supplied" means *differs from the declared default* – a
  compose passthrough that materialises the app's own default (`STT_MODEL`, `STT_LANGUAGE`) is
  not a deployer decision. Which variables `docker-compose.yml` passes:
  [`CONFIGURATION.md` §6](CONFIGURATION.md#6-environment-variables-secrets--infra--operator-not-admin).
- **`unreadable` is not `unset`.** A row that will not decrypt (i.e. `SECRET_KEY` was rotated)
  reports `source: "unreadable"` and `configured: false`, so the operator is told to set it
  again rather than sent looking for a setting they already made.

## Station workbook – `/api/station-workbook/*`

One `.xlsx` a station downloads, edits and uploads back; sheets `Personal`, `Dienstgrade`,
`Fahrzeuge`, `Mittel`, `Mittel-Bestände`, `Quellen`, `Partnerorganisationen`, `Symbolfelder`.
**Admin session on all three routes**, and **upsert only** – there is no replace mode and no
mode parameter to add one to. What it does and does not cover:
[`CONFIGURATION.md` §9h](CONFIGURATION.md#9h-the-station-workbook--one-xlsx-for-the-list-shaped-data).

| Route | Request | Response |
| --- | --- | --- |
| `GET /api/station-workbook/export` | – | the `.xlsx` bytes (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`), `Content-Disposition: attachment; filename="stationsdaten-<YYYY-MM-DD>.xlsx"`. ⚠️ `openapi.json` types this `200` as JSON with an empty schema – that is FastAPI's default for a bare `Response`, not the contract |
| `POST /api/station-workbook/preview` | `multipart/form-data`, `file` | `WorkbookPreview` – **writes nothing** |
| `POST /api/station-workbook/import` | `multipart/form-data`, `file` + optional `digest` | `WorkbookImportResult` |
| `POST /api/station-workbook/inventory` | `multipart/form-data`, `file` – the station's own inventory Excel, one sheet per vehicle | the lists as read, per vehicle and compartment – **writes nothing** ([`CONFIGURATION.md` §9i](CONFIGURATION.md#9i-geräte--the-inventory-excel-and-the-vehicle-photos)) |

`WorkbookPreview` is the confirmation screen's whole payload: `sheets[]`, `errors[]`,
`warnings[]`, `emptied[]`, `digest`, `ok`. One `SheetImpact` per sheet carries `sheet`,
`present`, `rows`, `created`, `updated`, `unchanged`, `removed[]` (named, capped at 8),
`removed_total` and `removal_kind` – `"removed"` | `"deactivated"` | `"none"`. Those last two
words are the contract, not phrasing: a person missing from `Personal` is **deactivated**
(closed incidents resolve names through the row), an id missing from an id-keyed sheet is
**removed**. A sheet that is not in the file at all comes back `present: false` and changes
nothing.

`digest` is the SHA-256 the preview reported for the bytes it read. Sent back to `import` it is
verified against the uploaded file and a mismatch is **409** – the file was edited between
preview and confirm. It is deliberately **optional**, so a script may import without previewing;
the confirm handshake is an operator guarantee, not an enforced protocol. `import` is
all-or-nothing (`ok: false` → **400**, nothing written), and every write that changes the
**config** keeps the document it replaced under source `workbook`, so «Letzte Änderungen» can undo
that half.

⚠️ **The Personal half is not covered by config history.** Personnel live in their own table;
`keep_previous` runs only when a config section actually changed, so a Personal-only import
writes no history row at all. What limits the damage instead: a person missing from the sheet is
**deactivated, never deleted** (past incidents still reference them), so the reverse is a
re-activation rather than a recovery. The undo for the roster is the export taken **before** the
import.

Refusals: a filename not ending `.xlsx` → **400**, an empty file → **400**, over
`MAX_UPLOAD_MB` → **413**. Refused rows come back in `errors[]` as
`«<Blatt> Zeile <N> – <reason>»`, or `«Blatt <Blatt> – <reason>»` where the fault is the sheet
rather than one row (header mismatch, dropping a `Quelle` stock still points at, dropping a
`Dienstgrad` somebody still carries).

## Configuration & data CLI

Per-station config and reference data can be **config-as-code**, applied with six sibling CLIs
(run from `backend/`, or prefixed with `docker compose exec app` on a Docker-only host; `just
config-*` / `geodata-load` / `objects-load` wrap the common ones). Each of the six now also has a
browser equivalent for one item at a time – see
[`CONFIGURATION.md` §9](CONFIGURATION.md#9-loading-station-data-with-the-admin-clis) for which
door to use when:

| CLI | Manages | Example |
| --- | --- | --- |
| `python -m app.admin_config` | the `deployment_config` document (identity, map, fleet, doctrine, roster, …) | `just config-example`, `just config-load <file>` |
| `python -m app.admin_branding` | branding assets – the five slots `logo`, `reportLogo`, `favicon`, `iconPng192`, `iconPng512` | `push reportLogo <file>`, `show` |
| `python -m app.admin_geodata` | reference geodata layers (hydrants, WMS) | `just geodata-load <manifest>` |
| `python -m app.admin_objects` | object library + Modul-PDF plans | `just objects-load <manifest>` |
| `python -m app.admin_checklists` | checklist templates + playbook diagram assets | `validate <manifest>`, `push <manifest>` |
| `python -m app.admin_board_templates` | the Tafel's board templates (`board-template/1`, [`board-templates.md`](board-templates.md)) | `just board-templates-load <manifest>`, `just board-templates-push <manifest>` |

**Which verbs each one has:**

| | `schema` | `example` | `validate` | `diff` | `load` | `push` | `show` |
| --- | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| `admin_config` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `admin_branding` | – | – | – | – | ✅ | ✅ | ✅ |
| `admin_geodata` | ✅ | ✅ | ✅ | – | ✅ | ✅ | ✅ |
| `admin_objects` | ✅ | ✅ | ✅ | – | ✅ | ✅ | ✅ |
| `admin_checklists` | ✅ | ✅ | ✅ | – | ✅ | ✅ | ✅ |
| `admin_board_templates` | ✅ | ✅ | ✅ | – | ✅ | ✅ | ✅ |

`admin_config` also has `history` / `restore`. **All six support `push`** – `admin_config push`
landed in `55c4a94`, so nothing needs a database connection any more. Which verb to use where is
[`CONFIGURATION.md` §9a](CONFIGURATION.md#9a-what-all-of-them-share); the short version is `push`
for a running deployment, `load` only where the database and the storage directory are both the
deployment's own.

### Starting templates

Four manifest/config templates are committed in `backend/`. **Only one of them validates as
committed** – the other three deliberately reference files that are not in this repository,
because the PDFs, GeoJSON and checklist JSON they point at are station data:

| Template | `validate` out of the box | What it still needs |
| --- | --- | --- |
| `config.example.json` | ✅ passes | nothing – but don't edit it in place: it is generated from the built-in template (`admin_config example`) and CI fails on drift. Copy it out of the checkout and edit the copy |
| `geodata.manifest.example.json` | ❌ `layer 'lk-hydrant' file not found: hydrant.geojson` | a WGS84 GeoJSON next to the manifest, or drop the `geojson` entry and keep the WMS one |
| `objects.manifest.example.json` | ❌ `plan 'modul1' file not found: plans/dorfmatt/modul1.pdf` | a `plans/dorfmatt/` folder with the four Modul-PDFs it names |
| `checklists.manifest.example.json` | ❌ `entry 'fu-aktion' template file not found` | three template JSONs under `checklists/` plus the two diagram images |

They are shape references, not runnable starting points. **For something that actually runs,
copy [`examples/demo-data/`](../examples/demo-data/)** – manifests *and* the files they point at,
loaded in the right order by [`load.sh`](../examples/demo-data/load.sh).

Full data contract in [CONFIGURATION.md](CONFIGURATION.md); the station-data workflow is
[STATION-DATA.md](STATION-DATA.md).

### One CLI that is not config-as-code: `admin_visits`

`python -m app.admin_visits` prints the visit counters (`--days N`, `--totals`, `--prune`) —
the terminal half of `GET /api/admin/visits`. It reads only; there is nothing to load or push.

It exists for the **public demo**, which is the one deployment that sets `VISIT_STATS=true`.
Everywhere else the counters are never written, so this prints an empty table for ever. What
is counted, and what deliberately is not, is [`backend/app/visits.py`](../backend/app/visits.py);
the promise made to visitors is [PRIVACY.md](../PRIVACY.md) § «Counting visitors without
recognising them».

### After every Einsatz: `admin_postcheck`

`python -m app.admin_postcheck <incident-id|latest> [--logs app.jsonl] [--http http.jsonl]`
(`just postcheck …`) is the read-only morning-after check. It lists the devices seen, their
crashes and render storms, HTTP errors and 409 bursts, clock jumps, duplicate events, PIN prompts
and the vehicle «vor Ort / verlassen» rows against the GPS. It exits 1 when there are findings.
It never writes: the session is switched to read-only before the first query. `--dump <dir>`
reads a post-mortem's JSON dumps instead of a database. How to get the Railway logs, and what
counts as a finding: [`backend/README.md`](../backend/README.md#the-post-einsatz-check-admin_postcheck).
