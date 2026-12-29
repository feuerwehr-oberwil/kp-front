// «Mein Gebiet»: the shape the phone watches, drawn with a finger. The station's boundary is the
// start and stays as a dashed line. Points are dragged; a tap on the line makes one more; a tap on a
// point or on the middle of a place chooses it, to remove it. ⚠️ Saving keeps the shape on this phone
// (./myArea), nothing of it goes to the station. In the chunk of the maps (MapLibre).
import { useMemo, useRef, useState } from 'react'
import Map, { Layer, Marker, Source, type MapRef } from 'react-map-gl/maplibre'
import 'maplibre-gl/dist/maplibre-gl.css'
import '../lib/maplibreWorker'
import { Button, IconButton } from '../components/Button'
import { BackRow } from '../components/ListRow'
import { QuietAttributionControl } from '../components/MapAttribution'
import { crewText } from '../config/copy/crew'
import { cx } from '../lib/cx'
import { deploymentDefaultCenter } from '../lib/deploymentConfig'
import { Icon } from '../lib/icons'
import { mapLocale } from '../lib/mapLocale'
import { pickerBaseStyle } from '../lib/pickerBaseStyle'
import { themeToken } from '../lib/themeToken'
import { toast } from '../lib/ui'
import { useFetched } from '../lib/useFetched'
import { useNightTheme } from '../lib/useNightTheme'
import type { LngLat } from '../types'
import { addPlace, bounds, edgeAt, insertPoint, middle, movePlace, movePoint, removePlace, removePoint, toGeo, type Area } from './area'
import { turnAreaOn } from './areaSwitch'
import { attempt, useCrew } from './context'
import { keepOwn, readArea, startArea, watched, type AreaState } from './myArea'
import s from './Crew.module.css'

/** how far beside the line a finger still means the line, in pixels */
const REACH = 24
const NEW_PLACE_M = 400

interface Props { onBack: () => void; onSaved: () => void; onDrawn: (yes: boolean) => void }

export default function AreaEditor(props: Props) {
  const { api, state } = useCrew()
  const { data } = useFetched(() => readArea(api, state.me?.home_area_version ?? null))
  return (
    <main className={s.editor}>
      <BackRow label={crewText().settings.title} onClick={props.onBack} bar />
      {data && <Editor known={data} {...props} />}
    </main>
  )
}

