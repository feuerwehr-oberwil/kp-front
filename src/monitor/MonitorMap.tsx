// The Einsatzort on the wall monitor and the way there from the Magazin, no input. A chunk of its own: the
// screen itself stands without waiting for MapLibre.
import Map, { Layer, Marker, Source } from 'react-map-gl/maplibre'
import 'maplibre-gl/dist/maplibre-gl.css'
import '../lib/maplibreWorker'
import { QuietAttributionControl } from '../components/MapAttribution'
import { appConfig } from '../config/appConfig'
import { mapLocale } from '../lib/mapLocale'
import { fc, lineFeat } from '../lib/mapView'
import { routeBounds, type MonitorRoute } from '../lib/monitor'
import type { LngLat } from '../types'
import s from './Monitor.module.css'

// ⚠️ Not on a half: tiles of 256 px change their level there, and at 16.5 MapLibre asked for one
// level and drew the other, which left a blank strip.
const ZOOM = 16.7

// swisstopo's grey map, not the app's CARTO base: CARTO needs the station's key, and `/api/config`
// gives that to a signed-in session only. The swapped brightness turns the light
// map dark, dim enough for the pin to stand out. A tile that expires without a network stays
// (`refreshExpiredTiles`).
const STYLE = {
  version: 8 as const,
  sources: {
    base: {
      type: 'raster' as const, tileSize: 256, maxzoom: 19, attribution: '© swisstopo',
      tiles: ['https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-grau/default/current/3857/{z}/{x}/{y}.jpeg'],
    },
  },
  layers: [{
    id: 'base', type: 'raster' as const, source: 'base',
    paint: { 'raster-brightness-min': 0.52, 'raster-brightness-max': 0.07 },
  }],
}

const ROUND = { 'line-cap': 'round' as const, 'line-join': 'round' as const }

export default function MonitorMap({ lng, lat, route }: { lng: number; lat: number; route: MonitorRoute | null }) {
  // The route comes a poll after the alarm. A new `key` frames the map again: place alone, then the way.
  const view = route
    ? { bounds: routeBounds(route.line, [lng, lat]), fitBoundsOptions: { padding: 90, maxZoom: ZOOM } }
    : { longitude: lng, latitude: lat, zoom: ZOOM }
  return (
    <Map key={route ? 'route' : 'place'} locale={mapLocale()} interactive={false} refreshExpiredTiles={false} attributionControl={false}
      mapStyle={STYLE} initialViewState={view} style={{ position: 'absolute', inset: 0 }}>
      <QuietAttributionControl />
      {route && (
        <>
          <Source id="route" type="geojson" data={fc([lineFeat(route.line.map((p): LngLat => [p[0], p[1]]))])}>
            <Layer id="route-edge" type="line" layout={ROUND} paint={{ 'line-color': '#0b1220', 'line-width': 15 }} />
            <Layer id="route" type="line" layout={ROUND} paint={{ 'line-color': '#4d9dff', 'line-width': 9 }} />
          </Source>
          <Marker longitude={route.line[0][0]} latitude={route.line[0][1]} anchor="center">
            <span className={s.station}>{appConfig.copy.monitor.station}</span>
          </Marker>
        </>
      )}
      <Marker longitude={lng} latitude={lat} anchor="center"><span className={s.pin} /></Marker>
    </Map>
  )
}
