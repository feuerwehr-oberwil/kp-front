# Roles and access

Who may write what: the incident roles, the separate deployment admin, and the incident links. The
allowlists live in `backend/app/auth/incident_link.py`. Moved here from AGENTS.md on 2026-10-08,
wording unchanged.

## Incident roles, the deployment admin and links

- **Role gating** – product model is three incident roles: `editor` (FU / can mutate incident
  state), `el` (Einsatzleiter function, 07.09.2026 – reads everything, writes ONLY the record
  domains: Anwesenheit/Zeitplan, Material, Checklisten, Rapport + Beilagen, via the
  server-enforced `PUT …/workspace/record` slice (`RECORD_WORKSPACE_KEYS`, plus the crew
  filing's markers, unioned onto the stored Trupps — `RECORD_CREW_FILED_KEY`, 22.10.2026), audit-event
  appends limited to the record vocabulary (`EL_EVENT_PREFIXES`), Verlauf rows of any kind like an
  editor's (the el writes Lagemeldungen through the composer; a row is append-only and
  attributable, so a wider vocabulary costs the record nothing – lead's call, 22.10.2026), media
  uploads, and — since
  10.09.2026 — the EINSATZDATEN at the head of that record: `PATCH /incidents/{id}` limited to
  the fields «Einsatzdaten bearbeiten» sends (`EL_META_FIELDS`); and – since 10.11.2026 –
  the close and the reopen (`EL_LIFECYCLE_FIELDS`: `is_archived`, `report_done_at`); the full
  workspace PUT, the trupps slice, `status`, creating and deleting an Einsatz and everything
  tactical stay 403 for it), and `viewer`
  (read-only). The Führungsansicht is the LOGIN's (`el_view_default`, the admin's Benutzer · «Führungsansicht»);
  the per-device toggle in the Einstellungen is gone (05.10.2026, owner: «drop Führungsansicht in settings. We
  can use users») and a stored `prefs.elView` is ignored. Frontend: `isEl` behaves like an editor's Führungsansicht (`tacticalLocked`
  on, `readOnly` off) with `canEditRecord` unlocking the four surfaces, `canEditMeta` the
  Einsatzdaten panel, and the sync pushing `slice: 'record'`. ⚠️ **A door the role cannot go
  through is not drawn** — hidden, never disabled-without-a-reason (3am test, 25.09.2026). A
  READ-OUT is not a door: it stays, disabled in the `.wb-object:disabled` recipe (full opacity,
  its own words and tone, no tap). So a locked session (el, Führungsansicht, viewer, replay) keeps
  the building's name and the Plan sheet behind the Objekt chip (Massstab and a linked Karte,
  their words and lamps) as read-outs — an unchecked automatic fit must never look like a
  checked one, whoever is looking — but gets no «Anderes Gebäude wählen» (the locked picker has
  no «Übernehmen»), none of the Passung's actions, no calibration, no «Gebäude drehen». On
  the Lage and the Plan alike a locked session SELECTS every object (a Linie, Fläche or
  Absperrkreis on the Plan too – never dragged) and reads its panel: a Form its figures, a
  Leitung its Inhalt, Stockwerk, Leitung-Nr. and Trupp, a live vehicle its Fahrer, a
  Gefahrentafel its Schutzabstand, a symbol its Beschriftung, Geschoss von/bis, Anzahl, Drehung
  (the shared `Stepper`'s `readOnly` draws the value alone) and its Ausbreitung (the lit arrows as
  glyphs, duck sweep FEEDBACK.5) – read-outs, not faded controls. It
  gets no rotate/resize handle, no ghost-trail «Spur löschen» (the label is a read-out), no vehicle
  «GPS» / «Hier festhalten» / Fahrer edit (the Führungsansicht included); a Trupp marker keeps
  «Im Atemschutz zeigen» and «Spur ein/aus», which change nothing shared. A Tafel page's Tendenz
  and «erledigt» are read-outs; the empty-sheet hint and the views menu's «Eine Ansicht speichert
  …» teach writers only (RBAC audit 22.10.2026). Every
  session that cannot share links (`canShareLink` false: el, Führungsansicht, viewer, link) gets
  no «Weitergeben» section, and so sends no GET for a link it may not read. The `el` also gets no
  saved-view writes, no vehicle override, no transcription
  and no checklist «Zeichnen» link. No locked session (`tacticalLocked`: el, Führungsansicht,
  viewer, link, replay) gets the Plan's «Anderes Objekt wählen»; its object chip stays a read-out
  (RBAC audit 22.10.2026). A session that may write nothing (`roleReadOnly`: viewer, view and
  alarm links, a refused Atemschutz-Link) writes no Verlauf row at all – `pushEvent` refuses it,
  the composer does not mount (a checklist's «Verlauf» link opens the Verlauf instead), a due
  Wiedervorlage has no «Erledigt» / «+10 min», and a Trupp card's «+ Auftrag» is a read-out –
  because whatever it took would stay on that device and raise «Speicher voll». The Atemschutz
  alarm rings on every device, but only a session that writes the Trupps (`canEditTrupps`: FU,
  Atemschutz-Link) records the crossing. Machine seeds of keys outside the record slice (plan
  bindings, the floor-pack Gebäude) run only where the push carries the whole blob
  (`canWriteBlob`: an editor's session). The legacy `commander` value has been migrated away: the stored role,
  the `Literal`/type unions, the `CurrentEditor` dependency, and `user?.role === 'editor'` checks
  all use `editor` now. Do not reintroduce `commander`, and do not add deployment-admin power to the
  incident role model. Deployment administration is **separated** behind the `ADMIN_SECRET` env var:
  the `/admin` UI and admin-write API (config, branding, system, user CRUD, geodata/objects) gate on
  `get_current_admin` / `CurrentAdmin` (a secret-backed admin-session cookie via `/api/admin/login`),
  not the editor role; the `admin_geodata`/`admin_objects` `push` CLI uses `KP_ADMIN_SECRET`. It's
  **fail-closed** – unset `ADMIN_SECRET` → admin endpoints 403, never the editor PIN. Incident
  endpoints stay on `CurrentEditor`, with ONE exception: the Atemschutz-Link (a QR minted from a
  running Einsatz that lets a non-FU operate only the Atemschutzüberwachung) writes through
  `CurrentAtemschutzWriter` on three board routes – `PUT …/workspace/trupps`, `POST …/journal`
  (`kind: 'team'` rows only, a `patchOf` only onto its own rows) and `POST …/events`
  (`atemschutz.*` only). Only the per-incident QR can read or confirm its handover at
  `GET` or `POST …/atemschutz-link/confirmation`. The server records one `link.handover` audit event
  without a name or token. The editor sees its time through `GET …/atemschutz-link`.
  See `backend/app/auth/incident_link.py` for the allowlist and liveness checks. ⚠️ Every link kind may also
  `POST /api/diag/client-error` (24.09.2026), even with a dead session (liveness-exempt). The
  route needs no session and is throttled per source in its own handler. Without it, a crash on
  a responder's phone got a 403 and never reached the log. Its read half, `GET /api/diag/export`,
  stays off every list. ⚠️ The view link – and with it every other link kind, the alarm, terminal and
  Atemschutz links (the view list must stay a narrowing of the alarm list, which the Atemschutz
  list widens; lead's call 05.11.2026: they see the Einsatz already, and pointing is ephemeral) –
  may also reach the Präsentationsmodus' `GET …/presentation` and `POST …/presentation/signal`
  (owner pick: a view-link holder follows and points). A link session may poll and point, NEVER
  present. Neither
  touches a row: a signal joins or leaves the in-memory room or leaves a pointer or a line that fades in
  seconds. The handler refuses a link session's `view` (only an editor's start makes a presenter),
  a link holder's self-chosen name is bounded and shown with «· Link», and starting/ending
  (`POST`/`DELETE …/presentation`, `CurrentEditor`) is on no list ([`presentation.md`](presentation.md);
  `backend/tests/test_presentation.py` proves the link still writes nothing else). A refusal logs its reason server-side (`kpfront.linkscope`) and never
  sends it to the holder. Never widen the full workspace PUT
  to a link session. **A link is the literal page and touches nothing on the device** (02.09.):
  its cookie has to be site-wide (an `<img>` carries no header), so the PAGE says which session
  it is asking with — `X-Incident-Link: off` from the app and `/admin`, `use` from the
  handed-over Atemschutz board, nothing from a subresource or an alarm/view link page
  (`src/lib/linkMode.ts` ↔ `LINK_MODE_HEADER`). Consequences to keep true: the bare site after a
  link visit is whoever it was before, an Atemschutz link no longer signs the phone out to win
  precedence, `logout` is off the allowlist, and **no link surface offers «Abmelden»** — leaving
  a link is closing the page, and coming back is the link URL. What a view or alarm link page
  DOES offer, when the browser holds no login (a link-scoped session there means none – those
  links never outrank one), is «Anmelden» in the identity row: it opens the bare site, whose
  sign-in it is (C8, 17.11.2026). Two rules that fall out of the
  same model and are easy to break: a page sending `use` with no live link session is **401, never
  the device's login** (falling through would turn a lapsed board into the phone owner's account),
  and the device's own «Abmelden» **does** clear the link cookie — headerless requests (typed
  address, `<img>`, service worker) answer as the link guest otherwise. That «Abmelden» **always
  confirms** (23.09.2026, `lib/logoutConfirm`), in one card that adds the offline and the
  unsent-entries cost when there is one. It ends an open Verwaltung (`admin_session`) too, or the
  next person on a shared tablet would use it without the secret. It also drops this browser's push registration
  (`lib/push` · `forgetPushRegistration`, beside the logout POST) without an opt-out, so the next
  sign-in registers again; a first registration still running at the sign-out can survive it.
