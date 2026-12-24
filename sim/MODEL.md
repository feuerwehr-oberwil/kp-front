# MODEL – the rules of `docs/sync-and-offline.md`, and the reference model

The rules are read from the doc alone, not from the merge code (`src/lib/mergeWorkspace.ts`)
or the engine (`src/lib/api/workspaceSync.ts`): a rule here is a claim of the doc, and the harness
tests the code against it. Source: `docs/sync-and-offline.md` at commit 666b6fa5d. «L» = line in
that file at that commit. The reference model is `sim/model.ts`.

Scope marks: **A** = checked by the merge properties (`sim/merge.prop.test.ts`), **B** = checked
by the engine simulator (`sim/engine.sim.test.ts`), **–** = stated here, not checked by this
harness (UI, server, media, Verlauf outbox, two tabs, roles; see «What the fakes do not cover» in
`sim/README.md`).

## 1. Stated rules

| # | L | Rule (short) | Scope |
|---|---|---|---|
| R1 | 60–62 | «Saved» means every operational queue is acknowledged. | B (workspace queue only) |
| R2 | 62 | A failed IndexedDB write must never claim local durability. | – (no storage fault in the fakes) |
| R3 | 63–65 | A failed IndexedDB READ is not a miss: a hydrate never writes over a slot it could not read. | – |
| R4 | 45–47 | With `storedFirst`, the open's own workspace request is not applied: a clean copy adopts the server state through the live follow, a dirty copy pushes, meets the 409 and three-way merges. | – (the simulator opens no engine with `storedFirst`) |
| R5 | 53–59 | A late save response from an ended session leaves the next operator's pending edits intact. | – (one account per client) |
| R6 | 94–102 | A save that changed only the Trupps travels as the trupp slice; same conditional UPDATE, 409 and merge; the result is the same blob. | B (fake server implements both routes) |
| R7 | 103–121 | A slice session owns its slice, never the blob. | – (editor sessions only) |
| R8 | 143–157 | The live follow never hands a device back its own save; another device's change is never held back. | B (the second half: convergence) |
| R9 | 164–172 | A pull is never saved back. | – (no check of its own: the simulator counts the states that the follow adopts, not the saves that follow one) |
| R10 | 173–184 | A pull merges into a queued signature or Beilage; it does not write over it. | – (React layer) |
| R11 | 185–187 | Cross-domain concurrent edits must merge. | A, B |
| R12 | 187–189 | Mergeable collections merge three-way by `id`. | A, B |
| R13 | 188, 194–195 | Delete beats concurrent edit, silently. No deleted item returns. | A, B |
| R14 | 188–189 | Server-then-local order. | A |
| R15 | 189–194 | A map or Plan object both sides changed merges body by body and field by field; a fact both changed keeps the change transmitted later (the device that merges keeps its own) and writes one Verlauf row. | A, B |
| R16 | 195–198 | Every synced field has a `MERGE_POLICY` row; a field without one fails `tsc`. | A (each key of the output is a key of the policy map) |
| R17 | 198–199 | `Person`/roster is the exception: carries `updatedAt`, pulled, not merged. | A (filter, listed) |
| R18 | 205–210 | A board object of a kind a build does not draw is a passenger, never dropped; every merge and save carries it along. | A (the simulator makes symbol objects only) |
| R19 | 216–240 | A build older than the blob writes nothing to it: the server refuses (409 `workspace_older_build`), the client never merges or re-sends it, parks the save. | – (one build in the simulator) |
| R20 | 241–242 | A Tafel page merges atom by atom; the later edit (`t`, server clock) wins a true clash and writes a Verlauf row. | A |
| R21 | 243–247 | Checklisten merge per tick; `trends` merge per item; an un-tick and a concurrent Tendenz on the same item both stand. | A |
| R22 | 248–257 | IDs are prefixed timestamps (`newId`), unique per device; ids already stored are never rewritten. Derived ids are deterministic. | B (the ID source is replaced; no id of an input changes in a merge: A) |
| R23 | 258–266 | Incident records are append-only where it matters. | – (Verlauf outbox not simulated) |
| R24 | 278–299 | Two tabs: a tab that does not hold the lock writes nothing. | – (no Web Locks in the simulator: «a tab writes as if it held the lock», L301) |
| R25 | 334–337 | While a conflict PUT is pending, each edit is rebased onto the union in the dirty draft. Disposal flushes the draft, even if the PUT never answers. A failed PUT hands the union back to the active view. | B |
| R26 | 338–340 | An open interrupted during a cache read, parking write or server GET is cancelled; only the active selection can deliver a GET result. | – |
| R27 | 384–389 | A Trupp's lifecycle merges as ONE fact; inside beats outside, except a «Raus» on the same run later than the other side's last move. A removal does not take away a crew inside in a run the remover never saw. | A (exception to R13, by rule) |
| R28 | 390–393 | The load gate splits two Trupps under one id (`<id>~2`), so every device converges on the same one. | – (load gate) |
| R29 | 394–396 | A conflict that spans records is shown, never resolved by a Map. | – |
| R30 | 400–412 | A closed Einsatz refuses live writes made after the close (409 `incident_closed`); a plain 409 is still the revision conflict. | – (the fake server keeps the Einsatz open) |
| R31 | 490–503 | What every device observes is recorded under a derived id, once. | – (Verlauf/audit) |

