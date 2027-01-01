// The followed Leitung on the Karte (lib/followLine), drawn once more above every other line: a light
// edge, arrows in the direction it was DRAWN (never the water's flow), and one short pulse from its
// start to its end. Its twin on a Plan: WbFollowLine.
import { useMemo, type RefObject } from 'react'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { Layer, Source } from 'react-map-gl/maplibre'
import { appConfig } from '../config/appConfig'
import { LINE_DASH_ML } from '../lib/draw'
import { shortLineArrow } from '../lib/followLine'
import { FOLLOW_ARROW_ID } from '../lib/mapImages'
import { NO_PULSE, useFollowPulse } from '../lib/useFollowPulse'
import type { LngLat } from '../types'

/** under the joints and the arrowheads (MapView), so the line's own tip stays on it */
const BELOW = 'l-draw-join'
/** both ways the arrows are laid: turned with the map, and never dropped for a neighbour */
const ARROW = { 'icon-image': FOLLOW_ARROW_ID, 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true } as const

/** Mount it with the line's id as `key`: the pulse runs once per mount. */
export function FollowLineLayer({ map, coords, color, width, dashed, edge }: {
  map: RefObject<MapLibreMap | null>
  coords: LngLat[]
  color: string
  width: number
  dashed?: boolean
  /** the outer edge: dark, or the Atemschutz tone when its Trupp is due */
  edge: string
}) {
  const data = useMemo(() => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: coords } }), [coords])
  const short = useMemo(() => shortLineArrow(coords, appConfig.drawing.follow.arrowGapPx), [coords])
  const mid = useMemo(() => short && { type: 'Feature' as const, properties: {}, geometry: { type: 'Point' as const, coordinates: short.at } }, [short])
  useFollowPulse(map, 'l-follow-pulse')
  const round = { 'line-cap': 'round', 'line-join': 'round' } as const
  return (<>
    <Source id="s-follow" type="geojson" lineMetrics data={data}>
      <Layer id="l-follow-edge" beforeId={BELOW} type="line" layout={round} paint={{ 'line-color': edge, 'line-width': width + 8 }} />
      <Layer id="l-follow-light" beforeId={BELOW} type="line" layout={round} paint={{ 'line-color': '#ffffff', 'line-width': width + 5 }} />
      <Layer id="l-follow-line" beforeId={BELOW} type="line" layout={dashed ? { 'line-join': 'round' } : round}
        paint={{ 'line-color': color, 'line-width': width, ...(dashed ? { 'line-dasharray': LINE_DASH_ML } : null) }} />
      <Layer id="l-follow-pulse" beforeId={BELOW} type="line" layout={round} paint={{ 'line-width': width, 'line-gradient': NO_PULSE }} />
      <Layer id="l-follow-arrows" beforeId={BELOW} type="symbol" minzoom={short?.until ?? 0}
        layout={{ ...ARROW, 'symbol-placement': 'line', 'symbol-spacing': appConfig.drawing.follow.arrowGapPx, 'icon-rotate': 90 }} />
    </Source>
    {short && mid && (
      <Source id="s-follow-mid" type="geojson" data={mid}>
        <Layer id="l-follow-mid" beforeId={BELOW} type="symbol" maxzoom={short.until} layout={{ ...ARROW, 'icon-rotate': short.deg }} />
      </Source>
    )}
  </>)
}
