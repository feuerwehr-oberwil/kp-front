# What lands in the Verlauf – and what doesn't

The **Verlauf** is the human-readable incident chronicle. It is *not* a log of every operator
action, and that is deliberate: a journal that records every nudge of a symbol is one in which
you can no longer find the Funkspruch.

This page pins down **which action lands where**, so nobody relies on something being in the
Verlauf that was never written there. As of 2026-09-10.

## There are two records, not one

| | Verlauf | Audit/replay stream |
|---|---|---|
| Written by | `log()` / `logPlan()` → `journal.append` | `emit(op, payload)` (`src/lib/useAuditEvents.ts` · `emit`) |
| Lands in | `POST /api/incidents/{id}/journal` | `POST /api/incidents/{id}/events` |
| Form | plain-text rows, append-only | machine-readable, **hash-chained** |
| Visible | in the Verlauf, on the printed Rapport | only in replay / review |

`backend/app/models.py` · `JournalEntry` says it itself: the audit stream is *"the hash-chained AUDIT
record of committed domain actions"*, the journal store *"the operational journal store"*.

**Important:** `emit()` creates **no** Verlauf row. Everything listed below as *audit only* is
legally on the record, but invisible to anyone reading the Verlauf.

On top of that there is a third, small source: the server writes lifecycle rows itself
(`backend/app/api/journal.py` · `append_system_row`) – incident closed, reopened,
Nachalarm, automatic archival (untouched, stale, and an Übung idle for `alarms.exerciseAutoCloseHours`:
«Automatisch abgeschlossen (Übung)») – and, since 05.11.2026, «Präsentation gestartet / beendet
(<Name>)» from the Präsentationsmodus (`backend/app/presentation.py`, derived `syspr…` ids). Those
two rows are ALL the Verlauf learns of a presentation: its pointers and views are never recorded
([`presentation.md`](presentation.md)).

An Einsatz opened by hand that goes to KP Rück writes «An KP Rück gesendet», «Neue Adresse an KP Rück
gesendet», or that it did not get there (`backend/app/kp_rueck_send.py`).