## 2. What the docs claim about a merge (the properties of Level A)

- P1 **Idempotence.** `merge(a, x, x) = x` for the synced keys: two equal sides have no conflict
  (R12). `merge(a, a, a) = a`. A merge with itself changes nothing.
- P2 **One-sided change.** `merge(a, a, t) = t` and `merge(a, m, a) = m` on the synced keys: with
  one side unchanged nothing is concurrent, so the changed side stands whole (R11, R12).
- P3 **No deleted item returns.** An id in the ancestor that one side removed is not in the
  result (R13), except a Trupp under R27.
- P4 **No write is lost without a rule.** A record added on one side only is in the result. A
  field changed on one side only keeps that change, unless the other side deleted the record
  (R13) or a named rule (R15 later-wins, R20, R21, R27) replaces it.
- P5 **Order.** Records from the server come first in the server's order; local-only records
  follow in local order (R14).
- P6 **Independence (order of merges).** The docs claim independence for *different domains*
  (R11) and for *different ids / different facts* (R12, R15, R21): when device X and device Y
  changed disjoint records, X-then-Y and Y-then-X give the same set of records. For the same
  fact the docs claim the opposite (later-transmitted wins): no commutativity is claimed there.
- P7 **Passengers.** A board object of an unknown kind on either side is in the result,
  untouched (R18); removed only when one side removed it (R13 applies to passengers as to any
  record – see D6).
- P8 **Closed output.** Each top-level key of the result has a policy row (R16); each id of the
  result is an id of an input (R22: no id is rewritten or minted by a merge – except what a
  named rule mints, for example a conflict Verlauf row, which is not in the workspace blob).

## 3. What the docs claim about the engine (the checks of Level B)

After a quiet period (all clients online, all queues empty):

- a. each replica (view, engine memory, cache slot) and the server hold the same synced state;
- b. each write the server accepted is present, or replaced by R13 (a delete), or by R15 (a later
  transmitted change of the same fact). A write whose answer never reached its device counts too;
- c. the state equals the model: a reference merge (`sim/model.ts` · `modelMerge`) in step with
  the events the fakes see (`sim/world.ts`, header). The accept-order model (`ServerOrderModel`:
  the writes in the order in which the server committed the saves that carried them, with
  tombstones) is compared at the end and counted, not failed: it differs where a save landed
  without its answer (D10);
- d. no queue item is stuck: no engine reports pending or error, no timer is armed that is not a
  poll;
- e. the same seed gives the same end state twice;
- f. counters: conflicts (409), merges, offline periods, retries, reloads, dropped / delayed /
  duplicated / reordered messages, server restarts, clock shifts.

«Acknowledged» = the engine received a 2xx answer for a save whose body held the write
(R1: «Saved»).

## 4. Cases the doc did not decide

For each case: what the doc says at commit 666b6fa5d, and what the model accepts. Since
24.12.2026 the doc states each of them as the code behaves (`docs/sync-and-offline.md`, «What a
merge decides, case by case»): D1 to D9 are its cases 1 to 9, D11 is case 10, D12 is case 11.

- **D1 – the same id is new on both sides.** The same id is new on both sides (not in the ancestor)
  with different content (derived ids L255–256 make that possible; a `newId` collision does
  not). Docs: silent. Model: treated as «both changed» → field by field, the merging device
  keeps its own.
- **D2 – a plain record both sides changed.** A record of a mergeable collection that is NOT a map or
  Plan object, a Trupp, a Tafel page or a Checkliste (for example a Rapport-Beilage or a
  Zeitplan column), changed on both sides in *different* fields. Docs name field-by-field only
  for map and Plan objects (L189–194). Whole record (which side?) or field by field? Model:
  accepts either; each field of the result must come from one of the two sides.
- **D3 – a single fact both sides changed.** A scalar or a non-collection key changed on both sides.
  L197–198 says only that «this device wins» is what a *missing* policy would give. Model:
  the merging device keeps its own; the property accepts either side.
- **D4 – edit against delete and re-create.** Edit on one side, delete AND re-create under the same id
  on the other. Docs: silent. Model: the id counts as present-and-changed (ids are compared by
  presence), so no delete is seen.
