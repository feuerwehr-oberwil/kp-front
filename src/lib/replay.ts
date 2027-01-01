// Time-travel reconstruction engine (audit-trail sub-phase B, PLAN-audit-trail §5).
//
// `state_at(T)` rebuilds the workspace `Saved` blob as it stood at any past instant:
//   1. load the nearest workspace snapshot with occurred_at <= T (the fold anchor),
//   2. fold the incident_events with occurred_at in (snapshot, T] forward over it.
//
// The client fetches the snapshot + the full event range ONCE (loadReplay), then folds
// locally per frame while scrubbing (stateAt) — no per-frame server calls.
//
// Reality check on granularity: the captured event payloads are intentionally minimal
// (mostly an id + a kind hint — see App.tsx `emit(...)`). So the SNAPSHOTS carry the
// authoritative full state; the fold refines between them only where the payload is rich
// enough (the seams enrich entity.add/move/edit, draw.add/edit, board.add/move/edit,
// layer.toggle, workspace.save). Anything the fold can't apply is harmlessly skipped — the
// next snapshot corrects it.
//
// ⚠️ The reconstruction is VIEW-BASED and stays that way. A `Saved` blob carries the three legacy
// collections (`entities`/`drawings`/`board`) even now that they are derived views of one unified
// object collection (lib/tacticalObjects), precisely so a recorded incident can be replayed by
// anything that ever spoke those shapes. Rebuilding this fold on objects would buy nothing a
// snapshot does not already carry and would cost the one property that makes replay honest: a
// view is what was on the screen, whereas an object would have to be projected through a fit —
// and the only fit available here is TODAY's, applied to YESTERDAY's record. Do not.
//
// What that costs, deliberately: the event stream has to be COHERENT across the two views, which
// is what an anchor flip and a georef re-bake are about (IncidentWorkspace · onAnchorChange, and
// the note on the re-bake in the fit effect).

/*
 * ⚠️ **Replay stays VIEW-based, deliberately** (`lib/replay`). A `Saved` blob carries the three
 * legacy collections even though they are derived, so a recorded incident replays through
 * anything that ever spoke those shapes — and a view is *what was on the screen*, whereas an
 * object would have to be projected through a fit, and the only fit a replay has is TODAY's.
 * The price is that the event stream has to be COHERENT across both views, so the seams pay it:
 * an anchor flip emits the PAIR (the store reports the flip — `tacticalObjects · anchorChanges`
 * — because neither surface can see the other's half), `board.move` is folded, and the georef
 * re-bake deliberately emits NOTHING (n `entity.move` rows would claim n placements nobody made;
 * the snapshot the ensuing save writes is what carries it). Full ledger:
 * `docs/verlauf-coverage.md`.
 */

import { appConfig } from '../config/appConfig'
import { apiGet } from './api'
import { serverNow } from './serverClock'
import type { Out } from './api/wire'
import { fillTemplate } from './format'
import { isBoardAnno, isDrawing, isEntity, sanitizeWorkspace, type Saved } from './workspace'
import { applyFormDelta, isFormData } from './boardForm'
import type { BoardAnno, BoardDoc, BuildingDoc, Drawing, Entity, LayerId, LngLat, WeatherData } from '../types'

// --- API shapes (mirror backend schemas) --------------------------------------------
export interface ReplayEvent {
  seq: number
  occurred_at: string
  recorded_at?: string
  source?: string
  user_id?: string | null
  op_type: string
  payload_json?: Record<string, unknown> | null
}
interface SnapshotResponse {
  found: boolean
  occurred_at: string | null
  seq_at: number | null
  workspace: Saved | null
  /** when the next snapshot was taken – this anchor serves every instant before it */
  next_at?: string | null
}
/** One recorded GPS fix; `device_name` is the tracker's name on the live feed during the
 *  Einsatz (backend `vehicle_presence · names_seen`), null when none was recorded. */
export type VehicleSampleRow = Out<'VehicleSampleOut'>

// --- API client (kept here so we don't touch lib/incidents.ts) ----------------------
const enc = encodeURIComponent
export const fetchEvents = (id: string) =>
  apiGet<ReplayEvent[]>(`/api/incidents/${id}/events`)
export const fetchSnapshotAt = (id: string, atISO: string) =>
  apiGet<SnapshotResponse>(`/api/incidents/${id}/snapshot?at=${enc(atISO)}`)
export const fetchSamples = (id: string, fromISO?: string, toISO?: string) => {
  const p = new URLSearchParams()
  if (fromISO) p.set('from_', fromISO)
  if (toISO) p.set('to', toISO)
  const qs = p.toString()
  return apiGet<VehicleSampleRow[]>(`/api/incidents/${id}/samples${qs ? `?${qs}` : ''}`)
}