When an editor [confirms a duplicate](sync-and-offline.md#the-model), one system row links
to the tablet's original record. The PDF shows the Verlauf, Lagekarte and photos.
The ZIP preserves the original data and files. Individual entries stay in the Beilage.
The [attachment route](API.md#offline-original) uses `sysoffline` plus the source UUID in hex for the row id.
It records one `incident.attach` event in the audit stream. A retry adds neither a row nor an event.

## What the server observes (since 24.09.2026)

Observations of the outside world are written by the scheduler, never by a
device (`docs/ARCHITECTURE.md` · «The server observes»). Their rows carry derived ids, `t: ""`
(clients render the time from `at`) and German text, like the other server rows:

| Row | Id | `at` | When |
|---|---|---|---|
| «TLF vor Ort» | `vps-<n>-scene-gps-<device>` | the tracker's FIRST report inside 150 m (Traccar `deviceTime`) | the vehicle's first arrival only; later arrivals are trips, counted in `reportMeta.fahrzeuge[].gps.fahrten` and printed as «3 Fahrten», never rows. No row when the external geofence already wrote «TLF vor Ort 19:23 Uhr» for it (first writer wins) |
| «TLF hat den Einsatzort verlassen» | `vps-<n>-away-gps-<device>` | the tracker's FIRST report beyond 300 m | the LAST departure only: written once the vehicle stayed away 20 min, or when observation ends — so it appears late but stands where it happened. A tracker the config cannot name writes no row where the external geofence is writing (it may name it differently) |
| «Wind dreht: W → NO (286° → 66°) · Lüfter prüfen» | `wxd-<observed_at>` | the confirming reading | a turn ≥ 45° at ≥ 10 km/h, held over two readings on the same side, from one source + station; the devices show it once on the Meldeleiste for 30 min from the row's `writtenAt` (`WindShiftMeldung`, ✕ is remembered per device) |
| «Automatische Beobachtung beendet (24 h ohne Eintrag) …» | `obs-end-<last activity>` | 24 h after the last human write | once per quiet spell of an OPEN, observed Einsatz; observation resumes at the next human write |

Audit only (no row): `vehicle.presence` (every transition and the silent baseline, source
`gps`) and `weather.observe` (every reading, source `weather`, id `wx:<incident>:<observed_at>`
— the replay's wind badge). Rows written before the deploy by the devices (`vp-` rows stamped
when a device noticed, `weather.observe` per device) stay as they are; the server's own `vps-`
rows are written beside them, never swallowed by them. An older build's new ones are dropped at
the endpoints.

## Atemschutz: the full cycle is on the record

Every Trupp row names the Trupp as `Trupp N (Gruppenführer …)` since 12.09.
([`trupp-naming.md`](trupp-naming.md) §4): safety rows (angemeldet, Eintritt, Kontakt, Druck,
Rückzug, Austritt, Alarm) spell out the whole crew, « / » between the names, and so do the edit
rows («bearbeitet», since 25.09.2026); housekeeping rows (platziert, Leitung, entfernt,
wiederhergestellt, nicht mehr gesetzt) name the leader only. `truppLogName` in `src/lib/atemschutz.ts` is the one formatter. Rows written before
that date keep their `Trupp {Gruppenführer}` wording – the log is append-only.

A Trupp or loose «Trupp N» marker whose number a merge gave to another device's Trupp
(two devices minted it at once, [`trupp-naming.md`](trupp-naming.md) §7) writes ONE row,
«Trupp {name} heisst jetzt Trupp {no}» (`lib/truppNumbers` · `renumberRow`, copy
`atemschutz.logRenumbered`; a chip «{from} heisst jetzt {to}», `logRenumberedChip`), under the
derived id `trn-<id>-<from>-<to>`, so the devices that all noticed it – the resolving one and the
Atemschutz-Link included – leave one row between them.

A newly registered Trupp creates a Verlauf row – «Trupp {name} angemeldet»
(`truppActions/lifecycle.ts` · `logRegister`). Whoever thinks it's missing is usually just not looking
at the Verlauf while registering: Atemschutz is its own view.

**Closed since 2026-08-17** (this used to be listed here as a gap): removing (`logRemoved`,
«Trupp {name} entfernt») and restoring (`logRestored`) write their row. A colour change is a
clause of the edit row («Farbe geändert», `atemschutz.changeColor` in
`truppActions/lifecycle` · `truppEditChanges`); since 04.09.2026 the Trupp form no longer offers a
colour, so it only fires if a stored colour actually differs.
A deleted Trupp is only soft-removed anyway (`removedAt`) and keeps printing on the
Rapport as «Von Tafel entfernt».

Everything else on the Atemschutz board is in the Verlauf: placing, radio contact, pressure
report, status change, editing, returning, linking/unlinking a Leitung, alarm escalation.

⚠️ **The Sicherungstrupp going in says so** (2026-09-24): the first Eintritt of an
Atemschutz-Trupp on Auftrag «Sichern» writes «Trupp N (…): Sicherungstrupp eingesetzt»
(`logSafetyEntry`) instead of the plain «Eintritt» – whether it came from the phone slot's
«Einsetzen» or the card's «In den Einsatz». Derived from the Trupp, not from the button. The log row
underneath is an ordinary `entry`, and ↶ takes it back like any Eintritt. The Abschluss's
«#2 nicht eingesetzt – weiter» writes the existing «Trupp … nicht eingesetzt» row, one per
Trupp still angemeldet. «Bestimmen» at the Sicherungstrupp head on an existing Trupp is an
ordinary edit («Auftrag Sichern»). The Notfall banner's «Sicherungstrupp bestimmen» (2026-10-30)
can also name a crew that is inside: its own row «Trupp N (…): als Sicherungstrupp bestimmt –
Notfall Trupp M (…) – bisher Löschen» (`notfall.logSafetyDesignated`, `useTruppActions ·
designateSafety`), because that crew never writes a first Eintritt again; one ↶ step. A crew
that is out goes through its re-entry form on «Sichern» and writes the re-entry rows. A double contact answered «OK» (another device confirmed it < 60 s ago)
writes nothing at all.

⚠️ **The first Druck after the Eintritt is a Kontakt that says what it replaced** (2026-09-25):
within 3 min of the Eintritt, with no reading yet and an Eingangsdruck nobody set, a Druckmeldung
writes ONE row — «Trupp N (…): Kontakt – erste Druckmeldung 260 bar ersetzt den Eingangsdruck 300
bar» (`logFirstPressure`) — resets the contact clock and appends a `contact` log row beside the
corrected baseline. It used to be only an edit row («Eingangsdruck 300 → 260 bar») with no Kontakt.
A double tap on «Kontakt» writes one row, not two.

⚠️ **The crew reaches the Anwesenheit once, and the row names people** (2026-09-25, staging r2):
the Gäste a Trupp form files at its save are filed quietly and named in the crew's ONE «Unter AS:
…» row (never twice, never by id). A crew registered on the Atemschutz-Link writes no «erfasst»
row there (the link cannot write the Anwesenheit); an editor device that sees the Trupp files the
crew under derived ids and writes that one row under a derived row id (`atc-<truppId>-…`,
lib/crewFiling), so several devices write it once — and only once per (Trupp, person): the
Trupp's `crewFiled` marker keeps a deliberate deletion from the Anwesenheit deleted. «Nicht eingesetzt» closes a Trupp with an
`exit` log row that is LABELLED «Nicht eingesetzt» on the card and on the Rapport, never
«Austritt» (lib/atemschutz · isStandDownExit).

⚠️ **Two contact kinds have been kinds of their own since 2026-08-19**, no longer «Kontakt»: the
**exit** («Ausgerückt») and the **re-entry** after a Rückzug. The safety clock is untouched by
this – a re-entry resets it just like a contact does – but the printed Atemschutz journal now
reads as a chronology instead of breaking off mid-deployment.

⚠️ **The alarm is written once per cycle**, not per tick. An overdue contact clock used to write
the same row every few seconds; the next one is only due after a radio contact that has reset
the clock, or when ↶ takes back what ended the alarm (a second line, «läuft wieder»). Sound and system
notification deliberately do **not** hang off it.

## Deliberately silent

| Area | Why |
|---|---|
| Zeitplan / shifts | `src/lib/useShiftActions.ts` · `useShiftActions` (doc comment): *«attendance is a RECORD … a plan is not, and logging each nudge of a chip would bury the operational journal under bookkeeping»* |
| Checklists | only milestones create a row (`src/lib/useChecklistActions.ts` · `milestoneRow`): «☑ …» on a tick, and since 23.09.2026 the appended correction «Meilenstein zurückgenommen: …» (↶ glyph, Bereich «Checkliste») on an un-tick – by tap and by ↶ alike (`describeStep`), one row per step, ☑ again on a re-tick or ↷ |
| Problemerfassung (a `problems` checklist ↔ the Tafel, 05.11.2026) | a problem is ticked, given a Tendenz, written in a box or a row, or deleted by the bin – none of it writes a row: a problem tick is not a milestone (the doctrine above), a Tafel cell never wrote one (only a page added or removed does), and the problem stands on the Tafel and in the printed Rapport's Tafel pages anyway. Audit only: `checklist.tick` (`from: 'tafel'` for an un-tick by the bin), `checklist.trend`, `board.edit` with the cells. A ↶ / ↷ of such a step writes the usual «… rückgängig gemacht» |
| Editing drawings (color, style, geometry) | operator action, not an event – see the doctrine note below |

The doctrine lives in the AdFU workflow description: *«Der Verlauf ist keine automatische
Einsatzchronik … Der AdFU sollte nicht jede Bedienhandlung protokollieren.»*

## The Meldeleiste (23.08.) writes nothing of its own

The Meldeleiste – the single message strip under the top bar that replaced the nine banners –
is a **display, not a record**: that a message appeared or was swiped away is written nowhere.
What is *done* on it runs through the same handlers as everywhere else and therefore writes
the same rows:

- **«Erledigt»** on a due Wiedervorlage (follow-up reminder) appends the done row
  (`useReminders.ts` · `doneLog`), **«+10 min»** the postpone row – exactly the rows the
  check-off ring in the Verlauf writes. One obligation per row: since 23.08. **every** due
  Wiedervorlage has its own row on the strip («2 Erinnerungen fällig» named two and
  completed one).
  Since 23.09.2026 both doors are **confirm-with-undo** (`useReminders` · `completeReminder`):
  the toast «Pendenz erledigt: … · Rückgängig» (and ↶) appends **«Pendenz wieder offen: …»** /
  «Erinnerung wieder offen: …» (`reminder.op: 'reopened'`) beside the done row, which stays;
  ↷ appends a fresh done row. The toast drops its ↶ entry, so the act is never taken back twice.
- **«Nochmals erinnern in: 30 / 60 min»** on a done row appends a fresh Wiedervorlage («Erinnerung gesetzt
  für …», `useJournalWriters · reRaisePendenz`) that names the item it re-raises
  (`reminder.again`); while it is open the done row shows ✓ «↻ in 30 min gesetzt» instead of the
  chips (05.11.2026, a double tap raised two). Its toast «Erinnerung in 30 min gesetzt ·
  Rückgängig» appends **«Erinnerung zurückgenommen: …»** (`reminder.op: 'done'` with
  `withdrawn: true`, icon ↶) – append-only, the created row stays, and the withdrawn item leaves
  every reading: not open, not «Erledigt» on the Tafel or the paper, its source's chips are back
  (ENT.4, 17.11.2026).
- **The Einsatzende closes no Pendenz** (ENT.4, 17.11.2026, owner): an item still open when the
  Einsatz is closed stays «offen» in the Verlauf, on the Tafel (its tick works) and on the paper;
  only a timed Erinnerung due before the close never comes due – no banner, no tone after a
  Nachtrag reopen (`reminders · isDue` · closedAt).
- The **Atemschutz alarm row** reads the same fold that plays the sound and writes nothing
  new – the alarm's Verlauf row is created once per cycle as before (see above).
- **Swiping away (✕), take-over navigation, «Zum Trupp»** write nothing – view, not
  content. Taking over an alarm itself writes through its existing path.
- **«Alarm aktualisiert»** (15.11.2026, `backend/app/alarm_update.py`) is the one row whose ✕
  IS a record: the crew decides for the whole Einsatz whether a Divera follow-up enters it. Every
  row is the server's (`sys…` id, icon `bell`, «System» in the Rapport): the arrival («Alarm
  aktualisiert: Adresse A → B, Meldung ergänzt «…»»), and the decision – «Alarm-Aktualisierung
  übernommen: Meldung (Adresse bleibt)», «… übernommen: Adresse (über Einsatzdaten)» when the
  crew took everything through «Bearbeiten», «Alarm-Aktualisierung ausgeblendet», «Alarm-
  Aktualisierung wieder eingeblendet» («Zeigen» in the Einsatz menu, 17.11.2026), «Übernahme der
  Alarm-Aktualisierung rückgängig gemacht». The fields a take writes are a `meta.change` with
  source `alarm_update` – which is how a take is told apart from a hand edit (source
  `einsatzdaten`, which since this change also covers the Alarmmeldung `text`).
- **«Kartenpunkt aus dem Alarm gesetzt»** (`alarm_update.fill_position`): the server filled in a
  position that the alarm got late. Icon `pin`, same `meta.change` source; no decision, no row to hide.

## The Tafel's «Aufträge / Pendenzen» page (05.11.2026) writes Verlauf rows, never page values

The page is a view on the Pendenzen and Erinnerungen (`lib/pendenzenPage`,
[`board-templates.md`](board-templates.md#the-aufträge--pendenzen-page)), so each act on it is a
row here, on the Tafel's sheet (`surface: 'plan'`, `planId: 'tafel'`), with its audit event:

- a row typed on the page → **«Pendenz von der Tafel (Aufträge / Pendenzen): … · Wer: …»**, a
  `created` row with `origin: 'tafel'` (`reminder.create`). The Pendenzen block marks the item
  «von der Tafel».
- Was / Wer / Prio. changed → **«Auf der Tafel geändert (…): Wer: …»**, a `note` row carrying
  `edit` (+ `urgent`) (`reminder.note`). It is a correction, not a Meldung: the item's thread does
  not list it. ↶ appends the correction back.
- Erledigt ticked / un-ticked → **«Erledigt auf der Tafel: …» / «Auf der Tafel wieder offen: …»**,
  the same `done` / `reopened` rows (and confirm-with-undo) as the ring here.

## Drawings: creating, naming and deleting are on the record – arranging is not

The review of 21.08. noted that the word **«Fläche»** did not appear on this page. The finding
was a gap in the *docs*, not in the Verlauf – this is what the truth looks like
(`src/lib/useMapDrawing.ts`, copy keys in `src/config/copy/de/drawing.ts` · `log` – the copy
is split per surface into `src/config/copy/de/<surface>.ts` since 2026-10-09):

- **Creating writes:** ONE row shape for every drawn shape, «{name} gezeichnet» (`shapeDrawn`,
  since 31.08.), named by `lib/drawingEdit` · `drawingLogName` – «Fläche gezeichnet»,
  «Absperrkreis gezeichnet», a line preset's own name or «Linie gezeichnet». On the Plan the SAME
  name plus where (ENT.8, 17.11.2026 – a Verlauf filtered for «Rettungsachse» found only the Karte
  half): «Rettungsachse auf Plan gezeichnet», «Fläche auf Plan gezeichnet» (`whiteboard.drawnOnPlan`,
  named by `drawingEdit · annoLogName`, written by `usePlanDraft`; a Wand keeps `placeWand`), and a
  Form «Pfeil auf Plan platziert» (`shapeOnPlan`, the Karte's «Pfeil platziert», not «Symbol …») – **since 23.08. with
  annotation, point and floor**, so that the jump from the row selects the object instead of
  merely opening the building. Older rows stay without coordinates (append-only) and keep
  opening only the Plan, as before.
- **Naming writes one row** – «Fläche «Sammelplatz»» (`drawingLabelSet` /
  `drawingLabelCleared`), on leaving the field, not per keystroke: the name is the one edit
  that says what the shape *is*, and it used to reach the document silently.
- **Deleting writes** «Zeichnung entfernt» / «{n} Objekte entfernt».
- **Arranging does not write:** color, style, geometry, vertices are operator actions and
  land only in the audit stream (`draw.edit`) – that's the deliberate silence from the table
  above, and it applies to the Fläche just like to every other drawing.
- **A Leitung's Person writes, on the Karte and the Plan alike** (16.11.2026): «Linie: Person:
  Frei Nico» / «Leitung 2: Person auf Meier Anna geändert» / «… Person entfernt»
  (`lib/drawingEdit · personChange`). It is the one line edit a sheet journals – who stood on a
  hose without a Trupp is the record, not the arrangement. No Atemschutz row: nothing times it.
- **A Leitung's Schlauch writes, its Wassertransport does not** (04.11.2026): «Schlauch: 110 mm»
  / «Schlauch auf 2× 75 geändert» (`lib/drawingEdit`) – what was laid. The relay assumptions
  (`Drawing.relay`: Wasser, Start, a pump moved or set by hand) are planning, tweaked tap by
  tap; they are undoable prop edits in `draw.edit` and write no row – a pump dragged along the
  line on the map included (a pin). Its switch «Pumpen auf Karte» (`relay.showPumps`, 05.11.2026)
  does: it puts the calculated Motorspritzen on the Karte and the printed Kroki or takes them off
  («Leitung 1: Pumpen auf der Karte» / «… Pumpen von der Karte genommen», `lib/drawingEdit`), one
  undo step per flip. A pump WARNING writes too, as it appears («Leitung 1: Pumpe 1 erhält unter
  2 bar Eingangsdruck», `lib/drawingEdit · pumpWarningRows`, Manuel 09.11.2026): compared over the
  settled burst, so one that stands through later edits is not written again, and a Leitung
  adopted from Messen writes the ones it arrives with. The pumps themselves are derived (`lib/linePumps`), never entities, so they
  write nothing of their own. (It replaced «Pumpen als Symbole setzen», 04.–05.11.2026, whose
  «{n} Pumpen als Symbol gesetzt» rows and ordinary Motorspritzen stay in those Einsätze.)

**Two exceptions, and each is a row: a GPS-coupled Leitung loses a drive** (since 24.09.2026,
`src/lib/gpsReturn.ts`, `useMapDrawing · revertGpsFollow` / `releaseGpsOnSite`). A Leitung end
coupled to a vehicle's GPS that has *followed* the vehicle off site traced the drive into the
line. Taking that drive out again is not arranging – it changes the hose line the Rapport prints –
so both acts that do it write ONE row (icon `pen`), naming every line of the one vehicle the tap
acted on:

| Act | Row | ↶ |
|---|---|---|
| «Zurück auf Stand am Einsatzort» – the line exactly as it stood when following began, detached there | «{Leitungen}: zurück auf Stand am Einsatzort ({hh:mm}), von {Fahrzeug} gelöst» (`gpsReverted`; `gpsRevertedBare` without the vehicle when it is out of the feed) | one step, its bubble «{Leitungen} zurück auf Stand am Einsatzort rückgängig gemacht» |
| «Am Einsatzort lassen» / «Am Einsatzort lösen» that CUT a trace back to its on-site end | «{Leitungen}: am Einsatzort von {Fahrzeug} gelöst, Fahrt entfernt» (`gpsReleasedOnSite` / `…Bare`) | one step |

The audit stream gets `draw.edit` (the new coords) + `draw.detach`, so the replay folds the same
line. The acts around them stay silent, like every other attachment change: «Weiter folgen»,
«Folgen stoppen», «Hier lösen (Spur behalten)» (it keeps the drive: nothing leaves the record),
«Am Einsatzort lassen» on an end that never traced, a hand dragging the end off (audit
`draw.edit` / `draw.detach` only). The GPS Meldungen themselves («TLF fährt weg · 340 m vom
Einsatzort», «TLF wieder am Einsatzort») write nothing – they are the Meldeleiste, see above – and
answering the «back» offer with «Weiter folgen» or waving a «stopped» row away with ✕ is
remembered on the device only.

Why a real log can still show 0 «Fläche» hits: on the Lage people draw mostly with lines and
symbols – the row appears the moment somebody drags out a Fläche.

## One object, two surfaces: what a reference change writes (2026-09-10)

⚠️ **The transfer is gone, and so is the row it wrote.** «Hierher übertragen» existed because an
object lived on exactly one surface and had to be *moved* between them; it does not any more. An
object is ONE record whose position is knowable on both surfaces (`src/lib/tacticalObjects.ts`),
and dragging it from one to the other is an ordinary drag that flips its anchor. There is no
committed «transfer» to write down, and the two rows `twinTransferredToMap` /
`twinTransferredToPlan` are deleted. Rows already written stay: the journal is append-only.

**Dragging an object between the surfaces writes nothing of its own.** A drag on the Karte writes
«{name} verschoben» (`objectMoved`) exactly as it always did, wherever the object was standing
before; a drag on a sheet is a plan edit and stays as silent as every other one (see the doctrine
table above). What *is* on the record is the object's position, in both views – see the audit half
below.

**What a changed GEOREFERENCE writes – four rows, because they are four different acts**
(`src/IncidentWorkspace.tsx`, the `linkedPlans` effect; the wording lives in
`config/copy/*` · `log`, the decision in `src/lib/georefTwins.ts` · `fitChangeCause`):

| Row | When | ↶ |
|---|---|---|
| «Referenz angepasst – {n} Objekte neu verortet» (`referenceRebaked`) | a **hand** corrected the fit: moved a cross, transferred a Passung | yes – one step for all n |
| «Blattform gemessen – {n} Objekte neu verortet» (`referenceRemeasured`) | the **app** measured the sheet and re-solved the SAME pairs in a truer shape (`noteMeasuredAspect`) | yes |
| «Referenz entfernt» / «… – {n} Objekte behalten ihre letzte Position» (`referenceDropped` / `referenceDroppedKept`) | «Referenz zurücksetzen»: the fit is gone, and **nothing moves** – both bodies stand where they stood | no – nothing moved |
| «Referenz-Änderung verworfen – Speichern fehlgeschlagen» (`referenceRolledBack`) | the station document PUT was refused (409 or offline) and the optimistic write was rolled back | no – the correction above it never stuck |
| «Plan mit Karte verknüpft – {plan}» / «… – {n} Objekte verortet» (`referenceLinked` / `referenceLinkedPlaced`) | a **hand** linked a sheet that had NO fit (second pair placed, «Übernehmen», «Passung übertragen»). Written by the ACT (`georefMode · noteHandLink` → `georefTwins · handLinkRow`), not by this effect, which reads a first link as a seed like a plan finishing loading (24.09.2026) | no own step – the act's own ↶ (the binding's step, «Übernehmen»'s undo toast) |

⚠️ **The same visible effect is not the same act.** The first two both move every symbol on that
sheet and both are one journalled step, but «Referenz angepasst» over a measurement credits the
operator with a correction nobody made, and the ↶ then offers to take back an act that never
happened. The last two earn **no undo step at all**: nothing moved, so there is nothing to step
back to, and a stack entry for it would be a step the operator never took.

⚠️ **A deleted reference has to say so itself.** Nothing moves when a fit vanishes, so the re-bake
honestly reports 0 – and without its own row the Verlauf would say *nothing whatever* about an act
somebody performed on purpose, after which every symbol on that sheet stands on a ground position
nothing will correct again.

### The audit half: two views, and the events that keep them coherent

Replay reconstructs the three legacy views (`entities` / `drawings` / `board`) out of a snapshot
plus folded events (`src/lib/replay.ts`), and it stays view-based on purpose – an object would
have to be projected through a fit, and the only fit a replay has is *today's*.

- **An anchor flip emits a PAIR.** The surface a finger is on speaks its own document only, so a
  map drag of a sheet-anchored object emits `entity.move` **plus** the `board.delete` for the anno
  that left the sheet, and a plan drag of a projected one emits `board.add` **plus** the
  `entity.move` to the freshly baked ground point. The store is what reports the flip
  (`tacticalObjects · anchorChanges`), because neither surface can see it. Without the second half
  the scrub showed one object twice, or in neither place. Audit only – no Verlauf row.
- **`board.move` is folded** (since 2026-09-10). It is what the plan surface emits on every native
  release – Trupp chip, Absperrkreis, stroke body, SelectionBar group – and nothing folded it, so a
  symbol advanced on a Modul sheet stood still in the replay until the next snapshot. Audit only.
- **The georef re-bake emits nothing**, deliberately: n `entity.move` rows would put n placements
  into the record that nobody made. The **snapshot** carries it – the re-bake marks the workspace
  dirty and the save that follows is snapshotted server-side. Between the two, a scrub shows the
  pre-correction positions. That is the one place the fold's coverage stops.

## «Gelöscht / erledigt» and «Entfernen» (2026-09-24)

Übung 23.09.2026: the fire on the EG was out, so somebody **deleted** the Feuer symbol at 20:40 –
the Rapport's plan then showed no fire at all, and the plan wrote no row for the deletion (the
Karte does). Review item 21b split the two acts (`src/lib/objectDone.ts`):

| Act | Verlauf row | Audit | ↶ |
|---|---|---|---|
| «Gelöscht / erledigt» (the «Erledigt» toggle in the foot of a damage/hazard symbol's editor sheet – never offered for a Fahrzeug, a KP, a Hydrant) | «Feuer EG gelöscht» – a Feuer is «gelöscht», every other symbol «erledigt» (`objectDone.logDone`), with the storey it stands on | `entity.edit` **and** `board.edit` with `{ done: {at, by?} }` – both views, see below | yes – one prop-edit step; the ↶ writes its own «… rückgängig gemacht» |
| «Wieder aktiv» (the pressed «Erledigt» tapped again) | «Feuer EG wieder aktiv» (`objectDone.logReopened`) | the same op with `{ done: null }` – `null`, because JSON drops `undefined` and the replay would fold an empty patch and keep the symbol grey | yes |
| «Entfernen» (single object) on the **Plan** | «Feuer entfernt» – the Karte's own `log.objectDeleted`, named the way the Karte names it (`drawingEdit · annoLogName`), carried as `subjectId` | `board.delete` | yes, as before |

- **One act, one row.** Each row is written by the act's own handler (`IncidentWorkspace ·
  setEntityDone`, `Whiteboard · setAnnoDone` / `usePlanRemoval · logRemoved`) and nowhere else:
  the store fold writes none, the Karte's edit-settle window (`entityEditChanges`) does not read
  `done`, and a plan removal of a *projected* Karte object goes through the plan's handler only.
- **Replay stays coherent because the act emits BOTH views' op** – the pair, like an anchor flip.
  The surface a finger is on speaks its own document, and the replay folds views: a mark on a
  plan also emits `entity.edit` (the Karte's baked or own body; a symbol with no map body folds to
  nothing), and a mark on the Karte of a sheet-anchored symbol also emits `board.edit` for the
  sheet that owns it. With one op only, the other replayed view stayed red until the next
  snapshot. (Other symbol props do not do this yet; `done` does because the record's claim «the
  fire was out at 20:40» must hold in both views.)
- ⚠️ **Accepted limitation, same as every object prop:** objects merge WHOLE (`mergeById`,
  last-writer-wins per object), so device A's «Wieder aktiv» and device B's concurrent edit of the
  same symbol (say its Anzahl) can leave the picture with B's version – still grey – while the
  Verlauf holds A's «Feuer EG wieder aktiv». The row stays true as a record of the act; the
  picture follows the merge.
- **A group** of several removed on the Plan keeps «{n} Objekte vom Plan entfernt»; a «group» of
  one writes the single-object row. An empty Notiz writes nothing, as on the Karte.
- ⚠️ **The two acts never share a verb** (decided 2026-09-25). Every removal row – Karte and
  Plan, every object kind – says «entfernt», the word of its button «Entfernen»: `objectDeleted`
  «{name} entfernt», `drawingDeleted` «Zeichnung entfernt», `selectionDeleted` «{n} Objekte
  entfernt», `groupDeletedN` «{n} Objekte vom Plan entfernt» (one object on the Plan writes the
  Karte's `objectDeleted`). «gelöscht» is left to the extinguished Feuer. Rows written before keep «… gelöscht»
  – the journal is append-only, and the Rapport prints the row text as written.
- **Audited app-wide after the second staging walk-through (2026-09-25).** Every other template
  that takes something off the picture says «entfernt» too: `atemschutz.logRemoved` «Trupp {name}
  entfernt» (the Trupp leaves the board; the Rapport already said «Von Tafel entfernt»),
  `whiteboard.trailCleared` «{name}: Spur entfernt», the storey removal's own row
  `floorRemovedLog` / `floorRemovedLogMarks` (also its ↶ label); and the buttons and confirms before them («Spur entfernen», «Marker und
  Spur entfernen», «Geschoss entfernen», «… entfernt oder gekürzt»). Kept on «gelöscht»: records
  that are not on the picture – a Verlauf Eintrag, a Schicht, an Anwesenheits-Zeit, a Mittel
  line, a saved Ansicht, an Übung. `config/copy/removalWords.test.ts` pins the picture's set.

## Messungen – every reading of a Messpunkt (2026-11-10)

Sweep 09.11.2026 (FEAT.1): the values that justified «Gebäude freigegeben» lived in a map symbol.
On the Plan a reading wrote nothing; on the Karte only the settle row «Messpunkt: CO: 180», without
unit or stage. Owner pick 2A: **every reading is a row** (`src/lib/readingLog.ts · readingAct`).

| Act | Verlauf row | Audit | ↶ |
|---|---|---|---|
| A measured field committed with a changed value (Karte panel, Plan panel, Gebäude) | «Messung Keller Heizraum (UG): CO 180 ppm – A2 Hauptalarm erreicht» – the point (its «Raum», else the symbol's name), its Geschoss, the gases THIS commit changed with unit and stage | `entity.edit` / `board.edit` with `{ fields, readings }` | yes – one prop-edit step named by the row; the ↶ writes «… rückgängig gemacht» |
| «über Messbereich» ticked | «… CO >100 ppm – über Messbereich, A2 Hauptalarm erreicht» | the same | yes |
| «Gleich gemessen» | «Messung Wohnung (1. OG): CO 0 ppm · O₂ 20,9 Vol-% – gleich gemessen» – every gas as it stands | `{ readings }` | yes |

- **A crossing is worded as one**: «… erreicht» when the stage is new for that gas (against the
  reading before), «zurück auf A1 Voralarm» from A2, «wieder im Normalbereich» back to calm; a
  stage that merely holds is named plainly («– A2 Hauptalarm»), a calm value carries no stage.
  An unreadable older value reads «– unlesbar».
- **One row per commit, naming what that commit changed** – a radio report typed gas by gas is
  three short rows, never the same values three times. A gas emptied again reads «CO –».
- **One act, one row**: written by the commit's handler (`useMapActions · commitEntityFields`,
  `Whiteboard · commitAnnoFields`) and nowhere else. The Karte's settle row leaves measured
  fields to it (`entityEdit · entityEditChanges` skips a `readout` field); the room still logs
  there («Messpunkt: Raum auf Gang Nord geändert»).
- The row wears the Messgerät icon (`READING_ICON`) and jumps to the point (`entityId` on the
  Karte, `annoId` + sheet on a plan).
- ⚠️ **Not on the printed Einsatzjournal.** The Rapport prints the readings as their own section
  ([`rapport.md`](rapport.md) › Messungen); `report · journalRows` drops these rows and their
  ↶ / ↷ (`isReadingRow`). Rows the Karte's settle wrote before 10.11.2026 («Messpunkt: CO: 180»)
  stay in their Einsätze and print as written.

## A taken-back act is two rows – on paper too (2026-09-25)

Round 3 of the staging walk-through: the printed Einsatzjournal described things that had been
taken back. Two causes, both closed:

- **The Rapport now prints the ↶ / ↷ rows** (`lib/report · journalRows`, `kind: 'history'`, and
  the plain «Aktion rückgängig gemacht» rows it used to omit by text). With only the first half,
  «Symbol «Feuer» gesetzt» stood on paper next to a Kroki that showed no fire. The journal is
  append-only, so both rows print, in order.
- **Every undo that RESTORES something writes its counter-row, whichever door it came through.**
  A one-shot's ↶ writes its own row (`IncidentWorkspace · rememberOneShot`'s `rows`); the
  confirm-with-undo toasts that doubled it went with owner pick 28 (17.11.2026).
  - Gebäude storey removed: «Geschoss 3. OG entfernt» (with the markings it took, if any) →
    «Geschoss 3. OG wiederhergestellt» from ↶ (`whiteboard.floorRestoredLog`), and
    ↷ writes «entfernt» again.
  - Storey added, Gebäude replaced, a Trupp undocked, an Anwesenheit row cleared: the ↶ writes
    its «… rückgängig gemacht» row.
  An undo of an act which wrote no row (a shift, a Rapport-Beilage, an attendance block) still
  writes none: there is nothing on the record for it to answer.
- ⚠️ **The rule, stated once (final walk-through, 2026-09-26, D6): a counter-row exists only
  beside the row it counters.** Writing side: a one-shot whose act wrote no row takes its ↶ / ↷
  silently (`rememberOneShot(…, 'silent')`) – an Ansicht saved, renamed or deleted, the Gebäude
  Drehung, a Gebäude swap, a Rapport-Beilage added, captioned or removed. (The audit chain still
  gets the step: `undo`/`redo`, and `report.undo`/`report.redo` for a Rapport one, so an `el`'s
  event scope keeps it – RBAC audit, 22.10.2026.) Paper side: a move
  writes a row on screen but never prints (`report · printableTacticalText`), so its ↶ / ↷ does
  not print either (`report · historyCountersPrintedRow`) – «KP Front verschoben rückgängig
  gemacht» stood alone on paper. A ↶ row that names no act (the old «Aktion rückgängig gemacht»,
  a domain word like «Änderung auf der Karte») still prints: it is the record's only statement
  that something was taken back.
- **Storey rows name their storey** (`subjectId` `storey:<n>`, `lib/storeyRemoval ·
  storeySubject`), so the repeat fold keeps removals and restores apart («entfernt 2×» /
  «wiederhergestellt 2×» on paper, where the order was entfernt, wiederhergestellt, entfernt,
  wiederhergestellt) and never folds two storeys. Adding a storey writes «Geschoss 4. OG
  hinzugefügt» now (it wrote nothing), taken back as «… entfernt».
- **A ↶ / ↷ row ends every repeat run** (`lib/verlauf · repeatRuns`). «Gefahrentafel angedockt» ·
  ↶ · «… angedockt» again within two minutes folded into ONE row «2×» – the paper then said the
  placard was docked twice with nothing in between (F2c). It was two acts; the dock row has one
  writer (the hand's own gesture, `IncidentWorkspace · finishEntityMove`), carried placards and
  merges write none, and journal rows merge by id. («Lösen» in the placard's panel gets its
  «… von «{host}» gelöst» row in PR #232.)

## What a Verlauf row can carry since 17.08.

The row is no longer just text and a timestamp. Four properties have been added (the
Zeitkorrektur and the Gerät on 25.11.2026), and all of them
are **properties of an entry**, not row kinds of their own – which is why they fit existing
incidents without a migration:

| Property | What it means | Where it shows |
|---|---|---|
| **Pendenz** (open ring) | the row is not done; its own thread of **Meldungen** | at the top of the Verlauf, urgent first; on the Rapport as «Aufträge / Pendenzen» with «offen» |
| **Fälligkeit** (reminder) | Wiedervorlage with **day** and time; a moment in the past is rejected | clock in the meta row; on the Rapport «fällig HH:MM» |
| **Korrektur** | a typed row was rewritten; both wordings stay in the record and in the hash chain | «korrigiert HH:MM»; on the Rapport additionally «ursprünglich: ‹…›» |
| **Zeitkorrektur** (25.11.2026, UX pick B2·6) | a typed row's event happened at another time; an `atEdit` patch, the written `at` stays in the record and the hash chain | the row sorts and prints at the corrected time; «Zeit korrigiert HH:MM · erfasst HH:MM» under it, on screen and on paper |
| **Transcript sections** | the words of a voice memo, each with an offset into the recording | subtitle lines under the row, same on paper |
| **Gerät** (25.11.2026, UX pick B3·47) | the name of the device that wrote the row («Tablet 2», `lib/deviceName`), stamped at append; self-declared, absent on older rows | «auf Tablet 2» under the row, beside its other footnotes (owner note on the sign-off, 25.11.2026) – only on the first row of a run, like the print: where the row shown above has another device or none, after search and filter (`lib/verlauf` · `deviceRunStarts`, morning round 26.11.2026); always in its detail line; on paper under the time, where it changes |

⚠️ **Only what a human typed is correctable** – composer entries, Meldungen,
Nachdokumentation. **Never** what the app wrote about an action: «Trupp 2 eingerückt»
is the record of an event, and rewriting that sentence would mean letting the journal claim an
action that never happened that way. The entry kind alone cannot tell the two apart (a
checklist tick is a row too), the icon has to weigh in.

⚠️ **A Pendenz hangs off the lifecycle event, never off `entryType: 'auftrag'`.** Bound to the
field, every Auftrag row ever written – running incidents and archive alike – would have
become a forever-open Pendenz nobody can check off.

⚠️ **Repetitions are collapsed on READ**, not on write (`lib/verlauf` ·
`repeatRuns`): the first row appears with a «6×» marker, all repetitions stay in the
append-only record. **Hand-written rows are never collapsed** – whoever types the same thing
twice meant it twice.

**Since 23.08. the chip in front of the row is gone** – the row is a grid of
time · disc · sentence · trailing footnotes. The 26px disc carries the **section the printed
Rapport names** (Anwesenheit, Mittel, Atemschutz, Auftrag …; the mapping itself arrived
on 19.08.), and becomes the check-off ring on a Pendenz; Nachtrag, «korrigiert» and «6×» sit as
footnotes after the sentence instead of before it – since 27.10.2026 on a line UNDER it, with the
missing-transcript and upload chips and a done Pendenz's «wieder in» pills, so the trailing group
holds the row's own controls only and the sentence
keeps the row's width (a phone broke «Audionoti|z (24s)» between NACHTRAG, ⚠ Transkript and the
play circle). ⚠️ **Only what is drawn changed** – what is
written, printed and hashed did not: the row renders `e.text` byte for byte, and old rows with
old icons keep being classified by the existing rules exactly as before (both nailed down by
tests, `Journal.test.tsx`).

**A row is a tap only where it still leads somewhere** (28.10.2026, owner: «only things we can
actually click on if they still exist»; `lib/verlauf` · `rowTarget`): a Wiedergabe makes every row
a tap (it sets the moment); otherwise a row opens its detail sheet, or jumps to its map object,
map point or plan object – and only while that object is still there (`liveTargets`: the Karte
objects and drawings, the plan catalog, the plan's objects; a duplicated line lands on the copy). A **removal row** (the ✕ glyph) is never a jump;
a pre-23.08. plan row without an `annoId` still lands on its plan; a map point (`coord`) always
lands.

## Closed (2026-08-07)

- **The Erfassung writes to the Verlauf.** Every poster mutation runs through `saveAction`
  (`src/lib/captureClient.ts`), which appends a row after the accepted workspace write –
  with «(QR)», because the legal document has to state that no signed-in person is behind it.
  Best effort: the state is already saved, and a poster is a phone at the station door – a
  failed journal write must not make the tap fail, but it is logged loudly. A save that changed
  nothing (the tablet removed the person whose times the poster edits) writes no row (25.11.2026).
  Attendance rows carry the person's id as `subjectId` so a different action ends the run.
  A role pick sends its role and attendance rows together. If the workspace response is lost,
  retry checks the receipt and logs the original change with its own timestamp and stable row
  ids. This keeps later edits out of the recovered rows.
  `report.ts` recognises routine QR attendance and material by the server's `via: 'capture'`
  stamp (legacy QR ids when unstamped) and the user, clock or box icon. The standard print
  omits these rows. Role assignments, other report changes, photos and manual notes still print.
- **Rapport details and partner organisations write the tablet's rows** – the scalar fields in
  one row, each structured statement («Partnerorganisation Polizei ergänzt») in its own, each
  with «(QR)» (`changedReportMetaLines`, `src/lib/report.ts`). Until 25.11.2026 the poster kept
  its own copy of that rule, and it drifted: a Polizei tick wrote «Rapportangaben geändert (QR):
  Partnerorganisationen».

⚠️ **Superseded 2026-08-28 (commit `99c4348`):** this section used to also list the Atemschutz
safety values (contact interval, grace period, default Funkkanal) writing a row with old and
new value when changed from the in-app Einstellungen sheet (`changedSafetySettings`,
`src/lib/workspace.ts`). That sheet no longer offers those fields at all – they are station
doctrine, set only from `/admin` › Doktrin, which does not write to the Verlauf. The dead
`changedSafetySettings` code path was removed on 2026-09-23; `git show 99c4348^:src/lib/workspace.ts`
has it if an in-incident safety editor ever comes back.

## Closed since then (2026-08-17 to 2026-08-19)

Three of the six gaps below are closed. They are named here so nobody reopens them from an old
version of this file:

- **Removing an attendance block** writes its row (`useAttendanceActions.ts` ·
  `abschluss.attendanceRemoved`). On top of that, **attendance as a whole is now undoable**,
  with its own stack and a correction row in the Verlauf that names who was moved.
  ⚠️ That row carries the icon `people`, **not** `undo`: the section is derived from the icon,
  and `undo` is also the icon of the Atemschutz-Rückzug – so the row used to print under
  «Atemschutz». Older rows are retroactively classified correctly via the copy template.
- **Naming a drawing** writes **one** row instead of one per keystroke. The field patches
  silently while typing (one undo step for the whole edit) and writes, on leaving or with
  Enter, what the label *is* – instead of narrating the way there.
- **The remark of a partner organisation** reaches the Verlauf and thus the printed
  Journal. It used to go only into the Rapport field. **Deleting** a remark now says so too.

**Partially closed:** corrections to the alarm time, address, Stichwort (dispatch keyword),
priority and (since 15.11.2026) the Alarmmeldung create an audit event (`meta.change`, `_TRACKED_META` in `backend/app/api/incidents.py`) –
but still **no Verlauf row**. Whoever reads the Verlauf does not see the correction.

## Gaps – known, not yet closed

These are **not** covered by the doctrine: they concern the content of the record itself,
not operator actions. Ordered by operational impact.

1. **Corrections to the incident data** are in the audit, not in the Verlauf (see above).
   `started_at` is a field of the legal document and even carries its own
   `started_at_source = "manual"` – but nobody can look the change itself up in the Verlauf.
2. **Changing the line number of a drawn hose line** – audit only (`truppActions/lines.ts` ·
   `atemschutz.line.renumber`). This number is what maps which Trupp works on which
   Leitung – so the mapping can be shifted silently. ⚠️ Since 19.08. a renumber pulls the
   number onto the Trupp (**via the anchor, never via the number**), so the mapping *is*
   correct – but the shift is still recorded only machine-readably.
3. *(closed 2026-09-24, see «Gelöscht / erledigt» above)* ~~Deleting a single Plan annotation~~.
4. **Rapport attachments** – adding/removing audit only, the image caption not at all
   (`src/IncidentWorkspace.tsx`, Rapport attachments block).
5. **Driver of a GPS vehicle** and **creating a building** have no channel. *(Adding and removing a
   storey write their own rows since 2026-09-25/26 – «Geschoss 4. OG hinzugefügt», «Geschoss 3.
   OG entfernt» with the markings it took or cut short.)*

*(The file paths deliberately carry no line numbers: this file has gone stale twice because
`IncidentWorkspace.tsx` moved, not because the behavior changed.)*

## Übergabe Einsatzort (2026-12-24)

| Action | Verlauf | Audit |
|---|---|---|
| A handover field is written or changed (receiver, phone, time) | «Rapportangaben: Übergeben an «…»» and its siblings, as every short Rapport field (`report · META_SHORT`) | the workspace save |
| The handover text is written, reworded or removed | «Rapportangaben: Zustand und offene Gefahren geschrieben / überarbeitet / entfernt» – the fact, not the text (`META_PROSE`) | the workspace save |
| The receiver signs | «Übergabe Einsatzort unterschrieben: Empfänger … (Prüfsumme …)» | `report.handover.sign` (id, name, hash) |
| A signature becomes «ungültig» | nothing: validity is computed from the content, never stored ([`rapport.md`](rapport.md)); the edit that caused it has its own row above | – |
| The sheet «Übergabeprotokoll» is downloaded | nothing: a read-only output, like the Tafel's print | – |

## The live link to KP Rück

Written by the server (`app/kp_rueck_link`), once per change, whichever app decided it: «Mit KP Rück verbunden
(Einsatz 14)», «Verbindung zu KP Rück gelöst», «Wieder mit KP Rück verbunden», and «Adresse aus KP Rück übernommen: …» after the
tap. A photo of KP Rück gets its row when somebody puts it into the Verlauf («Foto aus KP Rück»), and «da» on an assigned
name is the ordinary check-in. A taken Kontaktperson is a change of the Rapport like a typed one. What KP Front sends, and
that KP Rück does not answer, writes no row: the line in the Einsatzdaten says it.

## If you add something

- An action that changes the **content of the record** belongs in the Verlauf.
  An action that only changes the **view** belongs at most in the audit stream.
- Deleting and creating belong in the same channel. The asymmetry is what makes people
  believe nothing is recorded at all.
- The Verlauf is append-only: a correction is a new row, never an edited one.

## Rules for new rows

**Deleting and creating belong in the same channel, on both surfaces**: a single object removed
on a Plan writes the Karte's «{name} entfernt» (24.09.2026, `drawingEdit · annoLogName`, as a
`subjectId`, never a jump target), and «Gelöscht / erledigt» writes «Feuer EG gelöscht» /
«Feuer EG wieder aktiv» from the act itself — one row per act ([`docs/verlauf-coverage.md`](verlauf-coverage.md)).