- **D5 – order.** A record both sides moved to another position of a list (z-order
  of map objects). L188–189 «server-then-local order» decides it for new records only. Model:
  the server's order for records the server holds.
- **D6 – a passenger removed and changed.** A passenger (unknown kind) removed on one side and
  changed on the other. L205 «never dropped» against L188 «delete beats concurrent edit».
  Model: the delete wins (a newer build that understands the kind removed it on purpose).
- **D7 – a Tafel atom with equal or missing stamps.** The Tafel page clash is decided by `t` (server clock,
  L242); a map object clash by «transmitted later = the merging device» (L193). Two different
  rules for a clash. What decides a clash of a Tafel atom when both `t` are equal, or when one
  side has no `t`? Docs: silent. Model: accepts either side.
- **D8 – delete against Trupp lifecycle.** L388: a removal does not take away a crew
  inside in a run the remover never saw. And a removal of a Trupp that is outside, edited
  concurrently (crew, name)? By L188 the delete wins. Model: delete wins unless the surviving
  side shows the Trupp inside in a run or in a Notfall that the ancestor does not show.
- **D9 – what is «the same fact» of a non-map record's field holding a list or an
  object** (for example a Trupp's crew list)? Docs: silent, except
  Checklisten (per tick) and Tafel pages (per atom). Model: the field is one fact.
- **D10 – a write whose answer was lost.** The server stored the save,
  the device never heard. The device re-sends, meets the 409, merges with its own stored copy.
  Docs (L76–84) decide this for the Verlauf only. Model: the merge of a state with itself over
  an older ancestor must give that state (P1), so no duplicate and no loss.
- **D11 – a write that goes back to the ancestor's value.** The merge compares states, not writes. A
  device that changes a value and changes it back (A → B → A), or makes a record and deletes it,
  holds the ancestor's state again: for the merge it changed nothing. With D10 (the save with B
  landed, its answer was lost) the server's B then counted as another device's change and won: the
  undo or the delete was gone. The doc at that commit does not say which side wins. The engine
  decides it (`workspaceSync.ts` · `ancestorOf`; in the model: `ancestor`, `sim/world.ts`). A device
  notes the state of each save before the save leaves, and keeps it until an answer comes: at most
  four for one revision, the first one and the newest. The server's «no» is an answer: a refused
  save did not land, so its state leaves the list, unless another save of the same state has no
  answer (an earlier one, or the teardown beacon; in the model: `noted`, `sole`). At the next merge
  with the server's copy, the
  newest of these states of which the copy holds each change is the common ancestor. What the device
  changed after that save, a take-back too, is then its own change and stands. A noted state of
  which the copy lacks a change is never the ancestor: that save may not have arrived, and its
  records are still unsent. The engine reads «holds» on the values (`jsonEqual.ts` ·
  `carriesChanges`), not through its merge: a merge rule that lets the server's value win a clash (a
  Tafel cell with the later stamp) would call a value held that the copy lacks. The model reads it
  on the values too, in its own words (`sim/world.ts` · `holds`): its merge lets a delete of the
  server stand against an edit (R13), so a reading through it would call a record held that the
  copy lacks. So the rule does not reach a save of which another device deleted a record or changed
  a value in between: there check b of Level B fails with «a deleted record is back» (README, «The
  known limit and its filter»). And the values do not say whose save wrote them: a noted save
  that did not land reads as landed when other devices made each of its changes. Level B cannot
  make that case, because each value of a run is new. Checks b and c of Level B test the rule;
  `sim/repro/lost-answer.test.ts` has the plain cases, and three forms of the limit as expected
  failures.
- **D12 – a device's older write against its own newer one.** A cache that holds an older state than
  the server got from the same device is «mine» on reopen and wins: by R15 for a map or Plan object,
  and for every other record because the merging device keeps its own copy (D2, D3). The save used
  to leave beside its cache write, so a page that the browser killed between the two had such a
  cache. The doc at that commit does not say that a device's own newer write on the server must win.
  The engine decides it (`workspaceSync.ts` · `cacheLanded`): a save leaves after its cache write is
  done, so the server never holds a state of this device that the cache does not name. A page that
  is killed in between has sent nothing: the write is lost with the page, as a write made a moment
  before the kill is, and the reopened page agrees with the server. Two limits. A cache write that
  fails holds no save back, and one that does not end holds it back for two seconds
  (`CACHE_WAIT_MS`): after that the save leaves, and a kill can make such a cache again. The
  teardown beacon cannot wait for its cache write, because the page is going away. The recovery of a
  draft after a full storage waits for its cache writes with no limit, as before; the fakes do not
  run it. Check b of Level B tests the rule (a write lost to an older write of its own device
  fails), check c that a save carries the state its cache names; `sim/repro/stale-cache.test.ts` has
  the plain cases and the two limits.