- **Alerts and requests per session** (RBAC audit, 22.10.2026). A due Wiedervorlage rings – tone
  and OS notification – only for the sessions that can tick it off, `editor` and `el`
  (`RemindersHost · alert`); a viewer or a link shows the due row silently and its Pendenzen ring
  and text as read-outs. The Atemschutz alarm is unchanged and rings everywhere. A lost tab lock
  says so (banner + the «Eintrag» toast) to every session that writes the Verlauf, the `el`
  included. A link page never asks for what its allowlist refuses: no Traccar, weather or radar
  poll and no Gebäude card on a view link (`liveFeeds`), none of those on the Atemschutz-Link's
  Tafel either (it shows none), no Overpass warm-up and no audio waveform (`…/peaks`) on any
  link, and no push subscription from a page whose own link session answers
  (`linkPageOwnsSession`). An `el`'s Rapport one-shots (Beilagen) audit their ↶/↷ as
  `report.undo`/`report.redo`, which its event scope keeps.

## The viewer's window (since 2026-10-21)

A `viewer` account (the «Fahrer» tile: one PIN for every driver, left signed in on vehicle
tablets) reads the **running** Einsätze and those **last closed within
`access.viewerHistoryDays`** (default 7; `0` = running only; CONFIGURATION.md §1f) – not the
archive. Outside that window an Einsatz does not exist for it: `GET /incidents` leaves it out,
and every route naming its `incident_id` – or a `media_id` of it – answers 404, never 403, so
the tile cannot probe which Einsätze there were. One check for every route:
`get_current_user` → `auth/viewer_scope · enforce_viewer_window`; the list uses
`viewer_window_clause`, the same condition in SQL. A reopened Einsatz is running again and
readable. `editor`, `el`, the deployment admin and link sessions are untouched. «Karte &
Objekte» is station data, not an Einsatz, and stays fully readable. The Gebäude card's «Hier schon
im Einsatz» quotes ANOTHER Einsatz with its Kurzbericht, so `GET …/building` answers `earlier: null`
to a viewer and to every link session; only `editor` and `el` read it.