// --- Loaded bundle: everything the local fold needs ---------------------------------
export interface ReplayBundle {
  incidentId: string
  /** all events for the incident, ordered by seq (= occurred ingest order) */
  events: ReplayEvent[]
  /** vehicle GPS samples for the window (empty today — capture job not wired yet) */
  samples: VehicleSampleRow[]
  /** the vehicles' track could not be read: no positions, which is not «no vehicles» */
  samplesFailed?: boolean
  /** incident window in epoch ms — slider domain */
  startMs: number
  endMs: number
  /** the snapshots we've already fetched, keyed by their occurred_at ms (memo cache) */
  snapshotCache: Map<number, Saved | null>
  /** fetch (and cache) the nearest snapshot <= T; returns its blob + occurredAt */
  /** null: a newer ask overtook this one, and there is no picture for it */
  loadSnapshotAt: (tMs: number) => Promise<{ workspace: Saved | null; occurredMs: number | null } | null>
}

const ms = (iso: string) => new Date(iso).getTime()
/** how far before «now» the last snapshot anchor stops serving (loadSnapshotAt) */
const LAST_ANCHOR_MARGIN_MS = 60_000
/** `ms`, rounded UP to the next millisecond when the stamp has finer digits (PostgreSQL keeps
 *  microseconds): a snapshot at 10:00:00.123456 must not serve an instant at 10:00:00.123. */
const msCeil = (iso: string) => ms(iso) + (/\.\d{3}\d*[1-9]/.test(iso) ? 1 : 0)

// Structural events that are NOT a content change — they must not stretch the scrub range into
// idle time (incident.create fires at the incident's open, often well before any real work).
const IDLE_OP_TYPES = new Set(['incident.create'])

/** The slider domain: the span where something actually changed — every event except the
 *  structural incident.create, plus vehicle GPS samples. This trims idle head/tail (the app
 *  opened early, or left running long after the work stopped) so the track covers the part
 *  worth scrubbing instead of mostly-empty time. Falls back to the full window when nothing
 *  was recorded. Pure — the fold (`stateAt`) still sees every event regardless of the range. */
export function activeReplayRange(
  events: { occurred_at: string; op_type: string }[],
  samples: { ts: string }[],
  windowStartMs: number,
  windowEndMs: number,
): { startMs: number; endMs: number } {
  // Folded rather than spread into Math.min/max. V8 throws RangeError somewhere around 100k spread
  // arguments, and NOTHING here bounds these counts — the server does. Vehicle samples are the
  // realistic driver: a handful of vehicles reporting every ~30 s produces tens of thousands a day,
  // so a multi-day Einsatz reaches the limit. That would throw during render of the replay view,
  // driven purely by the incident's own data volume — precisely the crash-loop shape the
  // ErrorBoundary escalation exists for. A loop has no argument limit.
  let startMs = Infinity
  let endMs = -Infinity
  const note = (t: number) => {
    if (!Number.isFinite(t)) return
    if (t < startMs) startMs = t
    if (t > endMs) endMs = t
  }
  for (const e of events) if (!IDLE_OP_TYPES.has(e.op_type)) note(ms(e.occurred_at))
  for (const s of samples) note(ms(s.ts))
  if (startMs === Infinity) return { startMs: windowStartMs, endMs: windowEndMs }
  return { startMs, endMs }
}

/**
 * A stretch of the timeline where nothing was recorded.
 *
 * `fromMs`/`toMs` are the real moments on either side, so the gap is what lies strictly
 * between them — jumping to `toMs` lands on the next thing that actually happened.
 */
export interface ReplayGap {
  fromMs: number
  toMs: number
}

/**
 * How much silence has to pass before playback stops sitting through it.
 *
 * Two minutes is roughly the point where even 32× stops being watchable (3.7 s of staring at
 * an unchanging map), while anything shorter is plausibly a pause in the work rather than a
 * hole in the record — and skipping those would misrepresent the pace of the incident.
 */
export const GAP_SKIP_MS = 120_000

/**
 * Op types that mean somebody DID something, as opposed to the document being written.
 *
 * `workspace.save` is deliberately absent, and that is the whole point. The workspace is one
 * blob of twenty-odd fields (see `Saved`), so a save fires when the layer panel is toggled,
 * when the operator switches from Lage to Plan (`activeModule`), when the recently-used symbol
 * list reorders. Its payload is `{rev: N}` and nothing more, so nothing downstream can tell a
 * tab switch from a symbol being placed. Treating saves as activity painted the replay bar blue
 * across stretches where the operator had done nothing but look around.
 *
 * `meta.change` IS here: editing the Einsatzdaten is a person changing the record, which is
 * activity by any reading. `incident.create` is not — it is structural, and it fires long
 * before the work starts.
 */
