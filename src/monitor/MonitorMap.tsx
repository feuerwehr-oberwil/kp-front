// The Einsatzort on the wall monitor and the way there from the Magazin, no input. A chunk of its own: the
// screen itself stands without waiting for MapLibre.
import { Fragment, useMemo } from 'react'
import type { StyleSpecification } from 'maplibre-gl'
import Map, { Layer, Marker, Source, useMap } from 'react-map-gl/maplibre'
import 'maplibre-gl/dist/maplibre-gl.css'
import '../lib/maplibreWorker'
import { QuietAttributionControl } from '../components/MapAttribution'
import { appConfig } from '../config/appConfig'
import { LABEL_ATTRIBUTION, LABEL_MAXZOOM, LABEL_TILES, MAP_GLYPHS, labelLayers } from '../lib/basemapLabels'
import { cartoRasterTiles } from '../lib/carto'
import { mapLocale } from '../lib/mapLocale'
import { cx } from '../lib/cx'
import { routeBounds, type LiveVehicle, type MonitorAlarm, type MonitorRoute } from '../lib/monitor'
import s from './Monitor.module.css'

// ⚠️ Not on a half: tiles of 256 px change their level there, and at 16.5 MapLibre asked for one
// level and drew the other, which left a blank strip.
const ZOOM = 16.7
/** The street of the Einsatzort with the houses and hydrants around it. */
const CLOSE_ZOOM = 17.3

/** Street names for somebody who stands across the room. */
// …and lighter than the night Karte's: the room is lit
const NAMES = labelLayers('names', 'names', true, 2.4).map((l) => ({ ...l, paint: { ...l.paint, 'text-color': '#e4e4e4', 'text-halo-color': '#000000' } }))

/** The Karte's own dark base: CARTO's unlabelled raster with the names as vector text on top. */
const kpStyle = (key: string): StyleSpecification => ({
  version: 8,
  glyphs: MAP_GLYPHS,
  sources: {
    base: { type: 'raster', tileSize: 256, maxzoom: 20, tiles: cartoRasterTiles('dark_nolabels', undefined, key), attribution: '© CARTO, © OpenStreetMap-Mitwirkende' },
    names: { type: 'vector', tiles: LABEL_TILES, maxzoom: LABEL_MAXZOOM, attribution: LABEL_ATTRIBUTION },
  },
  layers: [{ id: 'base', type: 'raster', source: 'base' }, ...NAMES],
})

// For a station without a CARTO key: swisstopo's grey map needs none. The swapped brightness turns
// the light map dark.
const FREE_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    base: {
      type: 'raster', tileSize: 256, maxzoom: 19, attribution: '© swisstopo',
      tiles: ['https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-grau/default/current/3857/{z}/{x}/{y}.jpeg'],
    },
  },
  layers: [{ id: 'base', type: 'raster', source: 'base', paint: { 'raster-brightness-min': 0.52, 'raster-brightness-max': 0.07 } }],
}

/** The height of a pin above its place (Monitor.module.css · .pin), with a little air. */
const pinRoom = () => Math.max(44, window.innerWidth * 0.036) * 1.25 + 12

function Pin({ lng, lat, n }: { lng: number; lat: number; n?: string }) {
  return (
    <Marker longitude={lng} latitude={lat} anchor="bottom">
      <svg className={s.pin} viewBox="0 0 48 60" aria-hidden="true">
        <path d="M24 58C24 58 45 36.5 45 23.5A21 21 0 0 0 3 23.5C3 36.5 24 58 24 58Z" />
        {n === undefined ? <circle cx="24" cy="23.5" r="8" /> : <text x="24" y="31.5" fontSize="23" textLength={n.length > 2 ? 36 : undefined} lengthAdjust="spacingAndGlyphs">{n}</text>}
      </svg>
    </Marker>
  )
}

const LIVE_TONE = { left: s.liveLeft, on_scene: s.liveOnScene, back: undefined, station: undefined }

/** The vehicles where they are now: a dot on the spot, the name below it. Names that would cover each other
 *  or the dot of another vehicle stand one below the other, above the dot where the map ends below it. */