The service worker asks the server for every viewer incident attachment, including thumbnails.
A closure or a shorter history window takes effect on the next request. Opening these files as
a viewer requires connectivity. Editor and EL devices retain private offline copies of media;
station reference caches remain available offline for all three account roles.

## Station reference reads

«Karte & Objekte» (`/api/reference/objects`, `/api/reference/building`, since 2026-10-16) is for
ACCOUNT sessions – `editor`, `el`, `viewer` alike – and the deployment admin. Every incident link
and the Erfassungs-Poster's capture token get 403: a link is scoped to one Einsatz and must never
become a door onto the station's whole register (`api/station_reference · get_station_reader`,
and the link allowlist does not name these routes). What a role may do from there – start an
Objektbesuch – stays `objectVisits.captureRoles`.

The service worker enforces the same boundary (`public/sw-media-cache.js`): only known account
clients may use the station's reference caches. After an idle worker restart (which does not
fire `controllerchange`), an unknown client is asked to re-announce its current session. The
page replies with its latest context, including any denial; no old grant is persisted or
inferred from the cache owner. Workbox's asynchronous session hooks await that reply before
reading or storing reference data, preserving the existing cache strategies for account clients.
Link clients and clients that cannot affirm an account session fetch every
`/api/reference/*` resource from the server with `cache: 'no-store'`, including pinned plans,
tiles and checklist images; an explicit `X-Incident-Link: use` wins immediately. A cached
account response must never replace a link's 403. Account clients keep their offline reference
caches. The station catalogue and building-point reads are always `NetworkOnly` in Workbox;
their offline copy already lives in IndexedDB (`lib/api/stationReference`).