const ACTION_OP_TYPES = new Set(['status.change', 'divera.update', 'meta.change'])

/**
 * The timestamps of everything that counts as activity, for gap detection.
 *
 * Journal entries first — the Verlauf is the record of what happened, and it is what an
 * operator means by «da ist etwas passiert». Legacy rows carry only `t` ('HH:MM') with no date;
 * those are skipped rather than guessed onto a calendar day, because a misplaced moment would
 * silently close a gap that is really there.
 *
 * Vehicle samples are deliberately NOT included. GPS ticks whether or not anything is
 * happening: a fleet parked at the depot overnight still reports every ~30 s, so folding
 * samples in would mean no gap is ever detected and the feature quietly does nothing.
 */
export function activityMoments(
  events: { occurred_at: string; op_type: string }[],
  journal: { at?: string }[] = [],
): number[] {
  const out: number[] = []
  for (const j of journal) {
    if (!j.at) continue
    const t = ms(j.at)
    if (Number.isFinite(t)) out.push(t)
  }
  for (const e of events) {
    if (!ACTION_OP_TYPES.has(e.op_type)) continue
    const t = ms(e.occurred_at)
    if (Number.isFinite(t)) out.push(t)
  }
  return out
}

/** One Verlauf row placed on the replay axis: what was written, and when. */
export interface JournalMoment {
  id: string
  ms: number
  text: string
}

/**
 * The Verlauf as points on the scrubber — the lane under the track, and the line that runs
 * under the bar while it plays.
 *
 * ⚠️ Rows whose `at` will not parse are DROPPED rather than placed at 0. A row with no absolute
 * date is a legacy row (the Verlauf used to carry clock strings), and putting it at the start of
 * the incident would be a confident lie about when it was said — in the one view whose whole
 * claim is «this is how it was at this moment».
 */
export function journalMoments(timeline: { id?: string; at?: string; text?: string }[]): JournalMoment[] {
  const out: JournalMoment[] = []
  for (const r of timeline) {
    if (!r.at || !r.id) continue
    const t = ms(r.at)
    if (!Number.isFinite(t)) continue
    out.push({ id: r.id, ms: t, text: r.text ?? '' })
  }
  return out.sort((a, b) => a.ms - b.ms)
}

/** The moment the playhead is currently «in» — the last one at or before it, or null before the
 *  first. Linear from the end: the playhead usually moves forward by one. */
export function momentAt(moments: JournalMoment[], tMs: number): JournalMoment | null {
  let found: JournalMoment | null = null
  for (const m of moments) {
    if (m.ms > tMs) break
    found = m
  }
  return found
}

/** A stretch that DOES contain activity — the complement of the gaps, and what the track
 *  renders at real proportion. */
export interface ReplaySegment {
  fromMs: number
  toMs: number
}

/**
 * Invert the gaps into the stretches worth showing.
 *
 * Returns an EMPTY list when the gaps cover everything, and that is deliberate. An earlier
 * version fell back to "the whole range is one segment", which is a contradiction: the same
 * span then existed as both a segment and a gap, and the track drew a full-width blue bar with
 * a stub break tacked onto the end. If nothing happened anywhere, the honest answer is that
 * there are no activity segments — the caller decides what to draw instead.
 */
export function segmentsFromGaps(gaps: ReplayGap[], startMs: number, endMs: number): ReplaySegment[] {
  if (!gaps.length) return endMs > startMs ? [{ fromMs: startMs, toMs: endMs }] : []
  const out: ReplaySegment[] = []
  let cursor = startMs
  for (const g of [...gaps].sort((a, b) => a.fromMs - b.fromMs)) {
    if (g.fromMs > cursor) out.push({ fromMs: cursor, toMs: g.fromMs })
    cursor = Math.max(cursor, g.toMs)
  }
  if (cursor < endMs) out.push({ fromMs: cursor, toMs: endMs })
  return out
}

/** A segment or a break, placed on the track as fractions of its width. */
export interface TrackPiece {
  kind: 'segment' | 'gap'
  fromMs: number
  toMs: number
  leftFrac: number
  widthFrac: number
}

/**
 * Lay the track out: activity segments share the space in proportion to their real duration,
 * every break gets the SAME fixed slice regardless of how long it lasted.
 *
 * This is the trade the whole design rests on. A linear axis is honest and useless — on an
 * incident closed the next morning, the silence is 96 % of the elapsed time and therefore 96 %
 * of the bar, leaving the half hour of actual work as a sliver nobody can hit. Giving breaks a
 * fixed width makes the axis non-linear, which is why the break is drawn as a visible
 * interruption rather than a texture: the distortion has to be obvious, not inferred.
 */
