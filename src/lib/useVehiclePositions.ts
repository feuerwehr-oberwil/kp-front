import { useEffect, useMemo, useRef, useState } from 'react'
import type { Entity, VehiclePosition } from '../types'
import { appConfig } from '../config/appConfig'
import { fillTemplate, formatTime } from './format'
import { xmlEscape } from './svg'
import { useFeedPoll } from './useFeedPoll'
import { visibleInterval } from './visibleInterval'

const cfg = appConfig.gps

// Arial Bold advance widths in em — close enough to tell whether a name overflows the body
const glyphEm = (ch: string): number =>
  ch === ' ' || ch === '.' || ch === '/' ? 0.278
  : ch === 'I' ? 0.278
  : ch === '-' ? 0.333
  : /[0-9J]/.test(ch) ? 0.556
  : ch === 'M' ? 0.833
  : ch === 'W' ? 0.944
  : 0.722
// the name gets ONE size so a fleet reads as a set (it used to scale with 1/length: «RAW» big,
// «KDO 12» half that). A long name shrinks only down to the floor, then condenses to the width.
// Sizes are in glyph units: the body is 2 × 0.8 of a 2.6-unit viewBox, so at the vehicle floor of
// 34px (lib/mapView · SYM_MIN_KIND) 0.78 is ~10px of name. Raised from 0.6/0.48 on 20.10.2026
// (review 7 point 3, owner picked variant D): the name fills the body instead of floating in it.
// A name too long for 0.78 still lands on the floor and is then condensed to NAME_MAX_W — and
// since a condensed name is always exactly NAME_MAX_W wide, the higher floor buys it pure height.
const NAME_FS = 0.78
const NAME_FS_MIN = 0.66
const NAME_MAX_W = 1.9

/**
 * Generic vehicle tactical glyph (the VKF "Fahrzeug" outline) with the vehicle
 * name baked into the body — same look as the TLF symbol, but for any name, so
 * each vehicle is identifiable on the map without clicking it. Colour and stroke
 * are the library's FKS blue, like every other tactical symbol.
 *
 * `rotationDeg` rotates only the vehicle body (so the cab/front points the right
 * way) while the name label stays upright and readable. The glyph's neutral
 * front (rotation 0) points to the right; see `autoRotation` for the mapping
 * from a GPS compass heading. `directed` draws the front chevron (▷|) that marks
 * the travel direction — omitted for a stationary vehicle, which has no heading,
 * so a parked truck doesn't falsely point somewhere.
 *
 * A turned body crosses the upright name (at 30–60° its edges ran straight through
 * the letters), so the name sits on a white outline of itself. It is a second <text>
 * underneath, not `paint-order`: the sanitiser allowlist (lib/sanitizeSvg) drops that
 * attribute, and the glyph round-trips through it as free workspace data.
 */
export function vehicleSymbolSvg(name: string, rotationDeg = 0, directed = true): string {
  const raw = name.toUpperCase()
  const label = xmlEscape(raw)
  const em = [...raw].reduce((w, ch) => w + glyphEm(ch), 0) || 1
  const fs = Math.max(NAME_FS_MIN, Math.min(NAME_FS, NAME_MAX_W / em))
  const fit = em * fs > NAME_MAX_W ? ` textLength="${NAME_MAX_W}" lengthAdjust="spacingAndGlyphs"` : ''
  const r = (((rotationDeg % 360) + 360) % 360).toFixed(1)
  const c = '#00a0ff'
  const front = directed
    ? `<path d="M 0.46,-0.4 L 0.46,0.4" stroke="${c}" fill="none" stroke-width="0.07" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<path d="M 0.46,-0.4 L 1,0 L 0.46,0.4" stroke="${c}" fill="none" stroke-width="0.07" stroke-linecap="round" stroke-linejoin="round"/>`
    : ''
  const text = (paint: string) =>
    `<text x="0" y="0" dy="0.35em" font-size="${fs.toFixed(3)}"${fit} ${paint} text-anchor="middle" font-family="Arial,sans-serif" font-weight="bold">${label}</text>`
  return (
    `<svg viewBox="-1.3 -1.3 2.6 2.6" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet">` +
    `<g transform="rotate(${r})">` +
    `<path d="M -1,0.4 L -1,-0.4 L 1,-0.4 L 1,0.4 L -1,0.4" stroke="${c}" fill="none" stroke-width="0.1" stroke-linecap="round" stroke-linejoin="round"/>` +
    front +
    `</g>` +
    text(`fill="#fff" stroke="#fff" stroke-width="0.2" stroke-linejoin="round"`) +
    text(`fill="${c}"`) +
    `</svg>`
  )
}

/** GPS course (0° = north, clockwise) → glyph rotation (0° = front points right/east). */
export function autoRotation(course: number | null | undefined): number {
  return course == null ? 0 : course - 90
}

/** A vehicle is "moving" (and thus has a meaningful heading) if it reports speed above a small
 *  threshold; with no speed reported, fall back to whether a course is present. */