## Crew photos

One small picture per person, beside the name in the Anwesenheit. Only the deployment admin sets or
removes one (Verwaltung › Personal, after the person agreed): `PUT` and `DELETE
/api/personnel/{id}/photo`, for an active person only. It is deleted with the removal and with any
way of deactivating the person (`models · _leaver_keeps_no_photo`), and a reactivated person has none.

`GET /api/personnel/photos` answers an account session (`editor`, `el`, `viewer`) and the admin.
⚠️ Everything else is refused: every incident link, the Erfassungs-Poster, the wall monitor and the
agent keys, whose allowlists do not name the three routes. The app says that it is no link page
(`X-Incident-Link: off`), and without that the answer is 403: an alarm or Rapport link opened on a
signed-in phone runs as that phone's account. The pictures are in a table and an answer
of their own, never in `PersonnelOut` or `GET /api/capture/roster`: what links, the poster, the PDF,
the workbook and the statistics read carries none (`backend/tests/test_personnel_photos.py`). The
database backup does hold them, until the copies of that day expire.

The app never stores a photo on the device (`lib/crewPhotos`): it asks when the Anwesenheit opens, holds
the answer in memory and drops it with any sign-out, refused session or change of person, in every tab.
The answer is `no-store`, so neither the browser nor the service worker keeps one. After a start without
a network there are no photos. A removed one goes with the next answer: at most five minutes while the
Anwesenheit is open, else when it opens again.

## Hardening from the RBAC audit (22.10.2026)

- **Hard delete without the Verwaltung** needs an Übung **created as one and never marked real**
  (`incidents.exercise_since_creation`). «Übung» stays an Einsatzdaten field (editor and el), so
  a real Einsatz flipped to Übung is stats-excluded but takes the admin door (archived, admin
  session, WARNING log) like any real one. Rows from before the column count as created-Übung
  only if their hash chain holds no Übung toggle at all.
- **`via` is the server's stamp.** An Atemschutz link's rows get `atemschutz-link` /
  `atemschutz-fix`, the Erfassungs-Poster's `capture`, everyone else's none – a client-sent `via`
  is dropped. A link or the poster may `patchOf` (retract, reword) only a row of its own channel;
  the poster writes no `kind` at all.
- **`GET /api/config`**: a caller without a session gets a fixed allow-list – the branding, the
  demo switch and the Microsoft-login switch (`api/config · PUBLIC_PARTS`); a part added later is
  withheld until it is listed. The Erfassungs-Poster reads its own parts with its token
  (`GET /api/capture/config`). With a session: `alarms.webhooks` and `sharepoint.sources` reach
  an admin session only; `objectVisits.destinations` every PIN session, no link
  (CONFIGURATION.md §1a).
- **A role change ends the account's sessions** (`revoke_sessions`, like a PIN reset): a device
  learns its role at sign-in. The last active editor cannot be demoted to `el` or `viewer`.
- **A route without an auth dependency is on a list.** `backend/tests/test_route_auth.py` walks
  every mounted route and fails when one has none of the auth dependencies and is not on its
  `PUBLIC` list, where each open route stands with its reason (the login door, the probes, the
  machines that check their own secret in the handler). Opening a route is an edit there.
- **A viewer's Rapport-PDF embeds its own Einsatz's media only** – the window applies to what
  the composer opens, not just to `GET /api/media`.
- **The el reads «Anrückend»** (`GET /divera/responses`, `CurrentRecordWriter`): it marks
  attendance like an editor. The rest of `/api/divera` stays editor-only, with two exceptions:
  `POST /divera/pool/refresh` also takes the deployment admin (`EditorOrAdmin` – the
  «Aktualisieren» in /admin → Alarmierung), and `POST /divera/webhook` takes no session at all
  but its own webhook secret.