export function layoutTrack(
  segments: ReplaySegment[],
  gaps: ReplayGap[],
  gapFrac: number,
): TrackPiece[] {
  const pieces = [
    ...segments.map((s) => ({ kind: 'segment' as const, ...s })),
    ...gaps.map((g) => ({ kind: 'gap' as const, fromMs: g.fromMs, toMs: g.toMs })),
  ].sort((a, b) => a.fromMs - b.fromMs)

  const gapCount = pieces.filter((p) => p.kind === 'gap').length
  const activeTotal = segments.reduce((n, s) => n + Math.max(0, s.toMs - s.fromMs), 0)
  // With no activity segments there is nothing to make room FOR, so the breaks share the whole
  // width instead of taking their fixed slice each. Without this the track renders a couple of
  // stubs and leaves most of itself blank — a bar that is 86 % nothing.
  const perGap = gapCount ? (segments.length ? Math.min(gapFrac, 0.5 / gapCount) : 1 / gapCount) : 0
  // Breaks never take more than half the bar otherwise: with many short gaps the fixed slices
  // would crowd out the very thing they exist to make room for.
  const activeFrac = 1 - perGap * gapCount

  const out: TrackPiece[] = []
  let left = 0
  for (const p of pieces) {
    const widthFrac = p.kind === 'gap'
      ? perGap
      : activeTotal > 0 ? activeFrac * ((p.toMs - p.fromMs) / activeTotal) : activeFrac
    out.push({ ...p, leftFrac: left, widthFrac })
    left += widthFrac
  }
  return out
}

/** Track fraction → timestamp, honouring the non-linear layout. Inside a break it returns the
 *  break's END: dropping the playhead into a stretch where nothing happened is never what the
 *  operator meant, so a click there lands on the next real moment. */
export function timeAtFraction(pieces: TrackPiece[], f: number): number | null {
  if (!pieces.length) return null
  const clamped = Math.max(0, Math.min(1, f))
  for (const p of pieces) {
    if (clamped > p.leftFrac + p.widthFrac) continue
    if (p.kind === 'gap') return p.toMs
    const within = p.widthFrac > 0 ? (clamped - p.leftFrac) / p.widthFrac : 0
    return p.fromMs + Math.max(0, Math.min(1, within)) * (p.toMs - p.fromMs)
  }
  const last = pieces[pieces.length - 1]
  return last.toMs
}

/** Timestamp → track fraction. A moment inside a break sits at the break's left edge. */
export function fractionAtTime(pieces: TrackPiece[], tMs: number): number {
  if (!pieces.length) return 0
  for (const p of pieces) {
    if (tMs > p.toMs) continue
    if (p.kind === 'gap') return p.leftFrac
    const span = p.toMs - p.fromMs
    const within = span > 0 ? (tMs - p.fromMs) / span : 0
    return p.leftFrac + Math.max(0, Math.min(1, within)) * p.widthFrac
  }
  return 1
}

/**
 * The empty stretches between consecutive moments, plus the head and tail of the range.
 *
 * The tail is the one that matters most in practice: an incident nobody closed leaves hours of
 * nothing between the last real entry and «Jetzt», and that is exactly the stretch an operator
 * should never have to scrub through.
 */
export function findGaps(moments: number[], startMs: number, endMs: number, minGapMs = GAP_SKIP_MS): ReplayGap[] {
  const inRange = moments.filter((t) => Number.isFinite(t) && t >= startMs && t <= endMs).sort((a, b) => a - b)
  const edges = [startMs, ...inRange, endMs]
  const gaps: ReplayGap[] = []
  for (let i = 1; i < edges.length; i++) {
    const fromMs = edges[i - 1]
    const toMs = edges[i]
    if (toMs - fromMs > minGapMs) gaps.push({ fromMs, toMs })
  }
  return gaps
}

/** The gap the playhead is inside, or null. Endpoints are real moments, so they are excluded. */
export function gapAt(gaps: ReplayGap[], tMs: number): ReplayGap | null {
  for (const g of gaps) if (tMs > g.fromMs && tMs < g.toMs) return g
  return null
}

/**
 * The next moment strictly after (`dir: 1`) or before (`dir: -1`) the playhead, or null at
 * either end. This is what the transport buttons step by — «the next thing that happened»
 * rather than a fixed number of seconds, which on a sparse timeline lands on nothing.
 */