const MOVING_KMH = 2
export function isMoving(speed: number | null | undefined, course: number | null | undefined): boolean {
  return speed == null ? course != null : speed >= MOVING_KMH
}

/** Map a Traccar position into a read-only map entity on the Fahrzeuge layer. `heading` is the
 *  course to orient by: the live course while moving, else the last direction it moved in (so a
 *  parked vehicle keeps its heading). null only for a vehicle that has never moved → neutral body. */
function toEntity(p: VehiclePosition, heading: number | null): Entity {
  const L = appConfig.copy.map.live
  const status = L.vehicleStatus[p.status] ?? p.status
  const fields: Record<string, string> = { [L.fieldStatus]: status }
  if (p.speed != null) fields[L.fieldSpeed] = `${Math.round(p.speed)} km/h`
  if (p.course != null) fields[L.fieldCourse] = `${Math.round(p.course)}°`
  if (p.address) fields[L.fieldPlace] = p.address
  const last = new Date(p.last_update)
  if (!Number.isNaN(last.getTime())) fields[L.fieldLastGps] = formatTime(last, true)

  // orient by the heading (live while moving, else last-known) so a parked vehicle keeps pointing
  // the way it last drove; only a never-moved vehicle shows a neutral body. App overrides on top.
  const directed = heading != null
  const rotation = directed ? autoRotation(heading) : 0
  return {
    id: `gps-${p.device_id}`,
    kind: 'vehicle',
    layer: cfg.layerId,
    coord: [p.longitude, p.latitude],
    symbolSvg: vehicleSymbolSvg(p.device_name, rotation, directed),
    rotation,
    directed,
    label: p.device_name,
    subtitle: fillTemplate(L.vehicleSubtitle, { status }),
    live: true,
    fields,
  }
}

export interface VehiclePositionsApi {
  vehicles: Entity[]
  /** last fetch error message, if any (e.g. backend down, Traccar not configured) */
  error: string | null
  /**
   * True once the feed has been silent for longer than `GPS_STALE_AFTER_MS`.
   *
   * A vehicle is never removed from the map when the feed dies — that is deliberate and
   * right, absence would read as "it left" rather than "we lost the feed". But it means the
   * symbols keep sitting there looking exactly as authoritative as they did a minute ago,
   * and the FU makes positioning decisions off them. This is what lets the UI say the
   * picture is frozen while still showing it.
   */
  stale: boolean
  /** Age of the last SUCCESSFUL poll in ms; null before the first one lands. */
  ageMs: number | null
  /** the first round has ended, with vehicles or without */
  answered: boolean
}

/**
 * Three missed polls (pollMs = 15s). Long enough that one dropped request on a flaky field
 * LTE link doesn't cry wolf, short enough that a dead feed is called out while the position
 * still resembles reality.
 */
export const GPS_STALE_AFTER_MS = 60_000

/**
 * What ends the Traccar polls for this session. 503 = this deployment has no Traccar configured;
 * 404 = no such route (no backend at all, or an older one); 403 = this session may not see the
 * fleet (a report-view link — live vehicles are off its allowlist). Either way the layer stays
 * empty by design, so an unconfigured deployment costs one request per app load instead of a 15 s
 * heartbeat — the battery concern that motivated the old build-time skip, which wrongly also
 * disabled the same-origin prod path. Shared with the trails feed, which has the same contract.
 */
export const TRACCAR_DEAD_STATUSES = [503, 404, 403] as const

/**
 * A signature of only the map-relevant state of the fleet — id, position and rotation per vehicle.
 * Two polls with the same signature render identically, so we can skip the `setVehicles` (and the
 * full map/overlay re-render it triggers) between them. Deliberately excludes the detail-panel
 * fields (status text, "Letzte GPS-Pos." time) — a parked truck whose Traccar `last_update` keeps
 * ticking must NOT force a 15 s re-render of the whole map for a timestamp nobody is watching.
 */
export function vehiclesSignature(entities: Entity[]): string {
  return entities
    .map((e) => `${e.id}@${e.coord[0]},${e.coord[1]}#${e.rotation ?? 0}`)
    .join('|')
}

/**
 * Polls the backend's live Traccar feed and exposes the vehicles as map entities.
 * The list is fully derived from the backend each poll, so it is intentionally
 * NOT part of the editable/persisted document — vehicles can't be moved, edited
 * or deleted, and their positions update on their own.
 *
 * The request goes to `${baseUrl}${positionsPath}`. With baseUrl empty (the
 * default) the path is same-origin: our own backend serves it in production,
 * and the Vite proxy forwards it in dev (see vite.config.ts). VITE_KP_RUECK_URL
 * only exists to point a build at a different backend origin.
 *
 * `enabled` false asks nothing at all — a session the route refuses (a Rapport view link) or
 * that never shows a vehicle (the Atemschutz-Link's Tafel); the list stays empty.
 */