- **Who a push wakes** (owner's pick): the Atemschutz alarms go to every subscribed browser;
  «Neuer Einsatz» only to `editor` accounts, «Erinnerung fällig» to `editor` and `el`
  (`push.py · role_recipients`, read when the push leaves). A viewer tablet, and a kiosk
  subscription without an account, hear only the Atemschutz alarms. Links never subscribe.
- **«Standort teilen» posts under one name per device, held until let go.** No account or link
  is tied to a roster person, so the name is the device's pick; a name another device holds is
  409 however quiet that device has gone, until it stops, an editor removes the dot, the Einsatz
  closes or the TTL sweep drops it. Posting under a new name drops the device's old dot
  (`api/person_positions.py`). Viewer and link sessions share like anyone else.
- **A link reads no station keys**: no account UUIDs (`created_by` on the Einsatz, `user_id` on
  its events) and no Divera ids on the roster (`is_link_session`). The Traccar host and the
  upstream error text reach the deployment admin only; `/traccar/trails?minutes=` stops at 240.
- **A Rapport view link reads only the people with a record at the Einsatz** (`app/link_people`):
  Anwesenheit, Trupps, Rapport roles, a signature. Somebody who was only planned in the Zeitplan is
  not named: the shift stays, and the app shows it as «Nur geplant». The roster, the workspace and the
  roster inside a signature are cut the same way; the alarm, terminal and Trupps links keep the
  active roster. The configured Kommandant's name is left out too. The signatures still show as valid ([`rapport.md`](rapport.md)).
- **A Rapport view link ends after 90 days** (`auth/incident_link · VIEW_LINK_TTL`), counted from
  the tap that made it, or for a link older than this rule from the update that brought it. A page
  that is still open ends with it. Whoever holds the old address reads that the link ended and that the Feuerwehr can give a new one; a revoked or mistyped address
  reads «ungültig», and neither says anything about the Einsatz.
- **The Erfassungs-Poster shows an Einsatz without a finished Rapport for 14 days** from its start
  (`alarms.captureOpenDays`), one with a finished Rapport for 12 hours (`captureWindowHours`);
  both are defaults that a station can change. A phone with an entry that did not arrive in time shows that entry, so somebody can add it at the
  KP tablet.
- **A secret is compared as bytes** (`secret_token · secret_matches`): a non-ASCII token is the
  uniform 401, never a 500. The Microsoft login matches the Entra object id only
  ([`microsoft-login.md`](microsoft-login.md)).
- **Every link kind is narrowed like the view link**: `/api/objects/{id}` and Objektpläne only
  for the objects this Einsatz surfaced, other reference datasets only as furniture (geodata,
  symbols, Checklisten, Tafel templates – not the vehicles' tool lists and photos), no `/api/objects` register list, no inactive personnel.

- **The time of the next Rapport** (24.12.2026) is the one Tafel value a link session draws: the
  Tafel pages stay undrawn for it, but the head and the Einsatz card read the «Zeit» of the page
  «Rapport» from the workspace the link already loads (`lib/nextRapport`). No route and no
  allowlist entry was added. The two Trupps links have no head and show none; a closed Einsatz
  shows none on any session.

## The record surfaces for a session that cannot write them (22.10.2026)

The door rule above, applied to the Rapport, Anwesenheit and lifecycle (RBAC audit, round 2):

- **Übergabe Einsatzort** (24.12.2026, [`rapport.md`](rapport.md)): the section follows the
  Rapport's rules – editor and `el` write its four fields; on a closed Einsatz they are read-outs.
  The receiver's signature is taken by the sessions that take the Rapport's (`canSignRapport`:
  editor / `el`, open or closed) and stored through the record slice (`handoverSignatures` is a
  `RECORD_WORKSPACE_KEYS` key, so an `el` session and a closed Einsatz take it). A viewer or a
  view link reads a signature that exists and sees no empty line. The sheet «Übergabeprotokoll»
  (`POST …/handover/pdf`) answers every signed-in session, as the Rapport-PDF does; an
  Einsatz-Link is refused – the route is not on its list (`auth/incident_link.py`,
  `tests/test_incident_link.py`).
- **Rapport** for a session that cannot edit it (`canEditRapport` false: viewer, view link, and
  every closed Einsatz since 12.11.2026 – its keeper only signs it, `canSignRapport`): every field
  is a read-out – the
  value, or «Nicht erfasst» – with no «Jetzt», «Entfällt», steppers, pickers or ✕. The
  Kontaktperson keeps its working `tel:`. No «n offen» chip, phone-tab dot or Rapport-tile count
  (the editor's to-do list), no «Formulare & Links», no Unterschriften card until a signature
  exists, no «Im Verlauf ergänzen» without `canWriteRecord`. «Nichts verwendet» (Mittel) is the
  el's answer as much as the editor's.
- **Anwesenheit**: the Zeitplan and Schichten tabs and their paper are gated on the shift data,
  not on the writers – a viewer reads and prints them. The person's sheet (Zeiten, Bemerkung)
  opens read-only. Writer hints (empty roster «Synchronisiere …», «Hier korrigieren …», the
  Trupp-lock title, the Zeitplan's gesture help) are not shown.
- A disabled tick (`TickRow`) is a read-out at full opacity.
- **«Nur ansehen» in the head pill** (owner pick M6 A, 13.11.2026): the doors are not drawn, so
  the session says once that it may not write – an eye + «Nur ansehen» in the pill's status slot
  where the ✓ «Gespeichert» stands (`IncidentSwitcher`; on a phone on the clock line, the title
  row keeps the Einsatz name). It is true PER SURFACE (`workspace/access · viewOnlyReason`): a
  viewer and an Einsatz-Link everywhere; the `el` and a Führungsansicht only where they keep
  nothing – the Karte, the Plan, the Trupps – never on the Rapport, Anwesenheit, Material,
  Checklisten or with the Verlauf open. The opened card names the reason («Nur ansehen ·
  Betrachter / Einsatzleitung / Einsatz-Link»). A sync warning outranks it in the slot, and a
  closed Einsatz shows only its lock (one mark at a time). A lost tab lock, a replay and an older
  build are not «Nur ansehen» sessions – each has its own row.
- **Closed Einsatz**: «… für alles andere wieder öffnen» only beside «Wieder öffnen»; a
  Führungsansicht hears «Der Rapport bleibt korrigierbar», a viewer «Nur ansehen». The `el`
  closes and reopens like an editor (owner, 10.11.2026: who writes the Rapport ends the Einsatz –
  `PATCH /incidents/{id}` · `EL_LIFECYCLE_FIELDS` = `is_archived`, `report_done_at`; `status`,
  creating and deleting stay the editor's; client `access · canCloseIncident`, App ·
  `canLifecycle`). The Führungsansicht reopens and closes nothing (no «Wieder öffnen» in the Einsatz card or in «Alle
  Einsätze»).
- **«Alle Einsätze»** tells a viewer its window in a foot line (read from
  `access.viewerHistoryDays` in `GET /api/config`); the Einsatz card says «Gespeichert» only to a
  session that saves.

## The wall monitor (`/monitor`)

A large screen in the Magazin shows the running alarm, or a clock, the Mitteilungen and the next Termine. It has no
login. Its credential is the device cookie of the Stations-Terminal, so one set-up serves both pages
and renewing the terminal key ends both.

The Stations-Terminal (`/terminal`) shows this same screen while no Einsatz is open, with its name and in
the device's own theme (`src/monitor/Wall.tsx`). When an Einsatz opens, the terminal opens the app and the
monitor shows the alarm. An alarm that waits to be opened stands on both.

- **It shows numbers, never a name.** `GET /api/monitor` sends how many people are coming and how many
  are not. No name and no personnel id leaves the server for this page
  (`backend/tests/test_monitor.py`).
- **It is not tied to a vendor.** The Einsätze come from any intake. Who is coming, waiting alarms, Termine
  and Mitteilungen come from the alerting system through one interface (`backend/app/wall.py`). Divera is
  the one that exists. A station without it sees the Einsätze, the map and the route.
- **The people categories** (in Divera the Qualifikationen) are counted on the server among those who are
  coming. One person counts in each of theirs. `monitor.categories` picks them and their order.
- **It can count who is ready** while no alarm runs: the total, and one bar for each alarm group in
  `monitor.groups` (`group` = its name in the alerting system, `label` and `color` = how the monitor shows it). A person
  counts in each of their groups. The numbers are the status people set for themselves, read every 5 minutes, and only
  when the list is not empty. In Divera this needs a key that may see people (`DIVERA_PERSONNEL_ACCESS_KEY`). Numbers
  older than 15 minutes are not shown.
- **The route starts at `monitor.station`** and comes from the OSRM server in `ROUTING_URL`. It ends on
  the street of the address. It knows no closed road and no fire engine, so the monitor names its
  source and shows no driving time.
- **It says where the vehicles are** (`backend/app/wall_fleet.py`). Until the first one has left, it shows the marching
  order alone. Then each of `fleet.vehicles` has a line with the latest of its times from the Einsatz. «Im Magazin»
  needs a tracker that reported from `monitor.station` within 75 minutes (one on a parked vehicle reports once an
  hour); without one the line says «keine Angabe».
- **The maps show each vehicle outside the Magazin where it is now**, with the colour of its last report (orange =
  has left, green = on scene). No track, and none while no alarm runs.
- **A close-up of the Einsatzort** shows the hydrants of the station's own layer. No hydrant is named as the nearest:
  distance alone does not say which one can be used.
- **It does not show the Lage.** What a crew draws in KP Front stays off the wall.
- **It writes nothing and opens no link session.**
- **An alarm that waits to be opened is on the wall too.** During an Einsatz a second alarm is not
  opened by itself.
- **Two alarms share the screen**, each with its map and its answers. An Übung does not take half of it
  from a real alarm.
- **From three open Einsätze on it is a list with a map**, the oldest first, with the same numbers on the map. A place
  shows the vehicles that were reported there last, before that the vehicles of its marching order that are not out
  elsewhere, else «offen». Two columns from the ninth on; above 16 the oldest stand on the map only. It knows the Einsätze of KP Front, not the ones typed into
  KP Rück.
- **It says when alarms may not get through.** `ALARM_STATUS_URL` names the station's own monitoring. A red
  bar shows an outage, an amber one a partial outage. A monitoring that does not answer for 5 minutes
  counts as unknown, not as fine. The bar stands on the waiting screen only.
- **It says when the answers are old.** When the alerting system stops answering during an alarm, a red bar says
  since when, and no number of people is shown.
- **One card while it waits, by rule** (`src/lib/monitor.ts` · `waitingCard`): gusts of 70 km/h or more in the next
  24 hours, else a Termin from 2 hours before to 15 minutes after its start, else a dark screen from 23:00 to 06:00.
  The storm card needs `monitor.weather`. A warning takes the place of all three. The terminal has no dark screen.
- **It can show the weather.** `monitor.weather` puts a strip below the waiting screen: now, the next hours and
  four days at `monitor.station`. Gusts of 40 km/h and more are amber. It is left out when the last answer is
  an hour old.
- **A station can add a page of its own.** `monitor.embed` names any https page, a weather forecast for
  example. It stands as a strip below the waiting screen and is loaded again every hour. It cannot open
  windows or leave its strip. It wins over the weather. An alarm or a warning takes its place.
- **A long Mitteilung is shown in full**, page by page, 20 seconds each.
- **An alarm holds the wall for 12 hours.** After that an Einsatz that nobody closed is only named on the
  waiting screen.
- **A Termin or a Mitteilung for a few people is left out**: a private one, and one for fewer than 8
  selected people
  (`backend/app/divera_wall.py`).
- **It says when it is not current.** Without an answer for 30 s a red bar shows since when. The last
  alarm stays up.

### Run it day and night

The page runs without anybody at it (`src/lib/unattended.ts`). It installs a new version only while no
alarm runs. It starts again after a crash. The device cookie is written again every week, so a screen
that keeps asking is never signed out. It ends when the terminal key or `SECRET_KEY` is renewed, or
after a year switched off.

On a Windows PC [`scripts/monitor-kiosk.ps1`](../scripts/monitor-kiosk.ps1) keeps the browser alive:

1. In «Links & Zugänge», copy the set-up link of the Stations-Terminal.
2. On the PC, sign in as the user the screen runs under. That user must be an administrator.
3. Run `powershell -ExecutionPolicy Bypass -File monitor-kiosk.ps1 -Install -Station https://<station>`
   as administrator. Paste the set-up link when the script asks for it.
   The script asks the station about the link first. If the station refuses it, the script asks again.
4. Restart the PC. The monitor must come up by itself. For that, Windows must sign in by itself.

## Signing in with Microsoft (optional)

Since 09.10.2026 a station can add «Mit Microsoft anmelden» beside the PIN tiles
([`microsoft-login.md`](microsoft-login.md)). It is a second door onto the SAME named accounts:
an Entra identity reaches only the account an admin listed it against (`ENTRA_LOGIN_ACCOUNTS`),
with that account's own role. It never creates an account, never grants deployment-admin power,
and never replaces the PIN. Off (no button, routes 404) unless all four credentials are set.