function Editor({ known, onSaved, onDrawn }: Props & { known: AreaState }) {
  const crew = useCrew()
  const station = useMemo(() => startArea({ ...known, own: null }), [known])
  const [area, setArea] = useState(() => (known.own ? startArea(known) : station))
  const [past, setPast] = useState<Area[]>([])
  const [chosen, setChosen] = useState<{ place: number; point?: number } | null>(null)
  const map = useRef<MapRef>(null)
  const before = useRef(area)
  const night = useNightTheme()
  const style = useMemo(() => pickerBaseStyle(night, { vectorNames: true }), [night])
  const [view] = useState(() => {
    const box = bounds(area)
    const [longitude, latitude] = deploymentDefaultCenter() ?? [8.23, 46.8]
    return box ? { bounds: box, fitBoundsOptions: { padding: 40 } } : { longitude, latitude, zoom: 12 }
  })
  const C = crewText().area
  const boundary = watched({ ...known, own: null })
  const green = themeToken('--green', '#178a4a')

  const change = (next: Area, from = area) => {
    if (next === from) return
    setPast((old) => [...old, from])
    setArea(next)
    setChosen(null)
    onDrawn(true)
  }
  const undo = () => {
    setArea(past[past.length - 1])
    setPast(past.slice(0, -1))
    setChosen(null)
    onDrawn(past.length > 1)
  }
  /** A drag draws at every step and counts as one change. */
  const drag = (step: (a: Area, to: LngLat) => Area) => ({
    draggable: true,
    onDragStart: () => { before.current = area },
    onDrag: ({ lngLat }: { lngLat: { lng: number; lat: number } }) => setArea((a) => step(a, [lngLat.lng, lngLat.lat])),
    onDragEnd: () => change(area, before.current),
  })
  const tapped = (at: { x: number; y: number }, where: LngLat) => {
    const m = map.current
    const edge = m && edgeAt(area.map((ring) => ring.map((p) => { const { x, y } = m.project(p); return [x, y] })), [at.x, at.y], REACH)
    if (edge) change(insertPoint(area, edge.ring, edge.edge, where))
    else setChosen(null)
  }
  const add = () => {
    const at = map.current?.getCenter()
    if (!at) return
    change(addPlace(area, [at.lng, at.lat], NEW_PLACE_M))
    setChosen({ place: area.length })
  }
  const remove = () => {
    if (chosen) change(chosen.point === undefined ? removePlace(area, chosen.place) : removePoint(area, chosen.place, chosen.point))
  }
  const save = () => attempt(async () => {
    const own = JSON.stringify(area) === JSON.stringify(station) ? null : area
    await keepOwn(own)
    // a member without a station boundary draws the area because they want it on
    if (crew.state.phone?.area.on || !known.home) await turnAreaOn(crew, crew.state.me?.home_area_version ?? null, { ...known, own })
    toast(C.saved, { tone: 'success' })
    onSaved()
  })

  return (
    <>
      <div className={s.editorMap}>
        <Map ref={map} initialViewState={view} mapStyle={style} locale={mapLocale()} attributionControl={false} dragRotate={false} touchPitch={false}
          style={{ position: 'absolute', inset: 0 }} onClick={(e) => tapped(e.point, [e.lngLat.lng, e.lngLat.lat])}>
          {boundary && (
            <Source id="station" type="geojson" data={boundary}>
              <Layer id="station-line" type="line" paint={{ 'line-color': themeToken('--ink-dim', '#556071'), 'line-width': 2, 'line-dasharray': [2, 2] }} />
            </Source>
          )}
          <Source id="area" type="geojson" data={toGeo(area)}>
            <Layer id="area-fill" type="fill" paint={{ 'fill-color': green, 'fill-opacity': 0.16 }} />
            <Layer id="area-line" type="line" layout={{ 'line-join': 'round' }} paint={{ 'line-color': green, 'line-width': 3 }} />
          </Source>
          {area.map((ring, r) => {
            const [lng, lat] = middle(ring)
            return (
              <Marker key={`place${r}`} longitude={lng} latitude={lat} {...drag((a, to) => {
                const from = middle(a[r])
                return movePlace(a, r, [to[0] - from[0], to[1] - from[1]])
              })}>
                <button type="button" className={cx(s.grip, s.gripPlace, chosen?.place === r && chosen.point === undefined && s.gripOn)} aria-label={C.place}
                  onClick={(e) => { e.stopPropagation(); setChosen({ place: r }) }}><Icon id="move" /></button>
              </Marker>
            )
          })}
          {area.flatMap((ring, r) => ring.map(([lng, lat], i) => (
            <Marker key={`${r}-${i}`} longitude={lng} latitude={lat} {...drag((a, to) => movePoint(a, r, i, to))}>
              <button type="button" className={cx(s.grip, chosen?.place === r && chosen.point === i && s.gripOn)} aria-label={C.point}
                onClick={(e) => { e.stopPropagation(); setChosen({ place: r, point: i }) }}><i /></button>
            </Marker>
          )))}
          <QuietAttributionControl />
        </Map>
        {past.length > 0 && <div className={s.editorUndo}><IconButton label={C.undo} variant="secondary" onClick={undo}><Icon id="undo" /></IconButton></div>}
      </div>
      <div className={s.editorFoot}>
        <h1 className={s.editorTitle}>{crewText().settings.area}</h1>
        <p className={s.lead}>{area.length ? C.hint : C.empty}</p>
        <div className={s.pair}>
          {chosen
            ? <Button variant="danger" disabled={chosen.point !== undefined && area[chosen.place].length <= 3} onClick={remove}>{chosen.point === undefined ? C.removePlace : C.removePoint}</Button>
            : <Button onClick={add}>{C.add}</Button>}
          {known.home && <Button disabled={area === station} onClick={() => change(station)}>{C.reset}</Button>}
        </div>
        <Button variant="primary" size="lg" block disabled={!area.length || !past.length} onClick={() => void save()}>{C.save}</Button>
      </div>
    </>
  )
}
