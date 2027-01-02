# Sync, offline and the closed Einsatz

Rules for the sync engine, the outboxes and the record that span modules: the model
(IndexedDB, «Saved», merge by id, passengers, ids, append-only, the server observing), the difference
that travels instead of the blob, what a merge decides case by case, the review regression contracts, the closed Einsatz and derived ids.
The per-module rules sit at the top of
the module they concern (`lib/connectivity`, `lib/eventScope`, `lib/jsonEqual`,
`lib/mergeWorkspace`, `lib/api/workspaceSync`, `lib/serverClock`, …). Moved here from AGENTS.md on
2026-10-08 and 2026-10-18 (the model), wording unchanged.

## The model

- An editor can open a manual Einsatz or Übung offline. The device saves the create request
  and its UUID under that editor's account. On reconnect the server checks the editor and
  the original request before acknowledging a retry. The existing workspace and journal
  outboxes send their edits after this acknowledgement.
- **The server holds an offline Einsatz while a running Einsatz may be the same event** (field
  test 21.12.2026, owner pick «Vor dem Senden prüfen»). The publish carries `X-Create-Offline`.
  `app/incident_duplicates` then looks for a match. A match is a running Einsatz of the same
  class (Übung or real). It started within four hours of the offline Einsatz and lies within
  150 m of it. Without a coordinate on either side, the street line decides. The server checks
  in this order: the retry answer, the geocoder, the match. The match and the create run under
  one lock. So the server never asks again for a receipt it already holds, and two tablets that
  reconnect together create one Einsatz. A match answers 409 `possible_duplicate` with every
  current match. The device keeps the matches with the receipt (`lib/api/localIncidents`) and
  stops sending it: no reconnect and no queued edit publishes a held Einsatz. The outboxes keep
  every edit on the device as before. «Ist das derselbe Einsatz?» (`components/DuplicateReview`)
  shows both Einsätze. «Zuordnung prüfen» opens the server's Einsatz. «Als eigenen Einsatz
  synchronisieren» sends the ids on screen as `X-Create-Reviewed`. The server publishes only when
  that list names every current match, and records the list in the create event. The app then
  opens that Einsatz, because only the open Einsatz sends its waiting entries. «Später
  klären» closes the sheet. A Meldeleiste row stands until the decision. ⚠️ A match is a
  question: place and time do not prove one event. Nothing merges, re-keys or drops a record.
  The server does not check an online create. ⚠️ The alarm path takes no lock: an alarm that
  commits while a publish is past its match check still opens beside it. The server holds a
  publish that arrives after the alarm.
  The card shows «Zuordnung offen» while the operator can review the matches online.
  It hides «Jetzt synchronisieren» until the review ends. Storage and delivery errors take priority.
  With an empty alarm time the offline request keeps the device's original start time.
  The create acknowledgement clears the map's pending state only if the map has no edits.
  Each outbox still waits for its own acknowledgement.