export function stepMoment(moments: number[], tMs: number, dir: 1 | -1): number | null {
  let best: number | null = null
  for (const t of moments) {
    if (!Number.isFinite(t)) continue
    if (dir === 1 ? t <= tMs : t >= tMs) continue
    if (best === null || (dir === 1 ? t < best : t > best)) best = t
  }
  return best
}

/**
 * Load everything needed to scrub an incident locally. One round-trip for the event
 * range (+ samples); snapshots are fetched lazily per anchor and memoised.
 */
export async function loadReplay(
  incidentId: string,
  windowStartMs: number,
  windowEndMs: number,
): Promise<ReplayBundle> {
  const [events, read] = await Promise.all([
    fetchEvents(incidentId),
    fetchSamples(incidentId).catch(() => null),
  ])
  const samples: VehicleSampleRow[] = read ?? []
  // The slider spans only the active period (first → last change), not the whole incident
  // start → now, so idle stretches don't eat the track (see activeReplayRange).
  const { startMs, endMs } = activeReplayRange(events, samples, windowStartMs, windowEndMs)

  const snapshotCache = new Map<number, Saved | null>()
  // ⚠️ One request per ANCHOR, not per frame (hunt 24.11.2026, performance F2). The Wiedergabe
  // asks for a state four times a second and on every drag move; each ask downloaded the whole
  // snapshot again, and once a reply took longer than a frame the clock outran it and the Karte
  // stopped updating. An anchor serves every instant up to the next snapshot (`next_at`), and an
  // ask while one request is out waits for it – its answer usually covers the new instant too.
  // The LAST anchor (no `next_at`) holds only up to a minute before it was asked for: a replay
  // of a running Einsatz meets snapshots taken after it, and a save stamps its snapshot at the
  // START of its transaction, so one committing just after the ask can lie a moment before it.
  // An anchor whose blob could not be read is not kept – the next frame asks again. An ask that
  // a newer one overtook while it waited starts no request of its own: the Wiedergabe has
  // already dropped that frame, and its request would only queue ahead of the one it shows.
  const anchors: { fromMs: number; untilMs: number; workspace: Saved | null; occurredMs: number | null }[] = []
  let inflight: Promise<unknown> | null = null
  let latestAsk = 0
  const covering = (tMs: number) => anchors.find((a) => tMs >= a.fromMs && tMs < a.untilMs)
  const loadSnapshotAt = async (tMs: number) => {
    const ask = ++latestAsk
    let hit = covering(tMs)
    // re-checked after every wait: of several asks woken together, the first starts the next request
    while (!hit && inflight) {
      await inflight
      hit = covering(tMs)
      if (!hit && ask !== latestAsk) return null // overtaken, see above
    }
    if (hit) return { workspace: hit.workspace, occurredMs: hit.occurredMs }
    const askedAt = serverNow() - LAST_ANCHOR_MARGIN_MS
    const req = fetchSnapshotAt(incidentId, new Date(tMs).toISOString()).catch(() => null)
    inflight = req
    const res = await req
    if (inflight === req) inflight = null
    if (!res) throw new Error('snapshot not read')
    const untilMs = res.next_at ? msCeil(res.next_at) : askedAt
    if (!res.found || res.occurred_at == null) {
      // before the first snapshot: everything up to it folds from the empty start
      anchors.push({ fromMs: Number.NEGATIVE_INFINITY, untilMs, workspace: null, occurredMs: null })
      return { workspace: null, occurredMs: null }
    }
    // its record is gone from the store: an empty start would drop what it held
    if (!res.workspace) throw new Error('snapshot without its record')
    const occurredMs = ms(res.occurred_at)
    snapshotCache.set(occurredMs, res.workspace)
    anchors.push({ fromMs: msCeil(res.occurred_at), untilMs, workspace: res.workspace, occurredMs })
    return { workspace: res.workspace, occurredMs }
  }

  return { incidentId, events, samples, samplesFailed: read === null, startMs, endMs, snapshotCache, loadSnapshotAt }
}

// --- The fold ----------------------------------------------------------------------

const coordOf = (p: Record<string, unknown> | null | undefined): LngLat | null => {
  const c = p?.coord
  return Array.isArray(c) && c.length === 2 && typeof c[0] === 'number' ? (c as LngLat) : null
}

/** The patched object, unless the patch would break the shape the live gate requires — then
 *  the object stays as it was (the same answer the gate gives a malformed add: absent, not a throw). */