function Live({ vehicles }: { vehicles: LiveVehicle[] }) {
  const { current: map } = useMap()
  if (!map) return null
  const size = Math.max(17, Math.min(window.innerWidth * 0.0135, window.innerHeight * 0.024))
  const line = size * 1.9
  const { clientWidth, clientHeight } = map.getContainer()
  const dots = vehicles.map((v) => ({ v, ...map.project([v.lng, v.lat]) }))
    .filter(({ x, y }) => x >= 0 && y >= 0 && x <= clientWidth && y <= clientHeight)
  const taken: { x: number; y: number; w: number }[] = []
  return dots.map(({ v, x, y }) => {
    const w = size * (v.label.length * 0.9 + 1.5) // wide enough for «MaWa» in bold
    const middle = Math.min(Math.max(x, w / 2), clientWidth - w / 2)
    const covers = (at: number) => taken.some((t) => Math.abs(t.x - middle) < (t.w + w) / 2 && Math.abs(t.y - at) < line)
      || dots.some((d) => Math.abs(d.x - middle) < (w + size) / 2 && d.y > at - size / 2 && d.y < at + line)
    let top = y + size * 0.7
    while (covers(top)) top += line / 4
    if (top + line > clientHeight) {
      top = y - size * 0.7 - line
      while (covers(top)) top -= line / 4
    }
    taken.push({ x: middle, y: top, w })
    return (
      <Fragment key={v.label}>
        <Marker longitude={v.lng} latitude={v.lat} anchor="center"><i className={cx(s.liveDot, v.state && LIVE_TONE[v.state])} /></Marker>
        <Marker longitude={v.lng} latitude={v.lat} anchor="top" offset={[middle - x, top - y]}>
          <span className={cx(s.live, v.state && LIVE_TONE[v.state])} style={{ fontSize: size }}>{v.label}</span>
        </Marker>
      </Fragment>
    )
  })
}

/** All open Einsätze at once, each with the number of its row. A new one frames the map again. */
export function PlacesMap({ places, mapKey, live }: { places: { n: number; lng: number; lat: number }[]; mapKey: string | null; live: LiveVehicle[] }) {
  const style = useMemo(() => (mapKey ? kpStyle(mapKey) : FREE_STYLE), [mapKey])
  // two alarms for one address share a pin, which has both numbers
  const pins = new globalThis.Map<string, { lng: number; lat: number; n: string }>()
  for (const { n, lng, lat } of places) pins.set(`${lng} ${lat}`, { lng, lat, n: [pins.get(`${lng} ${lat}`)?.n, n].filter(Boolean).join('·') })
  const points = places.map((p): [number, number] => [p.lng, p.lat])
  return (
    <Map key={points.join(' ')} locale={mapLocale()} interactive={false} refreshExpiredTiles={false} attributionControl={false}
      mapStyle={style} style={{ position: 'absolute', inset: 0 }}
      initialViewState={{ bounds: routeBounds(points, points[0]), fitBoundsOptions: { padding: { top: pinRoom(), bottom: Math.max(60, window.innerHeight * 0.12), left: 60, right: 60 }, maxZoom: ZOOM } }}>
      <QuietAttributionControl />
      {[...pins.values()].map((p) => <Pin key={p.n} {...p} />)}
      <Live vehicles={live} />
    </Map>
  )
}

const ROUND = { 'line-cap': 'round' as const, 'line-join': 'round' as const }

export default function MonitorMap({ lng, lat, route, mapKey, live, hydrants, half = false }: {
  lng: number; lat: number; route: MonitorRoute | null; mapKey: string | null; live: LiveVehicle[]
  /** the close-up: the place and these hydrants instead of the whole way */
  hydrants?: MonitorAlarm['hydrants']
  /** two alarms share the screen: less room around the way */
  half?: boolean
}) {
  const style = useMemo(() => (mapKey ? kpStyle(mapKey) : FREE_STYLE), [mapKey])
  // the names stay readable on top of the route
  const under = mapKey ? NAMES[0].id : undefined
  // The route comes a poll after the alarm. A new `key` frames the map again: place alone, then the way, or a
  // corrected place.
  const view = route && !hydrants
    ? { bounds: routeBounds(route.line, [lng, lat]), fitBoundsOptions: { padding: half ? { top: pinRoom(), bottom: 80, left: 60, right: 60 } : { top: Math.max(130, pinRoom()), bottom: 80, left: 80, right: 80 }, maxZoom: ZOOM } }
    : { longitude: lng, latitude: lat, zoom: hydrants ? CLOSE_ZOOM : ZOOM }
  return (
    <Map key={`${route ? 'route' : 'place'} ${lng} ${lat}`} locale={mapLocale()} interactive={false} refreshExpiredTiles={false} attributionControl={false}
      mapStyle={style} initialViewState={view} style={{ position: 'absolute', inset: 0 }}>
      <QuietAttributionControl />
      {route && (
        <>
          <Source id="route" type="geojson" data={{ type: 'LineString', coordinates: route.line }}>
            <Layer id="route-edge" beforeId={under} type="line" layout={ROUND} paint={{ 'line-color': '#0b1220', 'line-width': 15 }} />
            <Layer id="route" beforeId={under} type="line" layout={ROUND} paint={{ 'line-color': '#4d9dff', 'line-width': 9 }} />
          </Source>
          <Marker longitude={route.line[0][0]} latitude={route.line[0][1]} anchor="center">
            <span className={s.station}>{appConfig.copy.monitor.station}</span>
          </Marker>
        </>
      )}
      {hydrants?.map(([x, y]) => <Marker key={`${x} ${y}`} longitude={x} latitude={y} anchor="center"><span className={s.hydrant}>H</span></Marker>)}
      <Pin lng={lng} lat={lat} />
      <Live vehicles={live} />
    </Map>
  )
}