- **The same Einsatz on the tablet and the server** (21.12.2026). Open the matching Einsatz
  with «Zuordnung prüfen». In that Einsatz, choose «Klären» and then «Original als Beilage sichern».
  The server adds [one row to the Verlauf](verlauf-coverage.md#there-are-two-records-not-one).
  It leaves the active workspace, Trupps and timers unchanged. This record has no undo.
  The tablet takes the offline Einsatz's edit lock. It waits up to 15 s for photos and recordings
  that are still on their way into the queue (`lib/tabLock` · `capturesQueued`). It checks the owner of each queue.
  Before sending, it records the chosen destination and removes the draft from the editable list.
  A lost reply leaves that destination in place across restarts.
  Other tabs check the shared receipt before publishing. A late duplicate warning preserves the destination.
  «Beilage erneut senden» retries only that destination.
  The [server](API.md#offline-original) checks for an existing receipt before it reports a stale match.
  A `stale_match` response restores the editable original and replaces the list of matches, including after deletion of an Übung.
  A file or PDF refusal restores editing when the server confirms `offline_not_filed` for both ids.
  A timeout, proxy error or failed sign-in after a lost reply keeps the destination.
  The device checks the file and JSON limits before it starts the first upload.
  Even with no remaining match, only the operator can publish a separate Einsatz.
  After the server confirms both ids, one IndexedDB transaction retires the receipt and unchanged queues.
  A failed read or a concurrent edit leaves the original on the device.
- **A new Einsatz sent again after a restart stays one Einsatz.** The form keeps the id of its first
  attempt with the draft (`EinsatzWizard · sent`). The server answers a used id with 409, and
  `createOrKeep` then opens the Einsatz that attempt made, as other devices corrected it since. Only
  what the person changed in the form after the first attempt goes up as an edit. Two attempts whose
  answers are both lost leave one create on the device. Every case: `EinsatzWizard.lostAnswer.test.tsx`
  and `backend/tests/test_incident_create_retry.py`.
- **A silent startup update stays one visual opening** (2026-10-26). Immediately before an
  automatic service-worker reload, `snailLaunch` saves its animation clock in a tab-local,
  one-shot `sessionStorage` stamp. `index.html` consumes it before paint (expires after 30 s),
  continues the static SVG with negative animation delays and seeds React's launch clock.
  A surrendered update clears the stamp too. Ordinary opens and deliberate reloads still show
  the entrance; unavailable storage never blocks the update. The actual install/activation/reload path is covered by
  `e2e/snail-update.spec.ts` with service workers enabled.
- **An app update arrives as a patch** (25.12.2026). A deploy renames most chunks and changes a few lines
  of some, and a device used to load every such file whole: 9.8 MB over ten merges, 0.7 MB now. The
  server keeps the app files of its last 20 builds (`app/app_patches.py`, `app-files/` in the storage
  volume). While a new worker installs, `public/sw-app-patch.js` asks `/app-patch/<installed build>` once
  and rebuilds the changed files from the installed ones. Workbox decides as before what a build needs,
  and nothing activates until all of it is stored.
  ⚠️ A rebuilt file must match its SHA-256. In every doubt – unknown build, older server, missing file,
  other checksum, no answer within 30 s – the device loads the whole file. A deploy in the middle of an
  install fails that install (`X-App-Build` on `index.html` and on the patch must be the worker's own `self.kpBuild`) and it is tried
  again. With less than 500 MB free on the volume the server
  adds no build; the ones it has stay. `index.html` always comes whole, because its answer
  carries the CSP for its inline script. The script leans on Workbox's cache name, key format and global
  `fetch`: `e2e/app-patch.spec.ts` turns red when an upgrade changes one of them.
- **Operational browser state lives in IndexedDB, not localStorage.** `src/lib/idb.ts` is the
  storage layer (localStorage only as its degradation fallback), `src/lib/storageMigration.ts`
  moved legacy operational keys over once. IndexedDB holds incident workspaces, pending sync,
  media queue metadata, reference/checklist/object metadata, and readiness; localStorage holds
  only tiny device flags (update banners, install prompts, once-per-device hints) and migration
  flags. UI copy/locale/defaults live in `src/config/appConfig.ts`; the neutral
  fallback incident is `src/data/demoIncident.ts`.
- **Request the commit with the write.** A reload just after «Erfassen» can prevent IndexedDB from starting its automatic commit.
  For standalone writes, `putValue` requests a commit as soon as it queues the value on browsers that support it.
  Only the transaction's completion confirms local storage. The server still has to acknowledge delivery.
- **A half-typed form is a draft, not a record** (`src/lib/draftKeep.ts`): kept in memory across
  a surface switch or an outside tap, dropped on send, on «Abbrechen» and on an Einsatz switch.
  Two of them also survive a reload (owner call C2, 17.11.2026 – iOS drops a backgrounded PWA):
  the Verlauf composer's TEXT and the «Neuer Einsatz» wizard, mirrored to `sessionStorage` as
  plain JSON – never a photo or a clip – and kept only when the reload lands back in the same
  Einsatz. Every other form stays memory-only. A draft belongs to the account that typed it
  (`setDraftOwner`): the next person on a shared tablet never sees it, its author finds it again.
- **What «Abmelden» leaves on the device** (`src/lib/signOutSweep.ts`): only what still waits for the
  server, locked to its author, plus typed drafts and station data (plans, maps, register). An
  Einsatz with one waiting entry keeps all its copies; the others are deleted. Crew photos are never
  stored at all (`src/lib/crewPhotos.ts`). Without a network the
  sign-out itself is owed (`src/lib/signOutOwed.ts`): the login screen stays, also after a new start,
  and sends it until the server confirms it.
- **A Leitung's pumps keep their terrain offline** (05.11.2026). The pumps a Leitung draws
  («Pumpen auf Karte», `lib/linePumps`) are planned on the swisstopo height profile of its path.
  The page shares one in-memory copy per path (`lib/profile · loadProfile`); across a reload the
  service worker's `height-profiles` cache answers the same URL offline (`vite.config` ·
  runtimeCaching: network first, 4 s timeout, 300 paths / 30 days). In the iPhone app its proxy keeps
  them (`KpRules · outside`, the copy first). A path never fetched online
  has no profile and plans on flat ground, as the editor says («Ohne Höhenprofil gerechnet»).
- **With a stored copy, the start waits 1.5 s for the server** (owner's rule –
  `lib/bootWait`). When the remembered Einsatz has a stored copy this session may read, the boot
  waits `BOOT_STORED_WAIT_MS` for the Einsatz list; if the list is late (or comes from the
  device's copy: silence too), it opens that copy at once (`WorkspaceSync` option `storedFirst`) and the launcher's line names its last sync
  («Offline – gespeicherte Daten von 14:05 werden angezeigt.»). Nothing is cut off: the list and
  the workspace request keep their 20 s bound. The late list reaches the watch (a newer alarm
  Einsatz gets the «Neuer Einsatz» banner, never a switch). The open's own workspace request is
  not applied: the server's state reaches the copy as after any reconnect – the live follow adopts
  it for a clean copy, the push of a dirty one meets the 409 and three-way merges (one path, so no
  late answer can race the poll or a save; `lib/bootWait.follow.test.ts`). A refusal within the wait is the boot's as before; after it, it is handled as during use (a 401
  closes the cached reads and signs the device out). ⚠️ `storedFirst` serves only what open()'s
  silence fallback would serve: a parked, unparkable, unread or denied slot waits for the server.
  A first start, a launch into `/karte` or `/besuche`, a link session and the demo wait as
  before. Every workspace request of the start is for the Einsatz on screen, so the editor
  latch («KP-Tablet aktiv») lands on that one. `lib/bootWait.test.ts` drives the numbers.
- **A failed switch keeps the active incident live.** The workspace, alarm and sync engine stay
  mounted until the requested incident is ready. Two taps on the same incident share its load.
  A superseded request for a different incident disposes its candidate, as does a session change.
  Recovery updates reach the view when that incident opens. A late save response from an ended
  session leaves the next operator's pending edits intact.
  Undoing an alarm take leaves its workspace only after the server accepted the archive and only
  if the operator is still on that incident.
- **Saved means every operational queue is acknowledged.** Workspace, journal and client audit
  outboxes and the media upload queue contribute to the shared sync status. Preserve rejected
  entries for retry/export; a failed IndexedDB write must never claim local durability. Hydrate
  and merge a predecessor's queue before a promoted tab writes it. A failed IndexedDB READ is not
  a miss: every hydrate that writes back reads through `idbRead` and never writes over a slot it
  could not read. Client audit events carry a stable `client_id` through retries; a beacon does
  not acknowledge delivery.
- **An offline device says «Offline», with or without work to send** (03.12.2026). The engine's
  status is `offline` only when a save fails. With nothing to send, the Einsatz pill's chip and
  the card's pill show «Offline» from the network state (`useOnline`, `lib/connectivity`) instead
  of «✓ Synchronisiert» – the other devices' work no longer arrives. Only the display changes
  (`IncidentSwitcher · shown`): `data-sync`, the pending grace and every other engine status stay
  the engine's. The word stands under the Einsatz's name and the whole top bar turns amber, on the
  Karte too (22.12.2026, `[data-offline]` in 04-topbar.css); no button in the bar moves. The
  Atemschutz-Link Tafel's own sync line follows the same rule
  (`AtemschutzView · shownSync`): «Offline · 22:09».
- **A sent Verlauf row stays on display until a pull holds it** (27.11.2026). The server answers
  a POST with the rows it NEWLY took, so a retry after a lost answer (or the replay after a
  restart inside the acknowledgement gap) is answered «nothing new» and the row leaves the
  outbox without a pulled copy. The journal store keeps such a row in `sent` and shows it like
  any other row: it counts as sent – not pending, not «nur auf diesem Gerät», never sent again –
  and «Gespeichert» is unchanged. Each kept row stores `upTo`: the seq below the first row that
  answer newly took, else the answer's `latest_seq`. It folds before every server row above
  `upTo` (a later correction still wins). A pull that delivers it replaces it (the pulled copy
  wins); a cursor past `upTo` without it drops it (the server holds none). `lib/syncAckGap.test.ts` pins the restart cases.
- **A row that is ready after its Einsatz was left is kept.** A photo's row waits for its thumbnail
  and its position, up to some seconds. When the Einsatz was left meanwhile, the row goes to the
  store that has the same slot open in this page. Without one it joins the stored outbox in one
  IndexedDB transaction, and the next open sends it (`journalStore · appendLate`). The late row is
  the only thing a disposed store writes, never its snapshot.
- **A shared entry whose files were not queued gets them at the next start.** The phone app can end
  after the row is stored and before its photos and documents are. The share is still in the phone's
  box then, so the next look compares the row with the box and queues what is missing
  (`useRowMediaUpload · completeRow`). A photo's upload id is its row and slot, so the server
  answers a second upload with the file it already has.
- **A device whose reads fail says how old the picture is** (22.12.2026). «Synchronisiert» is about
  this device's own entries; on a WLAN that leads nowhere it stays true while nobody else's work
  arrives. Once the reads of the Einsatz have failed for 30 s with no answer in between, the
  Einsatz card adds «Lage vom 01:12 – Server antwortet nicht» (`lib/staleRead`, the store's
  `lageFrom`), and the handed-over Atemschutz board's own sync line says «Server antwortet nicht ·
  01:12». One answer among many failures keeps the line, two in a row end it. A
  refusal (4xx) and a Lage not taken over (own edits still to send) count as answers too, but only
  a Lage that was taken over moves the time. While the card says «Offline», that line and its
  «Stationsdaten» stand there instead. Display only: polling, saving and retrying do not read it.
- **A save that changed only the Trupps travels as the trupp slice** (18.10.2026). An editor's
  push whose blob differs from the server copy it is based on (`entry.base` at `baseRev`) in
  `trupps` and nothing else goes `PUT …/workspace/trupps`, the Atemschutz-Link's route, instead
  of the whole document: a Funkkontakt sent ~100 KB of JSON (~38 KB gzipped) per tap on the
  busiest Einsatz on record. Not a new kind of save: the route stores the server's blob at that
  revision with these Trupps, so the result is the same blob, under the same conditional UPDATE,
  409 and merge, closed-Einsatz rule, validation and audit. A 422 from the slice (it validates
  every Trupp; the full save keeps an unchanged legacy row) falls back to the full PUT; no
  ancestor, or any other key changed, is the full PUT as before (`workspaceSync · onlyTruppsChanged`).
- ⚠️ **A slice session owns its slice, never the blob** (RBAC audit S4, 22.10.2026). The `el`
  (`slice: 'record'`) and the Atemschutz-Link (`slice: 'trupps'`) push one slice, and the server
  stores ITS blob with that slice in it — so that, not the pushed blob, is the new ancestor
  (`workspaceSync · landedSlice`), and a slice session's merge keeps the server's copy of every
  key it cannot push, plus its own `'local'` view keys (`sliceMerged`). The engine used to take
  the whole pushed blob as «on the server»: whatever the session held outside its slice passed
  for synced and the next adopt dropped it without a word. Two things had lived there: (1) the
  crew filing's `trupps[].crewFiled` an `el` stamps — now carried by the record slice as
  `truppCrewFiled: {truppId: keys}` and UNIONED onto the stored Trupps by the server
  (`api/incidents · RECORD_CREW_FILED_KEY`, nothing else of a Trupp is read), so an el phone
  beside a Link files a crew once and a member it took off stays off; (2) unsynced work of a
  WIDER role — an editor demoted to `el`, signed out by the role change, signs in again with
  its Lage edits in the cache. Every cache entry is stamped with the push shape that made it
  (`CacheEntry.shape`); a slice session opening a dirty entry of another shape parks a copy in
  `kp-front-ws-<id>::__role__:<owner>` first (durable-or-abort, like a foreign owner's work),
  then sends the record part as before. The copy is counted in the Verlauf's role note («… für
  diese Rolle nicht vorgesehen», beside the audit events refused for the role) and exported by
  «Einträge sichern» (`workspaceRoleParked`); nothing re-sends it. An entry from before the stamp
  is never parked.
- **The Verlauf outbox is per identity** (RBAC audit S5, 22.10.2026): `kp-journal-<id>:<user
  id>:<link kind | login>`, like the audit store's. One slot per Einsatz was shared by every
  identity on the device, so an Atemschutz-Link opened on the FU's own phone sent the FU's unsent
  Meldung as the link (a 403 — and the board froze as «Link widerrufen») and the FU's Trupp rows
  stamped `via: atemschutz-link`. The device LOGIN adopts the shared pre-22.10. slot once and
  deletes it after its own snapshot landed; a link page never reads it. And a link page reads
  only a refused READ of its own workspace/Verlauf/events as «Link widerrufen» (`api ·
  LINK_REFUSED_EVENT`): the server words every link refusal alike, so a write's 403 says nothing
  about the link, and the live follow reads every round.
- **Unsent work of another account is SAID, never shown** (sweep 09.11.2026, UX.2). On a shared
  tablet a session ends and the next person signs in as themselves: the first person's unsent
  workspace edits stay under that person's key (`workspaceSync · ownerCacheKey`, the main slot
  until somebody else opens the Einsatz) and their Verlauf rows in that login's outbox, and go
  out only when THAT account signs in on this device. Two surfaces say so, from keys and owner
  stamps alone (`lib/unsentAccounts`): the login screen's banner «Ungesendete Änderungen von
  {Name}» with «Als {Name} anmelden» (one line per account, most recent first, three at most),
  and one dismissible Meldeleiste row when an Einsatz opens under another account
  (`ForeignUnsentMeldung`, `WorkspaceSync · subscribeForeignParked`). Neither reads a parked
  blob out, moves or deletes one. The name comes from the roster the login screen last received
  (cached in IndexedDB); an account no longer on it is «einem früheren Konto». The orphan,
  refused and role slots name nobody here — no sign-in sends them.
- **A renewed session is checked for its user before a write goes out again.** The cookies are the
  browser's: after a 401 the refresh may answer for the account another tab signed in with
  (`api · tryRefresh`). A write then keeps its 401 and stays in its queue, and `AuthProvider` asks
  `/me` and takes over the account that is signed in; the first account's work waits as above.
- **Every recorded time is the server's** (`lib/serverClock · serverNowIso`), also what is compared
  with one («fällig», «jetzt», a time still to come). `Date.now()` is for this device's own waits,
  caches and throttles. A device that never reached the server has only its own clock.
- **The live follow never hands a device back its own save** (18.10.2026). Every save wakes every
  parked follower, the saving device's own long poll too, which downloaded the whole blob it had
  just sent (~38 KB gzipped per Funkkontakt on the busiest Einsatz on record) and threw it away.
  Each sync engine has a `writerId` (`WorkspaceSync`, per engine — one login runs on three
  tablets); its saves send it (`X-Workspace-Writer`) and its follow asks with it (`writer=`).
  When every revision after the poll's `since` is a save of that engine, the server answers 304 +
  `X-Workspace-Rev` (`live_wait · only_own_writes`) and the follow parks at that revision at once
  (`useIncidentSync`, `{ ownRev }`) — an answer, so no ease-off. ⚠️ The server decides only from
  what it has on record: a revision by anyone else, by a path that records no writer (capture,
  the alarm webhook, the admin import), on another worker, before a restart or out of the
  32-revision window is the blob, as before. So another device's change is never held back: in
  the range → the blob; after it → the re-armed poll is already behind and is answered at once.
  Only the engine whose state holds a save may send its id (never a save made around it, never a
  beacon). Guarded on the real stack by `e2e/live-follow.spec.ts`, with two real engines in
  `lib/liveFollow.twoDevice.test.ts`, and the rule in `backend/tests/test_long_poll.py`.
- **An own Verlauf row is read once** (25.12.2026). The row wakes the pull the server holds for
  this device, and that pull brings it. The store also asked by itself after every drain of the
  outbox: two reads per row. Now it asks only when no pull is held (a hidden tab, a loop that eases
  off, a pull that failed; `journalStore · heldPulls`), or when the answer to a send leaves
  something open that wakes no held pull (`missesRows`): a row the answer did not carry, or a gap
  before its newest row (while two servers overlap, a row wakes only the pulls of its own server).
- **A long poll that does not hold eases off** (27.11.2026). Both live-follow loops (workspace ·
  Verlauf) ask with `wait=1`. A visible tab's answer «nothing new» that comes back faster than
  `pollBackoff · QUICK_EMPTY_ANSWER_MS` (1 s) was not held – a proxy or backend that ignores
  `wait`. The round then counts as unanswered and the loop eases off (2 → 15 s) instead of asking
  every 250 ms (the Verlauf asked 119 times per 30 s). A held answer, or one that brings
  something, keeps the loop hot. Guarded in `lib/useJournal.test.ts`.
- **A pull is never saved back; an edit that renders with one is** (27.11.2026). Pushed back,
  a pulled state would wake the other device, and two devices would save each other's pulls for
  ever. The echo guard is content-matched (`useWorkspaceBlob · pulled`, `echoOfPull`): a pull
  remembers every input exactly as it handed it in (a record it did not change keeps its live
  identity), and the save skips the next build only when each input IS that (the Verlauf echo by
  row ids). A tap, an async write (a plan binding, a seed) or a pick back to the old value that
  React renders with the pull makes the build differ, and it is saved. It replaced «skip the next save», which such a tap spent on
  itself: the tap showed on the screen, but was not saved. Guarded by the harness cases
  «(f) a pull moves only what it changed» (`IncidentWorkspace.harness.writes.test.tsx`).
- **A pull merges into a queued signature or Beilage; it does not write over it** (27.11.2026).
  Both are appended through a functional setter after an await (the signature hash, the image
  preparation), so the live poll's continuation can run between the append and its render. A
  plain set queued behind it wiped the append: the Verlauf said «unterschrieben», the Rapport
  showed no signature, and no later save carried it. Now `applyInitialState` hands these two
  setters an updater that merges three-way by their `MERGE_POLICY` rows (ancestor = what the last
  build held, mine = what React queued, theirs = the pull): both appends stand, a removal by
  another device applies beside a local append. With nothing queued it hands back the incoming
  list itself, so the echo guard sees a pull; a merged list differs and is saved – unless it came
  out as the incoming list (the pull already held the append). Only these two slices: every other
  slice is still a plain set. Guarded by «(f) a signature or a Beilage queued before a pull stays»
  (`IncidentWorkspace.harness.writes.test.tsx`) and `lib/workspace.test.ts`.
- **Sync supports task-scoped collaboration.** Multiple editors may work different domains in the
  same incident (e.g. Atemschutz + Lage drawing); this is not shared-cursor co-editing of the same
  object. Cross-domain concurrent edits must merge. Mergeable collections merge three-way **by
  `id`** (`mergeById` in `mergeWorkspace.ts`; delete beats concurrent edit; server-then-local
  order). A map or Plan object both sides changed merges body by body and field by field
  (`mergeWorkspace · mergeTacticalBodies`, hunt 11.12.2026): its shape (bodies, plan, position,
  path) is one fact, each written field (label, notes, …) another, and a label a drag copies into
  a new body is no edit; a fact both changed keeps the change transmitted later (the device that
  merges keeps its own) and writes one Verlauf row «Karte
  «…»: auf zwei Geräten gleichzeitig geändert», like a Trupp or a Tafel cell. A delete still beats
  an edit, silently. Where these rules stop:
  [What a merge decides, case by case](#what-a-merge-decides-case-by-case).
  To add a synced field: add it to
  `Saved` and give it a row in `MERGE_POLICY` (`mergeWorkspace.ts`) – the map is checked against
  `Saved` at compile time, so a field without a policy fails `tsc` instead of silently merging
  as «this device wins» (23.09.2026). (`Person`/roster is the exception – it carries
  `updatedAt` because it's pulled from Divera, not merged.) Both ends of the blob name every
  `Saved` key (`workspace · EverySavedKey`: the load gate and `buildPayload` fail `tsc` without
  it). ⚠️ A new synced field, `EntityKind` or `DrawKind` (26.11.2026) also gets a row in
  `backend/app/data/workspace_manifest.json` with the next version and bumps `WORKSPACE_SCHEMA_VERSION`
  (25.11.2026): a build at the SAME version deletes a key it does not know, and the server
  refuses only older builds. `workspaceManifest.test.ts` fails on a set that changed without a bump.
  ⚠️ **The web is newer than the phone apps** for days or weeks after every release (24.12.2026). So
  the function that writes such data asks `dataOn(<version>)` (`src/lib/dataVersion.ts`) and stays hidden
  until `on` in the same table is raised – the server hands it out as `dataVersion` – and the same test
  fails without the question. Until then a newer web build shuts no app out: the server stamps a save
  with the version its DATA needs, not with the build's own (`workspace_kinds · settle_stamp`; never
  below the stored stamp). When to raise `on`:
  [`native-release.md`](native-release.md#a-new-kind-of-data-first-the-apps-then-the-switch).
- ⚠️ **An object kind a build does not understand is a passenger, never dropped** (review of
  #338, 10.10.2026). An older build that opened a Tafel with pages on it filtered the unknown
  `form` objects out at the load gate and its next full save deleted every page. So: (1) the
  client gate (`sanitizeWorkspace` · `isPassengerAnno`) keeps any board object of a kind it does
  not draw, untouched, and every merge and save carries it along (`isDrawnBoardKind` splits
  drawing from riding); (2) the server guards builds that predate the rule: a full save whose
  `schemaVersion` is older than a kind (`backend/app/data/board_kinds.json`, read as
  `app/workspace_kinds.py` · `BOARD_KIND_SINCE`) gets the stored objects of that kind put back
  (`keep_newer_board_kinds`). A new board kind → bump `WORKSPACE_SCHEMA_VERSION`
  (`src/lib/workspace.ts`, now 4) and give it its row in `board_kinds.json`;
  `src/lib/boardKinds.test.ts` fails on a `BoardKind` without one.
  ⚠️ **…and a build OLDER than the blob writes nothing to it** (sweep 30.10.2026 #19). The kind
  guard covers board objects only, and an old build loses more than those: its full save lacks
  every entry its gate skipped and every top-level key its `buildPayload` does not know, and its
  Trupp or record slice replaces those keys wholesale with what it kept. So:
  - **the server refuses it whole** — a save stamped below the stored blob's `schemaVersion` is
    409 `workspace_older_build`, nothing written, nothing merged (`workspace_kinds ·
    refuse_older_build`, checked in `apply_workspace_put` after the revision, so a refused save
    always sits on the current blob). The full PUT reads the blob's own stamp (none = 1); the
    `…/trupps` and `…/record` slices send `schemaVersion` since 30.10.2026, and one without it
    counts as 3 (`UNVERSIONED_SLICE_VERSION`) — so builds already in the field stayed current
    until a blob was stamped 4. **Schema 4 is here (24.12.2026)**: it adds the synced key
    `handoverSignatures` (the receiver's signature of «Übergabe Einsatzort»,
    [`rapport.md`](rapport.md)). No stored data is migrated: a blob without the key loads as
    before. The first save of a v4 build stamps the Einsatz 4; from then on every v3 build is
    read-only on THAT Einsatz until it has updated – its load gate drops the key, so its save
    would delete a signature, and the server refuses it (`tests/test_older_build_guard.py`).
    A slice does not re-stamp the blob – it speaks for its own keys only – with one exception: a
    record slice that brings DATA of a key newer than the stored stamp raises the stamp in the
    same write (`workspace_kinds · record_slice_stamp`, the versions in
    `backend/app/data/record_slice_keys.json · since`). Without it the first signature of an `el`
    phone on an Einsatz a v3 build saved last stayed deletable by that build's next full save.
    Not guarded: the capture page (a fresh read and a pure change on
    the raw blob per tap — it never skipped anything) and the server's own writers. Data safety
    over an old phone's convenience (lead call 30.10.2026): an older build's Rapport correction on
    a closed Einsatz is refused too, where the kind guard used to let it through;
  - **the client never merges or re-sends it** (`workspaceSync · parkOlderBuild`): the save is
    parked in the role slot (exported by «Einträge sichern»), the server's blob goes to the view;
  - **an older build reads newer data read-only** (`gateReport(...).newer` →
    `workspace/access · olderBuild`; the Verlauf and audit outboxes still deliver), looks for the
    newer build and reloads into it by itself (`swUpdate · requireNewerBuild`, any time — nothing
    can be in progress on a read-only view), and only when none arrives does one row stand,
    «Neuere App-Version nötig» + «Aktualisieren». What the old gate skipped is not reported as
    «beschädigte Einträge»: it is newer, not broken. A build from before 30.10.2026 does not know
    the code: it reads the 409 as a revision conflict, merges and is refused up to four times,
    keeps the save dirty with the sync lamp on error, and tries again on its backoff (at most once
    a minute) until it is updated — nothing it sends lands.
  A Tafel page is ONE object but merges **atom by atom** (`lib/boardFormMerge`: a cell, a line,
  a field), the later edit (`t`, server clock) winning a true clash and writing a Verlauf row.
  The Checklisten merge **per tick** (`mergeWorkspace · mergeChecklists`, 05.11.2026): two
  devices ticking different items of one list both keep their tick (it was per list, and one
  was lost). A problem's Tendenz sits beside the ticks (`trends`, merged per item too), so an
  un-tick and a concurrent Tendenz on the same item both stand. The Tafel's problems are
  derived from both, never copied (`lib/problemLink`) – so they need no merge of their own.
- **IDs are prefixed timestamps, not UUIDs** – `newId(prefix)` from `src/lib/ids.ts`
  (`<prefix><ms>-<seq><rand>`) for EVERY record the app mints and syncs — Verlauf rows
  included (`newRowId(tag?)`), Mittel events, patch rows, Gäste, Pendenzen. A per-device
  counter is not enough: one login on three tablets (Übung 23.09.2026) had each counter at
  0, and the journal's idempotency-by-id silently dropped the second device's row. Ids
  already stored keep their old shape (never rewrite them); a reader that needs to know
  what wrote a row reads the tag (`isPlayerRowId`), never a parsed timestamp. Deliberately
  DERIVED ids (`ght-<markerId>`, `vp-…`, `azal-`/`azcl-`, their `…-nf`) stay deterministic — two
  devices must mint the same one ([Observed facts get derived ids](#observed-facts-get-derived-ids)).
  Offline-friendly, no DB roundtrip; `crypto.randomUUID()` is a lint error.
- **Incident records are append-only where it matters.** Verlauf is the human operational journal
  plus selected meaningful system events; audit/events record committed domain actions. Don't add
  mutate/delete shortcuts for production records; lifecycle changes (reminders, media transcripts,
  corrections) are *new appended events* with state derived from them. **A row carries what was
  said, not a pointer to it** (reversed 11.08.): a Notiz, a Fläche's name, a Druckmeldung print
  their actual text/value, because the Rapport is read on paper where nothing can be clicked. The
  row is also the ONE string the Verlauf, the Rapport and the hash chain all read – so a re-shown
  reminder carries its bare text alongside (`reminder.text`) rather than the row being re-parsed.
  What reaches the Verlauf: [`verlauf-coverage.md`](verlauf-coverage.md).
- **The server observes; devices never write observations** – a fact about the outside world
  (vehicle presence, weather, Divera alarms) is recorded once by the scheduler
  ([`ARCHITECTURE.md`](ARCHITECTURE.md#the-server-observes-devices-never-write-observations)).
  What the devices still observe gets a derived id (below).

## The difference instead of the blob (25.12.2026)

One edit changes a few hundred bytes. The blob it changes is ~100 KB (~38 KB gzipped) on the
busiest Einsatz on record. It travelled whole with every save, and every device that follows
downloaded all of it again. Now both directions carry what changed, when they can.

**The rule: a difference is only another spelling of the same blob, and nobody trusts it.** It
travels with a check of the WHOLE blob it must lead to. On any doubt the whole blob travels, as
before. So the merge, the cache, «gespeichert», the revisions and the conflict know nothing of
it: the transport (`lib/api/workspace`) hands the engine the blob a download gives, to the letter.

| | Holds | On a doubt |
|---|---|---|
| **The device** | the last blob the server had, with its revision: in the memory of the transport for one Einsatz (`lastCopy`), and after a reload the ancestor of the cache entry (`entry.base` at `baseRev`) | the changes do not fit, or do not lead to the check → it asks once more, without `have`, and gets the blob. A save that is refused in this form → the same save again, whole |
| **The server** | the blob in the database, and in memory what each of the last 32 revisions changed (`app/workspace_changes`, at most 64 KB per answer, 8 Einsätze) | one revision not on record → the blob. A save whose changes do not lead to its check → 422 `workspace_changes_mismatch`, nothing stored |

- **The read.** `GET …/workspace` takes `have=<rev>`, the revision of the copy the device holds
  (`-1`: none), on the follow, on opening and on the read before a merge. When everything since is
  on record the answer has `changes` (one list of steps per revision) and `check`, and no
  `workspace`. Else it has the `workspace`, and `changes: null`. `have` is not `since`: it says
  what the device can start from, not what it has shown, and it changes nothing about the 304, the
  wait or `writer`.
- **The save.** An editor's full save goes `PUT …/workspace/changes`: the steps from the blob at
  `base_rev`, the check of the blob the device holds, and `edited_at`, `save` and the writer id as
  before. The server rebuilds the blob from the stored one, under the row lock, and compares. From
  there it is the full PUT: one function (`api/incidents · _save_whole`) with the same body, so
  the conditional UPDATE, the 409, the closed Einsatz, the older build, the validation and the
  audit are the same. The slices and the teardown beacons are as they were.
- **When a save goes whole:** the server did not answer `have` in this page (an older server); the
  copy at `base_rev` is not known; the changes are more than half of the blob or more than 300
  steps (`MAX_STEPS`: every step copies a list under the row lock); or the changes were refused
  with 400, 404, 405, 422 or 500 – then at once, and for the saves that follow until the next read
  says that the server takes changes. ⚠️ Every other refusal (401, 403, 409, 503, no answer)
  is the answer to the SAVE and goes to the engine. Sent again whole, it would be a second save.
  ⚠️ And the second request is made only while the engine's own session lives: after a change of
  person it would go out in the next person's name.
- **The save id covers both forms.** When the changes landed and their answer was lost, `next_save`
  names that save. The whole blob sent after a refusal carries the same id, and at most one of the
  two can land: both are conditional on `base_rev`.
- ⚠️ **The check comes from the blob that this very read loaded**, never from the record. A record
  can be wrong without harm: after a restore or the demo reset a revision number comes a second
  time with other content; an in-place change in the page's memory spoils the copy. Both end in
  another check, and the device downloads the blob.
- **The check** is CRC-32 and length of the blob's text, with the keys in JSONB's order (shorter
  first, then bytewise). Both sides must write that text alike: `workspace_changes · text_of` and
  `lib/api/workspaceChanges · storedText`, held together by
  `backend/tests/fixtures/workspace_changes.json`. What they would write differently (a key order
  outside the BMP, a number from 1e21 up) costs a download, never an entry.
- **A text with a zero byte or half an emoji** is stored without the character
  (`app/storable_body`, on every UTF-8 JSON body of the Einsatz, journal, event and poster routes, and in
  the title of a filed offline original). The
  check of the changes covers the text as the device has it, so that save goes whole. The device
  keeps its own text until it reads the server's. ⚠️ If it edits the same field again before that,
  and another device saved in between, the merge reports a divergence that nobody made (its own
  newer text wins, as always).
- **A path that writes the blob** calls `workspace_changes.record_after_commit` beside the wake. A
  path that does not (the admin import, the demo reset) is correct, and its followers download.
- **After a restart of the server** its record is empty: a device that is behind downloads once,
  and a device that is not behind downloads nothing (`changes: []` needs no record).
- **An older build** on either side is not affected: an older app does not send `have` and gets the
  answer it knows; an older server ignores `have`, sends the blob, and is never sent changes.

Guarded by `lib/api/workspaceChanges.twoDevice.test.ts` (two devices, offline and back, a reload, a
lost answer, a restart, a restore, a switch of the Einsatz, an older server, a rollback),
`lib/api/workspaceChanges.test.ts` (any edit of any blob) and
`backend/tests/test_workspace_changes.py` (the same on Postgres, over any run of saves; the same
saves in both forms give the same blob and the same audit). By hand, after a change of the
transport: the simulator with `SIM_CHANGES=1` ([`sim/README.md`](../sim/README.md)).

## What a merge decides, case by case

A merge runs on one device: the one whose save the server refused because another save came
first (409), or the one that opens an Einsatz with work it has not sent. It works on three
states: the last one both sides knew (the ancestor), its own, and the server's. «The merging
device» below is that device. Its save reaches the server after the other one's, so «the merging
device keeps its own» means: the save that arrives later wins, whenever the edit itself was made.

The sync test harness found cases 1 to 9 ([`sim/MODEL.md`](../sim/MODEL.md), section 4). This
page did not decide them; the code did. They stand here as the code behaves on 24.12.2026, and
writing them down changed no behaviour. Cases 10 and 11 were defects of the engine, decided on
that day.

1. **The same id is new on both devices.** With no ancestor, the record of the merging device
   stands whole (`mergeById`), also for a kind that merges finer otherwise (a Trupp, a map
   object): the finer merge needs an ancestor. A random id (`newId`) does not collide, so this
   needs an id that the app derives: a Spur (`ght-<markerId>`). A value under a key that is new
   on both sides (the Anwesenheit of one person, a Checkliste tick, a setting) is the merging
   device's too (`mergeRecord`); two Anwesenheit entries that differ get a Verlauf row. One
   exception: a row of the Rapport's Zeiten that both devices added merges time by time
   (`mergeReportMeta`).
2. ⚠️ **A plain record that both devices changed: the whole record of the merging device
   stands.** The change of the other device is gone, with no Verlauf row and no notice, also
   when the two changed different fields. It needs two edits of one record between two syncs.
   The plain collections are the `MERGE_POLICY` rows `byId`. In two of them a record has more
   than one field that the app edits, so there the rule can take a change away:
   - **Rapport-Beilagen** (`attachments`): the Bildlegende, and the link to the uploaded picture.
     The row starts with an address on its own device and gets the server's address when the
     upload lands. So a Bildlegende that a second device writes while that upload is under way
     meets a changed row: the row of the merging device stands, and either the Bildlegende or the
     link to the picture is gone.
   - **Zeitplan columns** (`bands`): the name against from and to.

   A stored map view (`cameraViews`) has one such field, its name, and a Spur (`trails`) has one,
   the stamp of «Spur löschen»: two devices cannot change different fields of those.

   Two more rows of the policy are plain, but an edit never reaches this rule there. The Material
   list (`mittel`) holds events that are added and never edited. Each event carries the whole
   line, and the line on screen is its latest event by time (`lib/mittel · deriveCurrentMittel`).
   So of two devices that change one line, the later change is the line, the earlier one stays in
   the list, and each has its Verlauf row. The blob's `timeline` is the frozen copy of the Verlauf
   rows from before the journal: today's Verlauf rows are journal rows and do not pass this merge.

   Most other collections merge finer: a map or Plan object by fact, a Trupp by field, a Tafel
   page by cell, a Checkliste by tick, a Zeitplan shift, a vehicle's row and an Anwesenheit entry
   by field, the Rapport's Zeiten by time. Two have a rule of their own. A signature of the
   Rapport (`reportSignatures`) is added and never deleted; its one edit is the void, and of two
   voids the earlier one stands. A bound plan (`planBindings`) keeps the binding of the ancestor,
   or with no ancestor the server's one: only the correction of its position merges, and floors
   that are missing are filled in (`lib/incidentPlanBindings`).
3. **A single value that both devices changed: the merging device keeps its own** (`pick3`, and
   per key in `mergeRecord`), with no notice. One value each: the «Einsatzdaten geprüft» stamp,
   the picked Einsatzobjekt, a setting, the scale of a plan, a field of the Rapport. ⚠️ The
   Gebäude is one value too (`building`: its outline, its storeys and their names): two devices
   that change different parts of it end with the Gebäude of the merging device.
4. **One device edits a record; the other deletes it and makes it again under the same id.** Ids
   are compared by presence. The id is there on both sides, so no delete is seen: the record
   counts as changed on both sides and merges by the rule of its kind. A delete that ↶ took back
   before the sync is this case.
5. **Order.** A merged list keeps the server's order for each record that the server holds. The
   records that are new on the merging device follow, in its order (`mergeById`). The paint order
   of the map and Plan objects is the order of their list, so a change of that order made on the
   merging device since the last sync does not survive that merge, whether or not the other
   device moved a record. Where an order must survive, it is a field of the record and merges
   like one: the place of a Trupp on the board (`order`), of a line on a Tafel page (`ord`).
6. **A record of a kind that this build does not draw (a passenger), removed on one device and
   changed on the other: the delete wins**, as for every record. The device that removed it knew
   the kind. Without a removal a passenger is carried along untouched.
7. **A Tafel cell that both devices changed with the same time stamp: the merging device keeps
   its own**, and the clash gets its Verlauf row like every Tafel clash
   (`boardFormMerge · mergeFormData`). A cell with no stamp counts as the older one. An entry
   that both devices moved in the same moment takes the lower order key on each device, with no
   row: a move loses nothing that was written.
8. **A Trupp removed on one device and edited on the other.** «Entfernen» is a stamp on the
   record (`removedAt`), not a delete, so the Trupp merges field by field (`mergeTrupp`): the
   removal stands, and the edit of the other device stands in the record (on the Rapport, and on
   the card when «Entfernte Trupps» brings it back). The Verlauf gets the row of a Trupp changed
   on two devices when the other device changed more than the mark of the filed crew
   (`crewFiled`): the app sets that mark, no person does, so it is no clash (`humanTrupp`). The
   removal does not stand when the merged Trupp is inside in a run, or in a Notfall, that the
   removing device never saw (`removedUnseen`): the card comes back. A Trupp record that is
   missing from the list of one side would be a delete like any other and would win; no surface
   of the app deletes a Trupp record.
9. **A field that holds a list or an object is one fact.** In a record that merges field by
   field, two devices that each change the crew of one Trupp end with the crew of the merging
   device (and the Verlauf row of a Trupp clash), not with both crews joined. The exceptions are
   named where they are made: a Trupp's readings and its filed crew (joined), its time fields
   (the later one), its lowest pressure (the lower one) and its lifecycle (one unit, `runOwner`);
   the readings of a Messpunkt (joined); the Rapport's ticked forms (per form).
10. **A change taken back after a save with no answer stays taken back** (24.12.2026). The merge
    compares states, not writes: a device that changes a value and changes it back, or makes a
    record and deletes it, holds the ancestor's state again and has changed nothing for the merge.
    When the save in between had reached the server and only its answer was lost, the server's
    copy counted as another device's change and won: the ↶ or the delete was undone. In the same
    way a record of that save that another device had deleted since came back.
    Now the server says which save landed:
    - Each save carries an id (`save` in its body, the teardown beacon too). The engine notes the id
      and the state of the save before the save leaves (`CacheEntry.unanswered`,
      `workspaceSync · noteSent`). The server keeps the id with the audit event of the save, in the
      transaction that makes the revision (`incident_service · apply_workspace_put`).
    - At the next merge the device asks for the server's copy with `?after=<its revision>`. The
      answer names the save that made the revision after it (`next_save`). When that is one of the
      noted saves, its state is the ancestor (`workspaceSync · ancestorOf`): what the device did
      after that save is its own change and stands, and what another device did after it stands too.
    - Any other answer – the id of another device, `null`, no `next_save` from an older server –
      leaves the last state that both sides knew as the ancestor. A save that did not land is never
      the ancestor: against it, the merge would drop this device's unsent work.

    The values of the copy are not asked: they do not say whose save wrote them. Guarded by
    `sim/repro/lost-answer.test.ts` and `test_workspace_save_id.py`.
    ⚠️ The limit: a device keeps at most four saves for one revision, the first one and the newest
    three. When it sent five different states with no answer to any of them, and the one that landed
    is not among the four, the old rules apply to that save.
11. **A save leaves after its cache write is done** (24.12.2026). The server never holds a state
    of a device that the device's own cache does not name. The save used to leave beside its
    cache write. A page that the browser killed between the two came back with a cache older than
    the state the server had from that same device; the older state was «mine» in the merge and
    won, so an accepted write was lost. Now such a page has sent nothing: the write is lost with
    the page, as a write made a moment before the kill is, and the reopened page agrees with the
    server (`workspaceSync · cacheLanded`). ⚠️ Four limits. A cache write that fails holds no
    save back: the save leaves at once and the status says «storage», as before. A cache write
    that does not end holds the save back for two seconds (`CACHE_WAIT_MS`); then the save leaves,
    and a kill can make such a cache again. The teardown beacon cannot wait, because the page is
    going away. So a page that is hidden while a save waits for its cache write can send both,
    the beacon first. The server can accept at most one request at that revision;
    `workspaceSync.test.ts` («the page is hidden») holds the case where it accepts the beacon.
    And while the engine recovers a draft that a full storage left beside the cache (`drain`,
    `quotaRecovery`), a save waits for its cache writes with no limit, as it did before this
    rule. Guarded by `sim/repro/stale-cache.test.ts`.

## Two tabs

Two tabs of one browser on one Einsatz share its cache slot. Only the tab that holds the Einsatz's
edit lock (`lib/tabLock`, Web Locks) writes for it; the other one reads and shows, read-only. The
lock's answers reach the writers through `TabLockAnswers`, one per tab:

1. **A tab that does not hold the lock writes nothing** for that Einsatz: no cache write, no PUT, no
   beacon, no media upload and no receipt retired (`WorkspaceSync · followed`, `useMediaQueue`).
   Only a confirmed answer stops a writer, and nothing ever waits for one: until the lock has
   answered, a tab writes exactly as before. «Confirmed» means the browser names the holder: after
   a try that was not granted the tab asks `navigator.locks.query()`, and only a holder whose
   `clientId` is another document's publishes «another tab holds it». This document holds it
   itself (a lock restarted while its old request is still being released), nobody holds it any
   more, or the browser cannot say (no `query`, no `clientId`, an error) – nothing is published. A tab opening behind the holder is stopped in time
   because its first cache write is debounced (`CACHE_DEBOUNCE_MS`) and the try-acquire answers
   in milliseconds once the Einsatz is on screen.
2. **A tab that takes over starts from the cache as the holder left it.** The engine that followed
   is never written from again; the App opens the Einsatz afresh (`IncidentSelection.open` with a
   `lockLost` engine – the normal open: slot, then server), and the view stays read-only until it
   is in place, and then sends a draft the holder left unsent without waiting for an edit
   (`WorkspaceSync.pushOwed`: the fresh open was made holding the lock, `tabLock · heldAtOpen`). A tab
   that opened behind the holder and did not take over never sends that copy. An open of another
   Einsatz already in flight goes first; «Hier bearbeiten» asks again.
3. **A tab that loses the lock stops at once**: its waiting cache write, its push and its retry
   are dropped, not flushed – the new holder reads the slot. A media flush starts no further upload.
   A held lock that the browser takes back is a loss only when the next try says another tab holds
   it: WebKit also releases the lock of a lone document it suspends (back-forward cache, an iOS
   app in the background), and then the try is granted and the tab goes on with the same engine.

Without Web Locks, a lock request that rejects, a lock that has not answered yet, or a browser that
cannot name the holder: a tab writes as if it held the lock. With one tab nothing here changes anything, not even a timing.

The accepted limits (owner, 27.11.2026), none of which one tab can meet: an edit still inside the
cache debounce (`CACHE_DEBOUNCE_MS`) when the lock is taken away is lost; a cache write or a PUT
already on its way at that moment can land after the new holder read the slot; a save in flight
during a handover can bring one deleted thing back once. The opening writes that park or re-home
another account's cache entry (`loadReadableEntry`, `parkForRole`) run before the lock is asked and
are not gated, and so do the writes of a tab whose lock has not answered yet: a tab that opens
behind the holder and writes before its lock answered (the first cache write fires 300 ms after the
server answered the open, and the lock is asked only once the Einsatz is on screen – a slow first
render or the previous Einsatz's last PUT can take longer; a closed Einsatz's mount flush of a
stale draft goes at once), a page-hide, or an open cancelled before it became the active Einsatz.
The tab that lost the lock stops only once the browser has answered its `query()`, so it writes a
little longer when that is slow. A capture the operator started before the loss is still enqueued: dropping it would lose the picture, and the holder picks it up from the shared queue.

## Live but never synced: the Präsentationsmodus (05.11.2026)

A presentation is a way of LOOKING at the Einsatz together, so it has none of the machinery above:
no synced field, no `MERGE_POLICY` row, no IndexedDB, no outbox – offline it is simply not there.
Whether one runs rides the workspace follow: every workspace read, the 304 included, carries
`X-Presentation` (the id or `none`), the poll sends the marker it holds (`presentation=`, answered
at once when wrong), and a start or an end wakes the parked polls – like the lifecycle headers
(`X-Incident-Open`). Only while that marker names one does a device run a third long poll
(`live_wait` topic `presentation`), so an Einsatz nobody presents costs no request. It is held in
the server's memory, and the record gets exactly two server rows, «Präsentation gestartet /
beendet». The rules: [`presentation.md`](presentation.md).

## Live but never synced: which device moved it

The Karte shows for a few seconds what another device just changed: the symbol glides, a trail and
the device's name stay. Two things carry that, and neither is synced data:

- **The name** is a label on the save (`device` in the PUT body). The server keeps it per revision
  in memory (`live_wait` · `record_device_after_commit`), and a read that says which revision it
  holds gets `devices`, the names in between. One unknown save in the range, and the field is left
  out. The blob, the snapshots and the events never hold it; an older app or server shows no name.
- **The glide and the wait** are drawn over a store that holds the merged state already
  (`lib/remoteChanges`, told by `applyWorkspace` after it has written). While an Eintrag is written,
  only the marker stands at its old place: a save, an export or a tap in that time uses the new one.
  A Trupp, and a symbol a Trupp is docked to, never waits and never glides.

## Review regression contracts (02.10.2026)

- Journal lifecycle boundaries and the `sys` id namespace belong to the server. Neither a
  client row nor a patch targeting a system row may create, retract or edit them; the client
  alarm clock ignores ordinary journal rows carrying lifecycle-looking metadata.
- While a conflict PUT is pending, the operator still edits the view last shown. Each such edit
  is rebased onto the union in the dirty draft. A handover flushes pending cache writes before
  the new account opens a slot. Disposal also flushes the draft, even if the PUT never answers.
  A failed PUT hands the union back to the active view so the next edit includes remote additions.
- An open interrupted during a cache read, parking write or server GET is cancelled. The incoming
  account opens its own workspace and parks its predecessor's draft. Only the active selection
  can deliver a GET result, act on its 401 or adopt an unread slot.
- If a dirty cache write runs out of space and map-tile eviction finishes after the editor
  retires, the retry writes to one recovery slot per Einsatz and author. Another tab can keep
  editing the main slot while eviction runs. On the author's next open, recovery reads the latest
  same-author main or parked copy and merges it into the view. This happens before the UI takes
  the edit lock, so opening leaves both copies on disk. The recovering editor saves changes in
  the author’s recovery slot, including the peer snapshot it saw so deliberate deletions survive.
  Independently recovered edits merge there before upload. A server acknowledgement (or durable
  refusal park) reconciles the still-current peer copy and clears only the recovery receipt it
  settled. Wider-role edits must first be parked for export. An unreadable slot or refused import
  lock keeps the source on disk for a later open. A denied session cannot read it.
- Re-sending parked workspace saves first commits their replacement cache entry with transfer
  markers for crash-safe retry. Each cleanup write checks the session again when it finishes.
  A handover during cleanup leaves those markers in the author's cache for the next session.
- Blob data never falls back to JSON storage. Failed local media persistence retains bytes in
  memory and reports storage failure. Pending uploads retry by themselves, one attempt per item
  per pause (5 s doubling, capped at 5 min, with jitter). «No answer at all» (offline, timeout)
  leaves the attempt count alone and counts a stored miss instead: the pause still doubles, the
  item never ends `failed`, and any server answer ends the run of misses. When the server is
  reachable again (`online`, or `connectivity · onReachable`) every waiting capture is due at
  once, through the same flush lane (after `onReachable` at most once a minute per capture:
  an upload that keeps failing while other requests answer would otherwise re-send its Blob per
  poll; a signal inside that minute gets its try when the minute is over, unless the stored pause
  ends first – one such held try per signal, which arms no further one: taken as a new signal it
  would let two waiting captures hand each other a try a minute for ever on a dead link). A backend that is down (502/503/504, e.g. a deploy) grows the pause but never ends `failed` – retries are safe, see `upload_id` below. Any other HTTP
  error counts, and exhausted uploads wait for explicit retry. Rendering the queue must never
  trigger an upload loop.
- Every attempt of one capture sends the same `upload_id` (the queue entry's `rev`, minted by
  the direct upload); the server returns the file it already stored for that id, so a retry
  after a lost response does not store a second copy.
- Journal documents use the same IndexedDB media queue as photos. The local device can
  download the queued file while offline. The journal records its server URL once upload succeeds.
  New captures carry the journal account key. After a session refusal they wait for that
  account to sign in again. A regular login can recover older captures without an owner.
- **A capture's bytes are stored once, under their own key** (`mediaQueue · bytesKey`); the queue array
  holds only what is known of them. Never write a Blob that was read from IndexedDB back into it: WebKit
  keeps stored Blobs as numbered files and renumbers them with every write, so the older reference then
  gives nothing, or another capture's picture (iPhone, iPad and Mac, web app too).
- An upload that landed leaves a stored **receipt** in the media queue (server URL instead of the
  bytes) until the Verlauf link it enriches is acknowledged; a reload replays it, and a row
  already carrying the URL is not patched twice (`mediaQueue` / `useMediaQueue` headers, audit
  F06 25.10.2026). A receipt keeps the badge amber; it is not counted as a pending capture.
  A Rapport-Beilage's receipt waits for the workspace save instead (`sync.hasUnsynced`), and a
  receipt for a retracted row links nothing and retires once the Verlauf is synced.

## Adversarial audit contracts (25.10.2026)

- **No quiet monitoring stop.** Only `kind: 'einfach'` exempts a Trupp from the contact clock —
  absent and unknown words stay monitored on the board (`isAtemschutzTrupp`) and in the push sweep.
  The server refuses an unknown `kind`/`status`, a non-text crew list and a second Trupp under
  one id on a NEW or changed row; an unchanged stored row still rides (`alarm_validation`), on the
  slice route as on the full PUT, so one old record cannot lock a tablet out of its saves.
- **A Trupp's lifecycle merges as ONE fact** (22.12.2026, `mergeWorkspace · runOwner`): when two
  devices moved it without each other, status, stamps and clock come from one of them. Inside beats
  outside, whatever the times say – except a «Raus» on the same run, later than the other side's
  last move. Sent back in on both, it is one run from the later entry on, with the pressures read
  since. A removal does not take away a crew inside in a run, or in a Notfall, the remover never saw.
  `mergeTruppLifecycle.test` runs every pair of moves the board offers; a new move joins its table.
- **The load gate repairs what the server would now refuse** (`sanitizeWorkspace`, counted): an
  unknown kind is removed, an unknown status becomes the phase its stamps say, broken crew entries
  go (the crew and its clocks stay), and two different Trupps under one id are split — the second
  gets the derived id `<id>~2`, so every device converges on the same one.
- **A conflict that spans records is shown, never resolved by a Map.** A person in two active
  Trupps after a merge is a banner on the board with an explicit choice
  ([`atemschutz-board.md`](atemschutz-board.md#the-trupp-form-and-its-questions)).

## A closed Einsatz

⚠️ **A closed Einsatz keeps its RECORD, not its operation, and every device hears the close**
(25.09.2026, staging N3: two devices ran a closed Einsatz for minutes and wrote a Kontakt and
two «Überfällig» rows into it). Server (`incident_service · incident_closed`): once `is_open` is
false, a live write MADE AFTER THE CLOSE is 409 `{code: 'incident_closed', closed_at}` — judged
by when it happened (rows `at`, events `occurred_at`, saves `edited_at`, all on the
server-aligned clock, +120 s tolerance; no stamp ⇒ by arrival), never by when it arrived: a
Kontakt from before the close is a true fact and prints as a Nachtrag. Live = events outside
the record vocabulary (`EL_EVENT_PREFIXES`), Verlauf rows of kind `team`/`symbol`/`layer`/
`vehicle` without a `conflict` payload, the trupps slice, and a full save that changes a key
outside `RECORD_WORKSPACE_KEYS` and `VIEW_WORKSPACE_KEYS` (the revision check runs FIRST, and an
entry the server already holds is the idempotent success, not a refusal). The record slice,
record events, Meldungen/patch rows, `PATCH`, media and «Wieder öffnen» are untouched. Every
workspace read — the 304 too — carries `X-Incident-Open`/`X-Incident-Closed-At`; a lifecycle
`PATCH` and the auto-archive sweep wake the parked followers, and a poll carrying `open=` that
no longer matches is answered at once. Client (`lib/incidentClosed`): the poll header, a
refusal and the list watch (a suspicion, verified) all `reportIncidentClosed`; App flips the
meta IN PLACE (`closedMetaFor`, never for the Einsatz this device is closing, never a jump
elsewhere), and `IncidentWorkspace` derives `readOnly` from `isIncidentRunning` live, so the
alarm, the GPS pass, the presence log, the weather stamp and the Wiedervorlagen stop, with one
Meldeleiste row («… auf einem anderen Gerät abgeschlossen (hh:mm)»). The closing device drains
its Verlauf and audit outboxes before the archive `PATCH`. The outboxes keep DELIVERING on a
closed view (`outboxReadOnly`), and a refused write is parked — journal `refused`, audit
`closed` (apart from the role bucket `refused`), the workspace's `::__refused__` slots, whose
record part is re-saved at once through the record route and whose ancestor goes straight
back on screen. Each new workspace refusal gets its own slot under its author’s key. Export and replay are limited to
the author who is still signed in. A slice session keeps the author's wider or unstamped
drafts in the role's export until a full editor session can replay them. Older aggregate and timestamp slots are read by owner stamp;
unattributable entries stay on disk. A failed slot read leaves recovery pending, and cleanup
removes only drafts durably transferred to their author's workspace.
«Einträge sichern» exports parked entries. The lamp stays amber until the browser starts the download
or the native share sheet confirms the handoff. Cancelling the sheet or failing to share leaves the warning in place.
A correction of a Verlauf entry that was still open at the close was never saved, so nothing is parked: its
text stays on the device to copy, until «Erledigt» (`lib/keptCorrections`), and no reopen sends it.
The device resends parked entries when the Einsatz reopens. A plain 409 on the workspace is still
the revision conflict: test the code first. «Wieder öffnen» elsewhere comes back the same way
(`X-Incident-Open: 1`, the same wake, the list watch, `reopenedMetaFor`) on EVERY device that
shows the Einsatz closed, however it came to (a close signal, its own close, «Alle Einsätze» —
forceReadOnly goes too), with its own row naming the reopen row's time. The live poll claims
`open=` from the server's last `X-Incident-Open`, never only from the view, and a held poll that
answers at once with nothing new eases off — a closed view must never spin (it did, 3.4/s). «Anhängen» is never offered onto a closed Einsatz.
**«Wieder öffnen» on the Einsatz on screen flips it live in place** (27.10.2026, sweep #6): the PATCH's
answer is the new meta, the live-followed workspace stays mounted — the same flip a reopen
elsewhere makes (`lib/useIncidentLifecycle` · reopenNow). It used to refetch the Einsatz twice
and remount, serially (3.2 s against 0.5 s for the PATCH at 300 ms latency and a 4× slower CPU).
**«Wieder öffnen» needs the server — there is no offline reopen** (05.10.2026, asked for after an
Übung in airplane mode). The reopen boundary row is server-owned (`sys` namespace, review
contract above), and the crews' restart rows derive their ids from it — so an Einsatz reopened
offline would count its crews from another moment on every device. (A device that hears «running»
before that row, or loses its network in between, counts from the moment it saw the reopen:
`useReopenClocks`; the alarm never pauses for the row.) Offline the doors stay
(useOnline is a hint) but say so: «Braucht Netz» over the closed Einsatz's buttons in its card, one
line over «Alle Einsätze», and an unreachable server answers with `reactivateNeedsServer`, not
a raw network error. An offline reopen would need a client-stamped reopen time and a
precondition on the close it saw (`last_closed_at`, so a later close elsewhere wins), the reopen sent BEFORE any outbox on reconnect, and closed
signals for that Einsatz ignored until then — a design, not a patch.
After the close the RAPPORT is read-only too (owner, 12.11.2026; until then it stayed editable and
its changes printed as Nachträge): the keeper only SIGNS it (`canSignRapport` – the signature, the
Einsatzleiter it names, «Rapport erstellt», a print job; `reportSignatures` is a record key), and
a change that arrives anyway – an offline device's – makes a signature «ungültig», never refused
([`rapport.md`](rapport.md) · Unterschriften). The Tafel, Karte, Anwesenheit/Mittel/Checklisten
and the Rapport all open again with «Wieder öffnen»; the server still takes record writes after
the close (the line is the client's). Every row the server accepts on a closed Einsatz is stamped
`receivedAfterClose` and prints as a Nachtrag whatever its time — except a row the Abschluss
itself wrote between the confirm and the close (`atClose`, set by `useAbschluss · markClosing`;
honoured up to 120 s past the close, `verlauf · isNachtrag`). A reopen clears
`report_done_at` (a running Einsatz is not «Rapport fertig»), keeps `closed_at` (the first
Einsatzende, which marks the Nachträge — so the Einsatzuhr ignores it while the Einsatz runs),
and writes its boundary row with `lifecycle: 'reopened'`; every crew still inside restarts its
contact clock at that row's `at`, one `azro-<row>-<Trupp>` row each, and the alarm never
waits for the row – only its Verlauf line does (`lib/reopenClocks`, `useReopenClocks`); the alarm that restart ends names the reopen
(`contactRestartedAt`), never a Funkkontakt — read off the Trupp the alarm engine EVALUATED
(`logAlarmCleared(id, turnus, seen)`), not the parent's state, which gets the restart one effect
later, so every tablet writes the same reason under the one derived id — and the pressure estimate skips the closed
interval (`pausedFrom` → `contactRestartedAt`, `atemschutz · estimatePressure`). The Atemschutz-Link of a closed Einsatz says «diese
Tafel zeigt nur noch an» and follows once a minute (`pollBackoff · minDelayMs`): a link
session on a closed Einsatz is answered 409 `incident_closed` + `X-Incident-Open: 0` on the
Einsatz's own routes (before any key check — every close, the second too), and a link page
refused 403 on its workspace/Verlauf/events freezes read-only (`api · LINK_REFUSED_EVENT`). A
per-Einsatz Atemschutz link RELOADED while closed gets the same 409 from the exchange (no cookie;
the alarm link's (src, ref) exchange keeps its one 404) and shows «Einsatz abgeschlossen», asking
again once a minute so a reopen opens the board by itself (`link/LinkApp · ClosedCard`). The
link KEY is not revoked by a close, on purpose: the QR panel shows it standing and a reopen
revives it. A close and a reopen are written in one place, `models · Incident.close` / `.reopen` (22.12.2026):
a closing `status` closes like the button – archived, stamped, with its Verlauf row and its copy in
the Ablage – and an active one opens again what a status closed. `closed_at` is the FIRST close, or
FireHub's reported end on a running Einsatz (Nachträge only); `last_closed_at` is stamped on
every close and is the Einsatzende the clock, the Rapport and the Anwesenheit ends default to
(`api/incidents · closeTimeOf`); the PDF prints the Nachtrag mark under the row's time. A
closed Tafel alarms nothing (no badge, no red; «Stand beim Abschluss»), the lifecycle row
expires after two minutes and never covers the Rapport.

## Observed facts get derived ids

- ⚠️ **What every device OBSERVES is recorded under a DERIVED id, once** (24.09.2026). One
  login is routinely open on three devices, and each runs the same engines — the Atemschutz
  alarm clock (the one observation still on the devices: it is about the device's own Tafel,
  not the outside world). A row or event such an engine writes must carry an id every device
  computes identically from the fact itself, so the server's idempotency keeps one: Verlauf
  rows `azal-`/`azcl-<trupp>-<turnus>` (alarm) and `azal-`/`azcl-<trupp>-<turnus>-nf` (the
  deadline that passed under a Notfall), built in one place (`lib/atemschutzAlarmRows`), and the
  audit event beside an observed row `observedEventId(rowId, actor)` with a payload free of anything device-local. The server's
  own observers derive theirs the same way (`vps-<n>-<zone>-gps-<device>`, `wx:<incident>:<observed_at>`,
  `wxd-<observed_at>`), so a restart or a second worker converges.
  Audit ids are ACTOR-scoped (the server binds a `client_id` to its author; two accounts each
  observed it). The server treats a same-id, same-author, same-op, same-payload event with a
  different `occurred_at` as the duplicate (the first observation's time is kept) — a
  different payload under one id stays a 409. A hand-performed act keeps a fresh `newId`.