// Foreign-sheet commits carry a complete owning view; replacement also carries absent
// fields through JSON. Ordinary surface patches keep their existing merge semantics.
// A line end a detach cleared travels as `null` (lib/lineAttachments · wireFreed — JSON drops an
// `undefined`), and so does the end label «Umkehren» clears (useMapDrawing · reverseDrawing);
// folded, the key is absent again, as it is in the live document. A Leitung's cleared «Person»
// travels the same way (drawingEdit · wirePerson), on the Karte and on a sheet, and the Trupp a
// hose let go of when its crew moved to another (truppActions/lines · writeLink).
const CLEARABLE = ['startAttachment', 'endAttachment', 'endLabelAt', 'person', 'truppId'] as const
const withoutClearedEnds = <T extends object>(v: T): T => {
  const r = v as Record<string, unknown>
  if (!CLEARABLE.some((k) => r[k] === null)) return v
  const out = { ...r }
  for (const k of CLEARABLE) if (out[k] === null) delete out[k]
  return out as T
}
const gated = <T extends object>(ok: (v: unknown) => v is T, cur: T, patch: Partial<T>, replace = false): T => {
  const next = replace ? patch : withoutClearedEnds({ ...cur, ...patch })
  if (replace && 'id' in cur && (!('id' in next) || next.id !== cur.id)) return cur
  return ok(next) ? next : cur
}

/**
 * Apply one event onto a working `Saved` shape, in place where the payload allows.
 * Unknown / payload-too-thin ops are no-ops (the snapshot anchor already has them).
 */
