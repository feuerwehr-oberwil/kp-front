// The two still maps of the member's part. A chunk of its own (MapLibre): the words of an alarm
// never wait for it.
import { useMemo } from 'react'
import type { MultiPolygon } from 'geojson'
import Map, { Layer, Marker, Source } from 'react-map-gl/maplibre'
import 'maplibre-gl/dist/maplibre-gl.css'
import '../lib/maplibreWorker'
import { QuietAttributionControl } from '../components/MapAttribution'
import { mapLocale } from '../lib/mapLocale'
import { pickerBaseStyle } from '../lib/pickerBaseStyle'
import { themeToken } from '../lib/themeToken'
import { useNightTheme } from '../lib/useNightTheme'
import type { LngLat } from '../types'
import { bounds, type Area } from './area'
import { quietStyle } from './quietMap'
import s from './Crew.module.css'

const FILL = { position: 'absolute' as const, inset: 0 }

/** The Einsatzort. It pans and zooms: the way there is often two streets away. */
export function PlaceMap({ at }: { at: [number, number] }) {
  const night = useNightTheme()
  const style = useMemo(() => pickerBaseStyle(night, { vectorNames: true }), [night])
  return (
    <Map initialViewState={{ longitude: at[0], latitude: at[1], zoom: 16 }} mapStyle={style} locale={mapLocale()} attributionControl={false}
      dragRotate={false} touchPitch={false} style={FILL}>
      <Marker longitude={at[0]} latitude={at[1]}><span className={s.pin} /></Marker>
      <QuietAttributionControl />
    </Map>
  )
}

/** The member's area behind the status: green while available, grey while away. */
export function TownMap({ area, available }: { area: MultiPolygon; available: boolean }) {
  const night = useNightTheme()
  const style = useMemo(() => quietStyle(night, false), [night])
  const box = useMemo(() => bounds(area.coordinates.map((p): Area[number] => p[0].map(([lng, lat]): LngLat => [lng, lat]))), [area])
  const color = available ? themeToken('--green-strong', '#0f6a37') : themeToken('--ink-faint', '#556071')
  if (!box) return null
  return (
    <Map key={String(box)} initialViewState={{ bounds: box, fitBoundsOptions: { padding: { top: 72, bottom: 96, left: 20, right: 20 } } }} mapStyle={style}
      locale={mapLocale()} interactive={false} attributionControl={false} style={FILL}>
      <Source id="area" type="geojson" data={area}>
        <Layer id="area-fill" type="fill" paint={{ 'fill-color': color, 'fill-opacity': 0.12 }} />
        <Layer id="area-line" type="line" layout={{ 'line-join': 'round' }} paint={{ 'line-color': color, 'line-width': 2.5 }} />
      </Source>
    </Map>
  )
}