export function useVehiclePositions(enabled = true): VehiclePositionsApi {
  const [vehicles, setVehicles] = useState<Entity[]>([])
  const [error, setError] = useState<string | null>(null)
  const [answered, setAnswered] = useState(false)
  // Timestamp of the last poll that actually returned data. A REF, not state, on purpose:
  // writing it on every successful poll would re-render the whole map overlay tree every
  // 15 s for a parked fleet — precisely what `vehiclesSignature` above exists to prevent.
  const lastOkRef = useRef<number | null>(null)
  // The staleness verdict is the only part that is state, and it is written so that a
  // healthy feed produces no state change at all (see the evaluator below).
  const [gpsAge, setGpsAge] = useState<{ stale: boolean; ageMs: number | null }>({
    stale: false,
    ageMs: null,
  })
  // Last-known position per device, keyed by entity id. A vehicle is never
  // removed once seen — offline devices stay on the map at their latest position,
  // and a poll that happens to omit a device doesn't make it disappear.
  const known = useRef<Map<string, Entity>>(new Map())
  // last direction each device actually moved in (by device id), so a vehicle keeps its heading
  // after it stops instead of snapping to a neutral/east orientation
  const lastCourse = useRef<Map<string, number>>(new Map())
  // signature of the last vehicle list we pushed to state — lets us skip re-rendering when a poll
  // returns the same positions (a parked fleet), so an idle map stays genuinely idle between moves.
  const lastSig = useRef<string>('')

  useFeedPoll<VehiclePosition[]>({
    path: cfg.positionsPath,
    pollMs: cfg.pollMs,
    enabled,
    deadStatuses: TRACCAR_DEAD_STATUSES,
    onData: (data) => {
      for (const p of data) {
        const id = String(p.device_id)
        // Seed from the reported course the first time we see a device: `lastCourse` is
        // per-session, so after an app reload — the normal case, the tablet is opened once the
        // vehicles are already parked at the incident — nothing has moved under our eyes and
        // every truck would point neutrally east. Traccar keeps the last fix's course on a
        // stopped device, so that value IS the direction it is standing in.
        if ((isMoving(p.speed, p.course) || !lastCourse.current.has(id)) && p.course != null) {
          lastCourse.current.set(id, p.course)
        }
        const heading = lastCourse.current.get(id) ?? null
        const e = toEntity(p, heading)
        known.current.set(e.id, e)
      }
      const list = Array.from(known.current.values())
      const sig = vehiclesSignature(list)
      // only re-render when something actually moved — a static fleet reports the same positions
      // every poll, and re-setting an identical array would churn the entire map overlay tree.
      if (sig !== lastSig.current) {
        lastSig.current = sig
        setVehicles(list)
      }
      setError(null)
      lastOkRef.current = Date.now()
    },
    onError: (e) => setError(e instanceof Error ? e.message : appConfig.copy.map.live.feedUnreachable),
    onRound: () => setAnswered(true),
  })

  // Re-evaluate staleness on the poll cadence. A dead feed produces NO state changes on its
  // own — `setError` with an identical message re-renders nothing — so without this the map
  // would never notice it had frozen. Written to be a no-op while healthy: returning `prev`
  // unchanged makes React bail out, so an idle map stays genuinely idle.
  // ⚠️ Paused with the feed while the page is hidden, and NOT run on the way back: the feed
  // sleeps too (useFeedPoll), so a hidden spell would otherwise read as a frozen fleet, and the
  // symbols came back degraded for a cadence before the return round's data could clear them.
  useEffect(() => {
    const evaluate = () => {
      const last = lastOkRef.current
      const ageMs = last == null ? null : Date.now() - last
      const stale = ageMs != null && ageMs > GPS_STALE_AFTER_MS
      setGpsAge((prev) => {
        if (!stale && !prev.stale) return prev // healthy: no state change, no re-render
        // While stale, only re-render when the displayed whole minute actually changes.
        if (stale && prev.stale && Math.floor((prev.ageMs ?? 0) / 60_000) === Math.floor((ageMs ?? 0) / 60_000)) return prev
        return { stale, ageMs }
      })
    }
    return visibleInterval(evaluate, cfg.pollMs, { leading: false })
  }, [])

  return useMemo(() => {
    const { stale, ageMs } = gpsAge

    // Degrade the symbols in place rather than removing them. `live` deliberately stays
    // true: it means "externally sourced, not editable" and drives drag/rotate guards —
    // flipping it would quietly make frozen vehicles draggable, which is a worse bug than
    // the one being fixed. Only what the operator READS changes.
    const mins = Math.floor((ageMs ?? 0) / 60_000)
    const L = appConfig.copy.map.live
    const shown = stale
      ? vehicles.map((v) => ({
          ...v,
          subtitle: fillTemplate(L.vehicleSubtitleStale, { n: mins }),
          fields: { ...v.fields, [L.fieldFeed]: fillTemplate(L.feedSilent, { n: mins }) },
        }))
      : vehicles

    return { vehicles: shown, error, stale, ageMs, answered }
  }, [vehicles, error, gpsAge, answered])
}
