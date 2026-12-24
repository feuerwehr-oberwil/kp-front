# sim – a test harness for the workspace sync

Three parts:

- **Plain tests** (`sim/repro/`) – one engine or one merge call per case, no generator. They are
  part of the app's unit suite (`vite.config.ts`), so CI runs them.
- **Level A** – properties of the three-way merge (`src/lib/mergeWorkspace.ts`), with fast-check.
- **Level B** – an engine simulator: several real `WorkspaceSync` engines in one process against
  a fake server, fake storage, a virtual clock and a seeded scheduler.

Level A and Level B are long by design. They have a config of their own (`sim/vitest.config.ts`)
and run by hand, not in CI. Run them after a change of the merge or of the engine.

Nothing here changes application code. The transport and the storage of the engine are replaced
by module mocks in the test files.

## Run

```sh
# the plain tests (also part of `pnpm test`)
pnpm exec vitest run sim/repro

# Level A: every property with 10,000 examples, about 10 minutes
pnpm exec vitest run --config sim/vitest.config.ts sim/merge.prop.test.ts
# …fewer examples, one property
SIM_RUNS=1000 pnpm exec vitest run --config sim/vitest.config.ts sim/merge.prop.test.ts -t A4

# Level B: the self-tests B0–B2 (B2 runs the runs of one seed twice)
pnpm exec vitest run --config sim/vitest.config.ts sim/engine.sim.test.ts
# …one seed again (B2 fails with the cause of the failure when the seed fails)
SIM_SEED=1136 SIM_RUNS=200 pnpm exec vitest run --config sim/vitest.config.ts sim/engine.sim.test.ts -t B2

# Level B: the campaign. A chain of one-minute processes, inside a network namespace without a
# route, until 2,000,000 command steps brought no new kind of failure or the stop time is reached.
# With the filter for the known limit (below), no failure is expected
SIM_KNOWN=unanswered-create sim/campaign.sh tmp/sim/night 1000 "2027-01-31 06:00"
```

One test process meets node's heap limit after about 80,000 simulator runs (about four minutes),
so a campaign longer than that needs `sim/campaign.sh`. A seed gives the same runs in each
process: use the same `SIM_RUNS`, `SIM_CLIENTS`, `SIM_LINKS`, `SIM_COMMANDS` and `SIM_KNOWN`.

The test process of Level A and Level B may talk to loopback only: `sim/netblock.ts` is a setup
file that refuses every other connection, and `sim/netblock.test.ts` proves it. For a second lock,
run the command inside a network namespace without a route: `unshare -rn pnpm exec vitest …`.

## Files

| File | What |
|---|---|
| `MODEL.md` | The rules of `docs/sync-and-offline.md`, the properties and checks made from them, and the cases the doc did not decide when the model was written. |
| `model.ts` | The reference model: a three-way merge by id and by fact (`modelMerge`), and the accept-order model (`ServerOrderModel`). |
| `arb.ts` | Generators for the whole blob (`Saved`), typed against the app's types. |
| `merge.prop.test.ts` | Level A, properties A0–A14. |
| `world.ts` | Level B: fake server, storage, clock, timers, the model in step with the fakes, the checks. |
| `engine.sim.test.ts` | Level B: the commands, self-tests B0–B2, the campaign B3. |
| `netblock.ts`, `netblock.test.ts` | No outbound network for the test process. |
| `campaign.sh` | One campaign as a chain of short processes, with the stop rule counted over the whole chain. |
| `repro/*.test.ts` | The plain tests: the key order of the server's copy (`key-order*`), a save whose answer was lost (`lost-answer`), a page that is killed between its cache write and its save (`stale-cache`). Each file has controls. `lost-answer` holds three forms of the known limit as expected failures (`it.fails`). |

## Level A

Environment: `SIM_RUNS` (examples per property, default 10,000), `SIM_SEED`, `SIM_OUT` (folder for
`<property>.failure.json`), `SIM_COUNTERS` (file for the coverage counters).

