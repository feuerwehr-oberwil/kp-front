// «Follow one hose»: the first tap on a Leitung lights that one line and names it, on the Karte and
// on a Plan alike; «Bearbeiten» on its card opens the editor. Pure rules – what counts as a Leitung,
// and what the card says. Drawn by components/FollowCard, FollowLineLayer (Karte), WbFollowLine (Plan).
// What is followed is session-only view state: never stored, never synced.

import { appConfig } from '../config/appConfig'
import { truppForLine, truppTagText } from './truppLines'
import { endTagPerson } from './endTagSpots'
import { CONTENT_LABELS, lineLabel } from './lineDecor'
import { lerpPoint, markerParamsAlong } from './lineStyle'
import { worldPx } from './mapView'
import { floorLabel } from './whiteboard'
import type { BoardAnno, Drawing, LngLat, Trupp } from '../types'

type Line = Drawing | BoardAnno

/** A line that says it is a Leitung: a name, a number, a device, a crew, its hose, or an end on something.
 *  A bare stroke, a Wand or a Fläche has nothing to name, so its tap opens the editor at once. */
export function isHose(l: Line): boolean {
  if (l.kind !== 'line' && l.kind !== 'draw') return false
  if (l.role === 'wand') return false
  return !!l.label?.trim() || l.lineNo != null || !!l.content || l.floorTag != null || !!l.truppId || !!l.person?.trim()
    || !!l.teilstueck || !!l.hose || !!l.relay || !!l.startAttachment || !!l.endAttachment
}

/** What the card says: the Leitung, then device, storey and who works it – only what is known. */
export function followFacts(l: Line, trupps: Trupp[], floor = l.floorTag): { title: string; facts: string[] } {
  const trupp = truppForLine(l, trupps)
  const title = l.lineNo != null ? appConfig.copy.drawingEditor.lineLabelNo.replace('{n}', String(l.lineNo)) : lineLabel(l)
  const facts = [
    l.content && CONTENT_LABELS[l.content],
    floor != null ? floorLabel(floor) : undefined,
    trupp ? truppTagText(trupp) : endTagPerson(l), // abbreviated like the line's end tag
    l.label?.trim(), // last: where the row is short, the free text ends in «…», never the Trupp
  ].filter((f): f is string => !!f && f !== title)
  return { title, facts }
}

/** The Karte's ONE arrow of a line too short on screen for arrows every `gapPx`: in its middle, `deg`
 *  clockwise from north. `until` is the zoom from which the row of arrows takes over – a whole one,
 *  because MapLibre lays a row out per whole zoom level – and twice the gap, so a line that a
 *  tile's corner cuts in three still has a piece with room for one. */
export function shortLineArrow(coords: LngLat[], gapPx: number): { at: LngLat; deg: number; until: number } | null {
  const px = coords.map((c) => worldPx(c, 23)) // = MapLibre zoom 22: every segment is long enough to have a bearing
  const length = px.reduce((n, p, i) => (i ? n + Math.hypot(p[0] - px[i - 1][0], p[1] - px[i - 1][1]) : 0), 0)
  const mid = length > 0 ? markerParamsAlong(px, length)[0] : undefined
  if (!mid) return null
  return {
    at: lerpPoint(coords[mid.seg], coords[mid.seg + 1], mid.t), deg: mid.deg + 90,
    until: Math.min(24, Math.max(0, 22 + Math.ceil(Math.log2((gapPx * 2) / length)))),
  }
}