function applyEvent(ws: Saved, e: ReplayEvent): void {
  const p = e.payload_json ?? {}
  const id = typeof p.id === 'string' ? p.id : null
  switch (e.op_type) {
    case 'entity.add': {
      // App enriches this with the full entity; fall back to nothing if absent or malformed —
      // the fold answers to the same shape gate as the live load (lib/workspace), so time-travel
      // can never resurrect an object the live path already refuses.
      const ent = isEntity(p.entity) ? p.entity : undefined
      if (ent && !ws.entities.some((x) => x.id === ent.id)) ws.entities = [...ws.entities, ent]
      break
    }
    case 'entity.move': {
      const c = coordOf(p)
      if (id && c) ws.entities = ws.entities.map((x) => (x.id === id ? { ...x, coord: c } : x))
      break
    }
    case 'entity.edit': {
      const patch = p.patch as Partial<Entity> | undefined
      if (id && patch) ws.entities = ws.entities.map((x) => (x.id === id ? gated(isEntity, x, patch, p.replace === true) : x))
      break
    }
    case 'entity.delete': {
      if (id) ws.entities = ws.entities.filter((x) => x.id !== id)
      break
    }
    case 'draw.add': {
      const dr = isDrawing(p.drawing) ? p.drawing : undefined
      if (dr && !ws.drawings.some((x) => x.id === dr.id)) ws.drawings = [...ws.drawings, dr]
      break
    }
    case 'draw.edit': {
      const patch = p.patch as Partial<Drawing> | undefined
      if (id && patch) ws.drawings = ws.drawings.map((x) => (x.id === id ? gated(isDrawing, x, patch, p.replace === true) : x))
      break
    }
    case 'draw.delete': {
      if (id) ws.drawings = ws.drawings.filter((x) => x.id !== id)
      break
    }
    case 'draw.attach':
    case 'draw.detach': {
      const endpoint = p.endpoint === 'start' || p.endpoint === 'end' ? p.endpoint : null
      const fallback = coordOf({ coord: p.fallback })
      if (id && endpoint && fallback) ws.drawings = ws.drawings.map((x) => {
        if (x.id !== id || x.coords.length < 2) return x
        const coords = x.coords.map((c, i) => i === (endpoint === 'start' ? 0 : x.coords.length - 1) ? fallback : c)
        return { ...x, coords, ...(endpoint === 'start' ? { startAttachment: p.attachment } : { endAttachment: p.attachment }) }
      }) as Drawing[]
      break
    }
    case 'board.add': {
      const planId = typeof p.planId === 'string' ? p.planId : null
      const anno = isBoardAnno(p.anno) ? p.anno : undefined
      if (planId && anno) ws.board = { ...(ws.board ?? {}), [planId]: [...(ws.board?.[planId] ?? []).filter((a) => a.id !== anno.id), anno] }
      break
    }
    case 'board.move': {
      // ⚠️ The plan surface's own release event — a chip, a cordon, a stroke body, a SelectionBar
      // group — and until phase 4 the ONE op the seams emitted that nothing here folded. A symbol
      // advanced on a Modul sheet therefore had no history at all between snapshots: the scrubber
      // showed it at its last snapshotted place and jumped.
      //
      // Its payload is a POSITION rather than a patch (that is what «move» means on both surfaces:
      // entity.move carries `coord`, this carries the sheet's own x/y/floor (and a symbol's storey), or `pts` for a stroke,
      // whose position IS its points). Anything else in it is ignored, and a payload with no
      // position at all folds to nothing — the same answer every too-thin payload gets.
      const planId = typeof p.planId === 'string' ? p.planId : null
      const patch: Partial<BoardAnno> = {}
      if (typeof p.x === 'number') patch.x = p.x
      if (typeof p.y === 'number') patch.y = p.y
      if (typeof p.floor === 'number') patch.floor = p.floor
      if (typeof p.floorFrom === 'number') patch.floorFrom = p.floorFrom
      if (typeof p.floorTo === 'number') patch.floorTo = p.floorTo
      // a plain sheet's storey badge, which a move into a storey drawing sets (Modul 6,
      // lib/floorPackBinding · withDrawingStorey)
      if (typeof p.storey === 'number') patch.storey = p.storey
      if (Array.isArray(p.pts)) patch.pts = p.pts as BoardAnno['pts']
      // …and the storey fields such a move CLEARED, as null: a single-storey Von/Bis that the
      // drawing replaced with its `storey` (lib/floorPackBinding · storeyMove)
      const cleared = (['storey', 'floorFrom', 'floorTo'] as const).filter((k) => p[k] === null)
      const fold = (a: BoardAnno) => {
        const cur = { ...a }
        for (const k of cleared) delete cur[k]
        return gated(isBoardAnno, cur, patch)
      }
      if (planId && id && (Object.keys(patch).length || cleared.length)) {
        ws.board = { ...(ws.board ?? {}), [planId]: (ws.board?.[planId] ?? []).map((a) => a.id === id ? fold(a) : a) }
      }
      break
    }
    case 'board.edit': {
      const planId = typeof p.planId === 'string' ? p.planId : null
      const patch = p.patch as Partial<BoardAnno> | undefined
      // a Tafel page's edit names the CELLS it changed, not the page (usePlanTafelPages · editPage,
      // review of #338): fold the delta into the page as it stood, and a removal as its tombstone
      const fp = p.form as { delta?: unknown; removed?: unknown } | undefined
      if (planId && id && fp && typeof fp === 'object' && !patch) {
        ws.board = {
          ...(ws.board ?? {}),
          [planId]: (ws.board?.[planId] ?? []).map((a) => {
            if (a.id !== id || a.kind !== 'form' || !isFormData(a.form)) return a
            if (fp.removed === true) return { ...a, form: { ...a.form, removedAt: Date.parse(e.occurred_at) || 0 } }
            return Array.isArray(fp.delta) ? { ...a, form: applyFormDelta(a.form, fp.delta as { k: string; new?: string }[], Date.parse(e.occurred_at) || undefined) } : a
          }),
        }
        break
      }
      if (planId && id && patch) ws.board = { ...(ws.board ?? {}), [planId]: (ws.board?.[planId] ?? []).map((a) => a.id === id ? gated(isBoardAnno, a, patch, p.replace === true) : a) }
      break
    }
    case 'board.delete': {
      const planId = typeof p.planId === 'string' ? p.planId : null
      if (planId && id) ws.board = { ...(ws.board ?? {}), [planId]: (ws.board?.[planId] ?? []).filter((a) => a.id !== id) }
      break
    }
    case 'layer.toggle': {
      const lid = (typeof p.id === 'string' ? p.id : null) as LayerId | null
      if (lid && ws.layerState) {
        // mirror App.toggleLayer: base layers are a radio group, overlays just flip
        const target = ws.layerState.find((l) => l.id === lid)
        const visible = typeof p.visible === 'boolean' ? p.visible : !(target?.visible ?? true)
        const isBase = typeof p.base === 'boolean' ? p.base : false
        ws.layerState = ws.layerState.map((l) =>
          isBase ? { ...l, visible: l.id === lid } : l.id === lid ? { ...l, visible } : l,
        )
      }
      break
    }
    // status.change / divera.update / journal.add / undo / redo / workspace.save:
    // no workspace-shape mutation we can faithfully fold from the minimal payload;
    // the snapshot anchor carries their net effect. They still count as activity
    // (activityMoments), which is what decides where the track is filled.
    default:
      break
  }
}

/** The reconstructed-state slices the UI reads when scrubbing. It IS the `Saved` blob:
 *  the map reads `entities`/`drawings`/`layerState`, and the Plan reads `board`/`building`
 *  from the very same shape — so one `stateAt(T)` drives BOTH surfaces in lockstep. `building`
 *  (the floor stack) comes straight from the nearest snapshot ≤ T; the other three are folded
 *  forward from it. A sheet in replay therefore shows exactly what was RECORDED on it — no
 *  projection of the Karte's objects, because that would need a fit and the only fit here is
 *  today's. */
