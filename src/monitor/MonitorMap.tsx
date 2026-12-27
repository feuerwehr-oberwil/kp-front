// The Einsatzort on the wall monitor: one place, one pin, no input. A chunk of its own: the
// screen itself stands without waiting for MapLibre.
import Map, { Marker } from 'react-map-gl/maplibre'
import 'maplibre-gl/dist/maplibre-gl.css'
import '../lib/maplibreWorker'
import { QuietAttributionControl } from '../components/MapAttribution'
import { mapLocale } from '../lib/mapLocale'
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

export default function MonitorMap({ lng, lat }: { lng: number; lat: number }) {
  return (
    <Map locale={mapLocale()} interactive={false} refreshExpiredTiles={false} attributionControl={false} mapStyle={STYLE}
      longitude={lng} latitude={lat} zoom={ZOOM} style={{ position: 'absolute', inset: 0 }}>
      <QuietAttributionControl />
      <Marker longitude={lng} latitude={lat} anchor="center"><span className={s.pin} /></Marker>
    </Map>
  )
}