Input domain: every key of `Saved` that `MERGE_POLICY` names, and three devices (`m`, `t`, `z`)
that each keep, delete, replace or patch each record of a common ancestor. A record has a part of
the fields of its TypeScript type (optional fields present or absent), not each one: a Trupp has
no `formerNos`, `auftrag`, `lineNo`, `lineId`, `lineNumber`, `equipment`, `color`,
`contactBeforeRestart`, `leaderPersonId` and `memberPersonIds` here, and the Rapport has no
`kontaktperson`. The generators of `arb.ts` are the list. A field that no generator makes passes
no property. `A1b` also feeds JSON that no type allows.

### Equivalences (what the properties treat as the same)

- **E1** an empty list, an empty record, `null` and an absent key (only where a value is compared
  with the merge result; «changed» is always read on the raw JSON, as the merge reads it).
- **E2** a Zeiten row of the Rapport without a time is no row; `manual` without a time is no `manual`.
- **E3** the order of the Rapport's Gruppen and Fahrzeuge rows.
- **E4** the order of two Messpunkt rows with the same time (A12 only).

### Filters (inputs the generators or properties leave out)

- **F1** ids are unique inside one list of one blob.
- **F2** A8 (independence) uses the «disjoint» mode: each record is changed by one device only.
- **F3** A9 counts a passenger only when the merging device did not make or change it.
- **F4** `no` and «Trupp N» names are generated only for A14 (`planNumbered`).
- **F5** A14: states no device can hold are skipped – a number twice on one device, a numbered
  Trupp not named «Trupp <no>», a side that wrote the `no` or the name of an existing Trupp.
- **F6** A12: an object with Messpunkt rows on a body that is no `symbol` is skipped.
- A12 also leaves out Tafel pages, passengers and changes of the GPS follower alone: each has a
  rule of its own (R20, D6, `followerOnlyChange`).
- A13 skips `from`/`to` of a shift when the merged pair is no block.

## Level B

Environment: `SIM_SEED` (first seed), `SIM_RUNS` (runs per seed, default 200), `SIM_MINUTES`
(campaign length; unset = B3 is skipped), `SIM_CLIENTS` (default 3), `SIM_LINKS` (how many of the
clients are link sessions that write only Trupps, default 1), `SIM_COMMANDS` (most commands in a
run, default 40), `SIM_KNOWN` (the filter for the known limit, see below), `SIM_OUT` (folder for
`seeds.tsv`, `counters.json`, `failure-seed-<n>.json`).

One run: the server holds two records in each collection; every client opens; up to 40 commands;
then the quiet period (no more faults, all online, deliver everything, let the timers run, follow
the server) and the checks.

### Commands

