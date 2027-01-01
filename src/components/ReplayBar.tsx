// Time-travel replay scrubber (audit-trail sub-phase B, PLAN-audit-trail §6).
//
// A read-only past view: a horizontal slider from incident start → now, a draggable
// handle, play/pause with speed, and the Verlauf as a lane of ticks under it. The map
// renders `state_at(handle)` — this component owns the playhead + the fold, and reports
// the reconstructed `Saved` shape (and interpolated vehicle positions) up to App, which
// swaps it in for the live document while replay is active.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAttempt } from '../lib/useAttempt'
import { Icon } from '../lib/icons'
import { useEscapeMode } from '../lib/overlays/layer'
import { useFilmClock } from '../lib/useFilmClock'
import { useScreenBack } from '../lib/useScreenBack'
import { fillTemplate, fmtElapsedHM, fmtSpanShort, formatTime } from '../lib/format'
import { appConfig } from '../config/appConfig'
import { Segmented } from './Segmented'
import { Button } from './Button'
import { prefersReducedMotion } from '../lib/reducedMotion'
import { NotLoaded } from './NotLoaded'
import { LoadingStatus } from './ShellLoader'
import s from './ReplayBar.module.css'
import {
  activityMoments, findGaps, fractionAtTime, gapAt, journalMoments, layoutTrack,
  loadReplay, momentAt, segmentsFromGaps, stateAt, stepMoment, timeAtFraction, vehiclesAt,
  type ReplayBundle, type VehicleAt,
} from '../lib/replay'
import type { Saved } from '../lib/workspace'
import type { TimelineEvent } from '../types'

interface Props {
  incidentId: string
  /** incident start (ISO) — slider domain start */
  startedAt: string
  /** reconstructed workspace at the playhead → App renders this instead of live `doc`; `at` is
   *  the instant it was folded for (the replayed Trupps board counts its clocks against it) */
  onState: (ws: Saved | null, at: number) => void
  /** interpolated vehicle positions at the playhead (empty when no samples) */
  onVehicles: (v: VehicleAt[]) => void
  /** leave replay → back to live */
  onExit: () => void
  /** the Einsatz is still running → the playhead opens at «Jetzt» (the live picture), not at the
   *  start (owner call C4, 17.11.2026) */
  running?: boolean
  /**
   * The incident's Verlauf — the lane under the track, the caption, and the activity signal
   * that decides where the gaps are.
   * ⚠️ Handed in from the workspace, NOT reconstructed from the past blob. It used to be read
   * out of `stateAt(endMs).timeline`, which since the journal moved to its own append-only
   * store returns the FROZEN LEGACY ECHO — empty on every incident created since (see
   * journalStore · blobTimeline). So the replay believed the Einsatz had no Verlauf at all:
   * no lane, no caption, and gap detection blind to the one kind of activity an operator
   * means by «da ist etwas passiert». The Verlauf is append-only, so the live list IS the
   * finished list — there is nothing to reconstruct.
   */
  journal?: TimelineEvent[]
  /** open the Verlauf at one row — the caption's «im Verlauf» */
  onShowEntry?: (rowId: string) => void
  /**
   * The playhead, for the Verlauf's benefit: rows after it are the future and render dimmed.
   * ⚠️ Fired only when the playhead CROSSES a Verlauf row, not on every frame. At 4× the clock
   * ticks four times a second and this lifts state into App, which re-renders the whole
   * workspace — the shape of the battery bug this app has had once already (see the media-queue
   * commit storm). Row crossings happen a few dozen times in an Einsatz.
   */
  onPlayhead?: (ms: number) => void
  /** hand the seek up so the Verlauf's rows can set the moment (see IncidentWorkspace) */
  seekRef?: React.MutableRefObject<((ms: number) => void) | null>
}

const SPEEDS = [1, 4, 16, 32] as const
const TICK_MS = 250 // playback frame cadence
/** «40 s»: the whole Einsatz in this long, whatever it lasted. The film walks the TRACK at an even
 *  pace, not the clock: a break gets its fixed slice there too, in which the picture after it
 *  stands still long enough to read its line. */
const FILM = 'film'
const FILM_MS = 40_000
type Pace = (typeof SPEEDS)[number] | typeof FILM
/** How long the «übersprungen …» note stays up after a jump — long enough to read at a glance,
 *  short enough that it is gone before the next one is due. */