export type ReplayState = Saved & { board?: BoardDoc; building?: BuildingDoc | null }

/**
 * Reconstruct the workspace `Saved` shape at instant `tMs`.
 *
 * Anchored on the nearest snapshot <= T, then the events in (snapshotOccurred, T] are
 * folded forward. The snapshot blob already carries `board` (plan annotations) and
 * `building` (the floor-stack), so they ride out alongside the map's entities/drawings/
 * layers — the Plan surface replays in sync with the Lage. Returns null only when there's
 * neither a snapshot nor any events before T (i.e. T precedes the first recorded state), and
 * undefined when a newer ask overtook this one: nothing is known, so there is nothing to draw.
 */
export async function stateAt(bundle: ReplayBundle, tMs: number): Promise<ReplayState | null | undefined> {
  const anchor = await bundle.loadSnapshotAt(tMs)
  if (!anchor) return undefined
  const { workspace, occurredMs } = anchor
  // Gate the anchor like the live load (drops a malformed object rather than the whole moment),
  // which also clones it, so the fold never mutates the cached blob.
  const base: Saved | null = workspace ? sanitizeWorkspace(JSON.parse(JSON.stringify(workspace))).ws : null
  const ws: Saved = base ?? { entities: [], drawings: [], recent: [], layerState: [], timeline: [] }
  ws.entities = ws.entities ?? []
  ws.drawings = ws.drawings ?? []

  const from = occurredMs ?? -Infinity
  for (const e of bundle.events) {
    const t = ms(e.occurred_at)
    if (t <= from) continue // already baked into the snapshot
    if (t > tMs) break // events are seq-ordered ≈ occurred-ordered; past the cursor
    applyEvent(ws, e)
  }
  // Weather rides outside the snapshot fold: a reading is point-in-time, so take the latest
  // `weather.observe` at/before the cursor across ALL events (even before the snapshot anchor),
  // so the wind/condition badge shows the picture as it was at T.
  let weather: WeatherData | null = null
  for (const e of bundle.events) {
    if (ms(e.occurred_at) > tMs) break
    if (e.op_type === 'weather.observe' && e.payload_json?.weather) {
      weather = e.payload_json.weather as WeatherData
    }
  }
  ;(ws as ReplayState).weather = weather
  // If we had neither a snapshot nor a single foldable event before T, there's nothing
  // to show yet (pre-incident). An empty-but-present workspace is a legitimate state.
  if (!base && from === -Infinity && !bundle.events.some((e) => ms(e.occurred_at) <= tMs)) return null
  return ws
}

// --- Vehicle replay (interpolated sample paths) -------------------------------------

/** A vehicle's position at instant T, linearly interpolated between samples. `name` is what
 *  the replay writes on the glyph and the label: the tracker's live-feed name, «Fahrzeug <id>»
 *  only when the server recorded none. */
export interface VehicleAt {
  deviceId: number
  name: string
  coord: LngLat
  course: number | null
}

/**
 * Interpolate every device's position at `tMs` from its samples. Empty when the Einsatz
 * recorded no samples (no tracker, or no Traccar connected), so the vehicle replay
 * gracefully degrades to "keine Fahrzeugdaten".
 */
export function vehiclesAt(samples: VehicleSampleRow[], tMs: number): VehicleAt[] {
  if (!samples.length) return []
  const byDevice = new Map<number, VehicleSampleRow[]>()
  for (const s of samples) {
    const arr = byDevice.get(s.device_id) ?? []
    arr.push(s)
    byDevice.set(s.device_id, arr)
  }
  const out: VehicleAt[] = []
  for (const [deviceId, rows] of byDevice) {
    rows.sort((a, b) => ms(a.ts) - ms(b.ts))
    let prev: VehicleSampleRow | null = null
    let next: VehicleSampleRow | null = null
    for (const r of rows) {
      const rt = ms(r.ts)
      if (rt <= tMs) prev = r
      if (rt > tMs) { next = r; break }
    }
    if (!prev) continue // device not yet present at T
    const name = rows.find((r) => r.device_name)?.device_name
      ?? fillTemplate(appConfig.copy.replay.vehicle, { id: deviceId })
    if (!next) {
      out.push({ deviceId, name, coord: [prev.lng, prev.lat], course: prev.course ?? null })
      continue
    }
    const t0 = ms(prev.ts), t1 = ms(next.ts)
    const f = t1 > t0 ? (tMs - t0) / (t1 - t0) : 0
    out.push({
      deviceId,
      name,
      coord: [prev.lng + (next.lng - prev.lng) * f, prev.lat + (next.lat - prev.lat) * f],
      course: prev.course ?? next.course ?? null,
    })
  }
  return out
}