`create`, `update`, `delete` (records of `timeline`, `objects`, `trupps`), `fact` (two single
facts), `flush`, `offline`, `online`, `deliver(n)` (release n scheduled steps; which ones is the
scheduler's choice, so messages are delayed and reordered), `dropNextMessage`,
`duplicateNextRequest`, `tick(ms)`, `follow` (one round of the live follow), `reload` (teardown
runs, storage kept), `crash` (nothing runs; storage writes that did not land are lost),
`serverDown`, `serverUp`, `shiftClock`.

The simulator is harder on storage than a browser is: a storage write lands only when `deliver`
picks its step, `tick` never lands one, and a `crash` drops each one that has not landed, however
long ago it was handed over. A request that is on its way still reaches the server. The engine
holds a save back until its cache write is done, so no run may see the server hold a state of a
device that its cache does not name (check c).

### Checks

- **a** every view, every engine, every cache and the server hold the same blob.
- **b** every write the server accepted is present, or deleted by an accepted delete, or
  overwritten by a write of another device or a later write of the same device. A deleted record
  that is back fails. A write that lost to an OLDER write of its own device fails.
  A write that the server stored and whose answer never reached the device counts too. The
  failure text says which one it is (`"acknowledged": true | false`).
- **c** the engine's state equals the model – at every cache write, at every save it sends, and
  at the end. A save carries the state of the cache write it waited for. The model is in step
  with the events the fakes see (header of `world.ts`).
- **d** no client holds unsent writes, no step is scheduled, no timer is armed.
- **e** the same seed gives the same end states twice (test B2).
- **f** counters: conflicts, merges, offline periods, retries, reloads, crashes, dropped and
  duplicated messages, server restarts, clock shifts (asserted non-zero in B2).

The accept-order model (`ServerOrderModel`: writes in the order the server accepted them) is
compared at the end of each run and counted, not failed: it differs where a save landed without
its answer (MODEL.md, D10).

### The known limit and its filter (`SIM_KNOWN`)

With no filter, a campaign tests everything, and one kind of failure is expected: «check b: a
deleted record is back (R13)». It is the limit of the rule for a save that got no answer
(`docs/sync-and-offline.md`, case 10; MODEL.md, D11). Where another device deleted a record or
changed a value of that save before the device merged again, the device cannot tell that its
save landed, and its retry puts the deleted record back. `repro/lost-answer.test.ts` has the two
forms as expected failures. The campaign of 24.12.2026 with no filter (nine settings, 5,636
seeds, 24,463,120 command steps) had 31 failing seeds, each of this kind, and none in the setting
with one device.

The limit has a third form, which a campaign cannot make: a save that did not land reads as landed
when another device made the same change. Every value of a run is new, so two devices never make
the same change. `repro/lost-answer.test.ts` has it as the third expected failure.

A campaign stops a seed at its first failure, so a kind of failure that is known hides what comes
after it. The filter keeps the generator away from it – as a filter on the commands, never as a
weaker check:

- `unanswered-create` – no `delete` of a record that some client holds while its merge ancestor
  does not (the answer to the save that created it did not arrive). The filter is wider than the
  limit: it also skips the take-back that works (a device deletes its own new record again, and
  no other device changed that save). The plain tests have that case.

With the filter, a campaign is expected to end with no failure (24.12.2026: the six settings that
failed without it, 3,008 seeds, 13,588,782 command steps). A failure there, or another kind of
failure without the filter, is a finding.

### Data of a run

Three collections with facts the merge handles one by one (`timeline.text`, `objects.label`,
`objects.coord`, `trupps.ziel`, `trupps.funkkanal`) and two single facts (`pickedObjectId`,
`intakeReviewedAt`). Every id and every value is new, so a value at the end names its write.
An update never writes a value again that the record had before, so «changed and changed back»
appears in the simulator only as «created and deleted» (the plain test `repro/lost-answer.test.ts`
has the other forms).

### What the fakes do not cover

- The React hook of the live follow. The harness copies its adopt rule (`World.poll`: nothing is
  adopted while the engine holds unsent writes).
- Two tabs of one device (the tab lock).
- A storage write that fails: a full device, the quota draft, parked work.
- A storage write that does not end: the engines of a run wait for their cache write without a
  limit (`cacheWaitMs` of a day on the virtual clock). The plain test `repro/stale-cache.test.ts`
  has the limit.
- A page that is killed during its teardown: the storage writes of a `reload` land.
- The session that pushes the `record` slice. The `trupps` link session is covered (`SIM_LINKS`).
- Refusals: a closed Einsatz, an older build, 401, 403, 422. The fake server answers 2xx, 409
  (stale revision), 503 and «no network» only.
- A change of the signed-in user, a `storedFirst` open, the offset of the server clock.
- The real server. The fake has the contract only: the revision check, the whole-blob save, the
  Trupp slice and the key order of JSONB. It never changes a blob that it stores.
- The real IndexedDB. The fake is a Map with one step per operation, first-in first-out per
  client. The plain tests run on `fake-indexeddb`.
- One module graph serves all clients, so the module state of the engine survives a simulated
  reload.