const SKIP_NOTICE_MS = 2500
/** The slice of the track each break gets, whatever its real duration. Wide enough to read as
 *  an interruption and to hold a hit target, narrow enough that the work keeps the bar. */
const GAP_FRAC = 0.07
/** A break narrower than this cannot hold «1 h 32 min» without running into its neighbours —
 *  measured against the longest label the formatter produces, plus a little air. */
const BREAK_LABEL_MIN_PX = 64
/** Ticks closer together than this merge into one — a 3px tick 2px from its neighbour is not a
 *  target, and a row of them is a picket fence rather than a scale. */
const TICK_MIN_GAP_PX = 8

const fmtClock = (ms: number) => formatTime(new Date(ms), true)
/** the incident start as epoch ms, or `now` when it is absent or unparseable (never NaN into the slider) */
const startMsOf = (iso: string) => { const n = Date.parse(iso); return Number.isFinite(n) ? n : Date.now() }

export function ReplayBar({ incidentId, startedAt, onState, onVehicles, onExit, running = false, onShowEntry, onPlayhead, seekRef, journal = [] }: Props) {
  const rp = appConfig.copy.replay
  // Esc is «Zurück zu Live» (UX pattern sweep 29.11.2026): the Wiedergabe is a MODE on the surface
  // (lib/overlays/layer · useEscapeMode) – after whatever opened over it, before the surface's own
  // ladder (lib/hotkeyRoute). Android Back takes the visible exit after overlays.
  useEscapeMode(true, onExit)
  useScreenBack(onExit)
  const [bundle, setBundle] = useState<ReplayBundle | null>(null)
  const [loadError, setLoadError] = useState(false)
  /** the picture at the playhead could not be read: what stands is an older one */
  const [stateFailed, setStateFailed] = useState(false)
  /** the retry is out, and the bundle it started from: its box stays, the button waits */
  const [retryFrom, setRetryFrom] = useState<{ bundle: ReplayBundle | null } | null>(null)
  const reading = retryFrom !== null
  const { attempt, again } = useAttempt(loadError || stateFailed || !!bundle?.samplesFailed)
  const retry = () => { setRetryFrom({ bundle }); again() }
  // where the playhead opens (below) already before the bundle loads — otherwise it visibly
  // jumps the moment the bundle arrives
  const [tMs, setTMs] = useState<number>(() => (running ? Date.now() : startMsOf(startedAt)))
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<Pace>(4)
  /** where the film stands on the track: inside a break's slice the instant alone cannot say that.
   *  null = a hand set the playhead, and its instant says it; 1 = the end, also behind a break */
  const [filmFrac, setFilmFrac] = useState<number | null>(null)
  /** one more each time it starts over, so a second tap on «40 s» restarts a running film */
  const [filmRun, setFilmRun] = useState(0)
  /** «übersprungen 2 h 14» — set when playback jumps a gap, cleared on a timer. */
  const [skipNotice, setSkipNotice] = useState<string | null>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  /** the track's px width — the break labels need it to know whether they FIT (see below) */
  const [trackW, setTrackW] = useState(0)

  // Load the event range + samples once, and park the playhead.
  // ⚠️ A RUNNING Einsatz opens at «Jetzt», the live picture (owner call C4, 17.11.2026): the
  // replay is one tap from the Verlauf's ✕, and opening at the start swapped the Lage for an
  // empty map – «my symbols are gone», not «I am in a replay». So a stray tap changes nothing
  // visible, and «Abspielen» from the end starts at the beginning (togglePlay). A CLOSED Einsatz
  // opens at the beginning – there the past is the reason to come, and the end is no «now».
  // ⚠️ Read once: a close while the bar is open does not move the playhead.
  const runningAtOpen = useRef(running)
  const opened = useRef(false)
  /** the pictures asked for, in order, and the latest one that was drawn */
  const frames = useRef({ asked: 0, drawn: 0, at: NaN })
  /** What is still being asked for is drawn no more – but for the picture of `next`, where the
   *  playhead goes: if it stands there already, nothing asks for that one again. */
  const dropFrames = useCallback((next?: number) => {
    const order = frames.current
    if (next === order.at) { order.drawn = order.asked; return }
    order.drawn = Infinity
    frames.current = { asked: 0, drawn: 0, at: NaN }
  }, [])
  useEffect(() => {
    let alive = true
    loadReplay(incidentId, startMsOf(startedAt), Date.now())
      .then((b) => {
        if (!alive) return
        setBundle(b); setLoadError(false)
        // a second read (`again`) leaves the playhead where the reader put it
        if (!opened.current) setTMs(runningAtOpen.current ? b.endMs : b.startMs)
        opened.current = true
      })
      .catch(() => { if (alive) { setLoadError(true); setRetryFrom(null) } })
    return () => {
      alive = false
      // what this bundle still asks for is drawn no more: after the exit it would stand on the next replay
      dropFrames()
    }
  }, [incidentId, startedAt, attempt, dropFrames])


  const moments = useMemo(() => (bundle ? activityMoments(bundle.events, journal) : []), [bundle, journal])
  // The Verlauf as points on the axis: the lane under the track, and the line under the bar.
  const jrMoments = useMemo(() => journalMoments(journal), [journal])
  const current = useMemo(() => momentAt(jrMoments, tMs), [jrMoments, tMs])

  // ⚠️ Report the playhead upward only when it CROSSES a row, never per frame — `current.id`
  // is the dependency, not `tMs`. The Verlauf only needs to know which rows are still the
  // future, and that answer changes a few dozen times in an Einsatz rather than four times a
  // second. Lifting tMs itself would re-render the whole workspace on every tick.
  const seenId = useRef<string | null>(null)
  useEffect(() => {
    const id = current?.id ?? null
    if (id === seenId.current) return
    seenId.current = id
    onPlayhead?.(current ? current.ms : (bundle?.startMs ?? 0))
  }, [current, bundle, onPlayhead])

  /** A hand sets the playhead. What the old place still asked for would stand there meanwhile. */
  const seek = useCallback((ms: number) => {
    dropFrames(ms)
    setFilmFrac(bundle && ms >= bundle.endMs ? 1 : null)
    setTMs(ms)
  }, [bundle, dropFrames])

  // the Verlauf's rows seek this bar (see IncidentWorkspace) — same imperative-handle pattern
  // the Plan's fit/history already use
  useEffect(() => {
    if (!seekRef) return
    seekRef.current = (ms: number) => { setPlaying(false); seek(ms) }
    return () => { seekRef.current = null }
  }, [seekRef, seek])
  // No recorded activity → no claims about where the silence is. That happens while the Verlauf
  // is still loading, and for real on an incident whose journal rows carry no absolute date, and
  // the honest answer in both cases is a plain linear track. Asserting "the whole incident is one
  // gap" produced a full-width bar with a stub break glued to the end, labelled with the entire
  // elapsed time — technically derivable, and useless.
  const gaps = useMemo(
    () => (bundle && moments.length ? findGaps(moments, bundle.startMs, bundle.endMs) : []),
    [moments, bundle],
  )
  const segments = useMemo(() => (bundle ? segmentsFromGaps(gaps, bundle.startMs, bundle.endMs) : []), [gaps, bundle])
  // The segmented layout only earns its keep when there is at least one stretch of activity to
  // give the room to. An incident with a single recorded moment in two days produces gaps and no
  // segments, and laying THAT out means a bar made entirely of breaks — nothing to scrub, nothing
  // to read. Fall back to one plain linear rail, which is at least a usable scrubber.
  const pieces = useMemo(() => (
    bundle && segments.length
      ? layoutTrack(segments, gaps, GAP_FRAC)
      : bundle
        ? layoutTrack([{ fromMs: bundle.startMs, toMs: bundle.endMs }], [], GAP_FRAC)
        : []
  ), [segments, gaps, bundle])
  const alarmMs = useMemo(() => Date.parse(startedAt), [startedAt]) // NaN when unparseable — the readers check

  /**
   * The lane's ticks, with anything closer together than a finger MERGED into one.
   * ⚠️ Not cosmetic. An Einsatz writes far more lines than it places symbols, and the axis is
   * compressed into the stretches where work happened — so the raw ticks collapse into a solid
   * picket fence that says nothing and cannot be hit: a 3px tick 2px from its neighbour is not
   * a target. Merged, the lane stays honest (a cluster still sits where its rows are) and every
   * tick is reachable; the count rides in the title, and stepping through them is what
   * «Nächstes Ereignis» is for.
   */
  const jrTicks = useMemo(() => {
    const out: { id: string; frac: number; ms: number; count: number; text: string; on: boolean }[] = []
    for (const m of jrMoments) {
      const frac = fractionAtTime(pieces, m.ms)
      if (frac < 0 || frac > 1) continue
      const last = out[out.length - 1]
      const merged = last && trackW > 0 && (frac - last.frac) * trackW < TICK_MIN_GAP_PX
      if (merged) {
        last.count += 1
        if (current?.id === m.id) last.on = true
        continue
      }
      out.push({ id: m.id, frac, ms: m.ms, count: 1, text: m.text, on: current?.id === m.id })
    }
    return out
  }, [jrMoments, pieces, trackW, current])

  // Reconstruct + push state whenever the playhead (or bundle) changes. Folds locally —
  // no per-frame server call: an anchor snapshot serves its whole interval (lib/replay ·
  // loadSnapshotAt). A late answer is drawn unless a later frame's picture stands already: the film
  // passes a snapshot per frame, and on a slow link dropping each superseded one drew none of them.
  useEffect(() => {
    if (!bundle) return
    let alive = true
    const order = frames.current
    const frame = ++order.asked
    order.at = tMs
    void stateAt(bundle, tMs).then((ws) => {
      if (ws === undefined || frame < order.drawn) return
      order.drawn = frame
      setStateFailed(false); onState(ws, tMs)
    }, () => { if (alive) setStateFailed(true) })
      .finally(() => { if (alive) setRetryFrom((r) => r?.bundle === bundle ? r : null) }) // a retry ends with the picture of ITS bundle
    onVehicles(vehiclesAt(bundle.samples, tMs))
    return () => { alive = false }
  }, [bundle, tMs, onState, onVehicles])

  const filmHere = speed === FILM && !!bundle && filmFrac !== null
    && tMs === (filmFrac >= 1 ? bundle.endMs : timeAtFraction(pieces, filmFrac))
  const frac = !bundle ? 1 : filmHere ? filmFrac : fractionAtTime(pieces, tMs)
  /** the break whose slice the film is in: what it skipped stands for as long */
  const filmBreak = filmHere && playing
    ? pieces.find((p) => p.kind === 'gap' && frac > p.leftFrac && frac < p.leftFrac + p.widthFrac) : undefined
  const skipped = filmBreak ? fmtSpanShort(filmBreak.toMs - filmBreak.fromMs) : skipNotice

  useFilmClock(playing && speed === FILM && bundle ? filmRun : null, FILM_MS, frac, (f) => {
    if (!bundle) return
    setFilmFrac(f)
    if (f >= 1) { setTMs(bundle.endMs); setPlaying(false); return }
    setTMs(timeAtFraction(pieces, f) ?? bundle.endMs)
  })

  // Playback clock: advance the playhead in wall-clock-scaled steps, but jump the stretches
  // where nothing was recorded. Time stays proportional WHILE things happen — a burst still
  // reads as a burst — and only the silence is cut, which is the part nobody can learn
  // anything from. An incident nobody closed used to mean sitting through hours of it.
  useEffect(() => {
    if (!playing || speed === FILM || !bundle) return
    const id = window.setInterval(() => {
      setTMs((t) => {
        const next = t + TICK_MS * speed
        if (next >= bundle.endMs) { setPlaying(false); return bundle.endMs }
        const gap = gapAt(gaps, next)
        if (!gap) return next
        // Land on the far edge — the next thing that actually happened — and say what was
        // skipped, so the jump is visible rather than a mysterious lurch of the clock.
        setSkipNotice(fmtSpanShort(gap.toMs - gap.fromMs))
        return gap.toMs
      })
    }, TICK_MS)
    return () => window.clearInterval(id)
  }, [playing, speed, bundle, gaps])

  // Clear the skip note on a timer rather than on the next tick (which is 250 ms away and would
  // make it unreadable). Re-arms whenever a new jump replaces it.
  useEffect(() => {
    if (!skipNotice) return
    const id = window.setTimeout(() => setSkipNotice(null), SKIP_NOTICE_MS)
    return () => window.clearTimeout(id)
  }, [skipNotice])

  // Measure the track so the break labels can decide whether they fit. The guard is for jsdom
  // (no ResizeObserver) — the same pattern ToolRail/NavRail already use.
  useEffect(() => {
    const el = trackRef.current
    if (!el) return
    const measure = () => setTrackW(el.offsetWidth)
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [bundle])

  // Fraction → time goes through the layout, not the raw range: the axis is only linear
  // INSIDE a segment. Dropping the handle on a break lands on the moment it ends.
  const seekToFraction = useCallback((f: number) => {
    if (!bundle) return
    const t = timeAtFraction(pieces, f)
    if (t != null) seek(t)
  }, [bundle, pieces, seek])

  // Step to the next/previous thing that HAPPENED, rather than by a fixed number of seconds.
  // On a sparse timeline a ±10 s nudge usually lands on nothing at all; «next event» is the
  // move an operator actually wants, and the lane's ticks stay clickable for a precise seek.
  // ▶ at the end plays from the beginning – the running Einsatz opens there (C4), and a play
  // button that only stops again at once is a button that does nothing
  const togglePlay = () => {
    if (speed === FILM && prefersReducedMotion()) { playFilm(); return }
    // a film paused in a break at the very end stands on the last instant too, and goes on
    const filmGoesOn = filmHere && filmFrac < 1
    if (!playing && bundle && tMs >= bundle.endMs && !filmGoesOn) setTMs(bundle.startMs)
    setPlaying(!playing)
  }

  /** The film from its first picture – or its last one at once on a device with reduced movement. */
  const playFilm = () => {
    if (!bundle) return
    const still = prefersReducedMotion()
    dropFrames(still ? bundle.endMs : bundle.startMs)
    setFilmFrac(still ? 1 : 0)
    setTMs(still ? bundle.endMs : bundle.startMs)
    setPlaying(!still)
    setFilmRun((n) => n + 1)
  }
  const choosePace = (p: Pace) => {
    setSpeed(p)
    if (p === FILM) playFilm()
  }

  const stepEvent = useCallback((dir: 1 | -1) => {
    if (!bundle) return
    setPlaying(false)
    seek(stepMoment(moments, tMs, dir) ?? (dir === 1 ? bundle.endMs : bundle.startMs))
  }, [bundle, moments, tMs, seek])

  const onTrackPointer = (e: React.PointerEvent) => {
    const el = trackRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    seekToFraction((e.clientX - rect.left) / rect.width)
    setPlaying(false)
  }
  const onTrackDrag = (e: React.PointerEvent) => {
    if (e.buttons !== 1) return
    onTrackPointer(e)
  }

  // Deliberately NO "keine Fahrzeugdaten" note. It used to render whenever bundle.samples was
  // empty — which is every replay, on every station, because the Traccar→sample capture job was
  // never wired (see replay.ts). So it announced the absence of something nobody asked for and
  // then reassured that the Lage and the statuses replay, which they always do. An operator can
  // act on none of that. When vehicle capture actually exists, an incident that HAD vehicles but
  // no trace is worth saying — until then this line is noise.

  return (
    // `data-replay-bar`: a plan on a phone held sideways makes room beside it (15-mobile)
    <div className={s.replay} data-replay-bar role="region" aria-label={rp.region}>
      <div className={s['replay-banner']}>
        <span className={s['replay-dot']} />
        <b>{rp.banner}</b>
        <span className={s['replay-sub']}>{rp.subtitle}</span>
        <button className={s['replay-exit']} onClick={onExit}>
          <Icon id="close" /> {rp.backToLive}
        </button>
      </div>

      {bundle && (stateFailed || bundle.samplesFailed) && (
        <NotLoaded text={stateFailed ? rp.stateFailed : rp.vehiclesFailed} onRetry={retry} busy={reading} />
      )}
      {loadError && !bundle ? (
        <NotLoaded text={rp.loadFailed} onRetry={retry} busy={reading} />
      ) : !bundle ? (
        <div className={s['replay-empty']}><LoadingStatus>{rp.loading}</LoadingStatus></div>
      ) : (
        <div className={s['replay-controls']}>
          {/* transport: −10 s / play-pause / +30 s, then speed, with the live clock at the end */}
          <div className={s['replay-transport']} role="group" aria-label={rp.transport}>
            <button
              className={s['replay-skip']}
              onClick={() => stepEvent(-1)}
              title={rp.skipBack}
              aria-label={rp.skipBack}
            >
              <Icon id="skipback" />
            </button>
            <button
              className={s['replay-play']}
              onClick={togglePlay}
              title={playing ? rp.pause : appConfig.copy.play}
              aria-label={playing ? rp.pause : appConfig.copy.play}
            >
              <Icon id={playing ? 'pause' : 'play'} />
            </button>
            <button
              className={s['replay-skip']}
              onClick={() => stepEvent(1)}
              title={rp.skipFwd}
              aria-label={rp.skipFwd}
            >
              <Icon id="skipfwd" />
            </button>
          </div>

          <Segmented<Pace> scroll ariaLabel={rp.speed} value={speed} onChange={choosePace}
            options={[
              { value: FILM, label: rp.film, title: rp.filmTitle },
              ...SPEEDS.map((sp) => ({ value: sp, label: `${sp}×` })),
            ]} />

          {/* the track + its end labels share a column; the current time rides ABOVE the
              handle as a bubble so it never crowds the track or the start label */}
          <div className={s['replay-scrub']}>
            <div className={s['replay-time']} style={{ left: `clamp(36px, ${frac * 100}%, calc(100% - 36px))` }}>{fmtClock(tMs)}</div>
            <div
              ref={trackRef}
              className={s['replay-track']}
              onPointerDown={onTrackPointer}
              onPointerMove={onTrackDrag}
              role="slider"
              aria-label={rp.timepoint}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(frac * 100)}
            >
              {/* Abschnitte: one rail per stretch that HAS activity, sized by its real duration,
                  with a fixed narrow break between them. The bar is therefore linear inside a
                  segment and broken between them — drawn as a real interruption rather than a
                  texture, because a distorted axis has to be obvious rather than deduced. */}
              {pieces.map((p, i) => (
                p.kind === 'gap' ? (
                  <div
                    key={`p-${i}`}
                    className={s['replay-break']}
                    style={{ left: `${p.leftFrac * 100}%`, width: `${p.widthFrac * 100}%` }}
                    title={fillTemplate(rp.gapTitle, { span: fmtSpanShort(p.toMs - p.fromMs) })}
                  />
                ) : (
                  <div
                    key={`p-${i}`}
                    className={s['replay-seg']}
                    style={{ left: `${p.leftFrac * 100}%`, width: `${p.widthFrac * 100}%` }}
                  >
                    {/* played portion of THIS segment */}
                    <div
                      className={s['replay-segfill']}
                      style={{ width: `${Math.max(0, Math.min(1, (tMs - p.fromMs) / Math.max(1, p.toMs - p.fromMs))) * 100}%` }}
                    />
                  </div>
                )
              ))}
              <div className={s['replay-handle']} style={{ left: `${frac * 100}%` }} />
            </div>
            {/* ── Die Verlaufsspur ──
                The ONLY thing marked on this axis. The rail carried a coloured dot per audit
                event too — «Symbol gesetzt», «Zeichnung», Status, Divera — and freehand drawing
                alone emits one per stroke, so a busy minute was a smear of overlapping circles
                that could neither be read nor aimed at. The rail now says one thing and says it
                clearly: filled = worked, broken = nothing happened. What was written is the one
                thing worth a mark of its own, and it gets its own lane rather than joining a
                crowd. A tick, not a dot: it reads as a moment on a scale, and the one the
                playhead stands in is the only one that carries colour. */}
            {jrTicks.length > 0 && (
              <div className={s['replay-lane']} role="group" aria-label={rp.laneLabel}>
                {jrTicks.map((t) => {
                  const label = t.count > 1
                    ? `${fmtClock(t.ms)} · ${fillTemplate(rp.laneEntries, { n: t.count })}`
                    : `${fmtClock(t.ms)} · ${t.text}`
                  return (
                    <button
                      key={t.id}
                      className={`${s['replay-jr']} ${t.on ? s['replay-jr-on'] : ''}`}
                      style={{ left: `${t.frac * 100}%` }}
                      title={label}
                      aria-label={label}
                      onClick={(e) => { e.stopPropagation(); seek(t.ms); setPlaying(false) }}
                    />
                  )
                })}
              </div>
            )}
            {/* The break durations live OFF the rail, in their own row underneath: the track
                stays purely graphical, and a long label can never squeeze the thing it
                describes. Each sits centred under its own break. */}
            {/* ⚠️ Only the breaks WIDE ENOUGH to hold their label get one. Breaks share at most
                half the bar between them (layoutTrack), so on an Einsatz with fifteen of them
                each slice is ~40px — and fifteen «1 h 32 min» centred on 40px slices printed a
                solid unreadable band of overlapping text right under the track. A label that
                cannot be read is not information, it is noise sitting on the scrubber. The
                duration stays on the break's own `title`, and the break itself is still drawn,
                so nothing is lost except the pile-up. */}
            <div className={s['replay-breaks']} aria-hidden="true">
              {pieces.filter((p) => p.kind === 'gap' && p.widthFrac * trackW >= BREAK_LABEL_MIN_PX).map((p, i) => (
                <span
                  key={`bl-${i}`}
                  className={s['replay-breaklabel']}
                  style={{ left: `${(p.leftFrac + p.widthFrac / 2) * 100}%` }}
                >
                  {fmtSpanShort(p.toMs - p.fromMs)}
                </span>
              ))}
            </div>
            {/* The middle slot carries the Einsatzuhr, and the skip note takes it over while a
                jump is being announced. Deliberately NOT in the time bubble above: that bubble
                is pinned to the handle (up to 93%), so a variable-width note rides off the right
                edge exactly when the playhead is near the end — which is where a forgotten-close
                gap always sits. Here it is fixed, centred, and cannot collide with anything. */}
            <div className={s['replay-range']}>
              <span>{fmtClock(bundle.startMs)}</span>
              {skipped ? (
                <span className={s['replay-skipnote']}>{fillTemplate(rp.skipped, { span: skipped })}</span>
              ) : Number.isFinite(alarmMs) && alarmMs > 0 && tMs >= alarmMs ? (
                // «how far in», the number that gets said out loud in a debrief — the absolute
                // times on either side answer «when».
                <span className={s['replay-elapsed']}>{fillTemplate(rp.sinceAlarm, { span: fmtElapsedHM(tMs - alarmMs) })}</span>
              ) : <span className={s['replay-elapsed']} />}
              <span>{rp.now} · {fmtClock(bundle.endMs)}</span>
            </div>
          </div>
        </div>
      )}

      {/* ── Untertitel ──
          The Verlauf line the playhead is standing in, running along under the bar the way
          subtitles run under a film. It answers the question the whole replay is asked — «was
          war da los?» — without making the operator hunt for the row in a list, and while it
          PLAYS it reads like a narration of the Einsatz.
          ⚠️ One line, ellipsised, never wrapping: it sits under a bar that floats over the map,
          and a caption that grew to three lines would cover the thing it is describing. The
          whole text is one tap away («im Verlauf»), which is also where the ones it cannot show
          are — several rows in the same minute leave only the last one here. */}
      {bundle && (
        <div className={s['replay-caption']}>
          {current ? (<>
            <span className={s['replay-caption-t']}>{fmtClock(current.ms)}</span>
            <span className={s['replay-caption-tx']} title={current.text}>{current.text}</span>
            {onShowEntry && (
              <Button className={s['replay-caption-go']} onClick={() => onShowEntry(current.id)}>
                {rp.captionOpen}
              </Button>
            )}
          </>) : (
            /* ⚠️ The row STAYS, empty. The playhead parks at the incident's start, where nothing
               has been written yet — and a caption that appeared only once you passed the first
               entry both read as broken («where are the subtitles?») and grew the bar by its own
               height at that moment, shoving the controls upward on a bottom-anchored bar. One
               reserved row costs nothing and holds the bar still. The wording is true both
               before the first entry and on an Einsatz that never got one. */
            <span className={`${s['replay-caption-tx']} ${s['replay-caption-none']}`}>{rp.captionNone}</span>
          )}
        </div>
      )}
    </div>
  )
}
