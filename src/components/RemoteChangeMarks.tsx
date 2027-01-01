import { Fragment, useCallback, useMemo, useSyncExternalStore } from 'react'
import { Layer, Marker, Source, useMap } from 'react-map-gl/maplibre'
import type { Entity, LayerDef, LayerId } from '../types'
import { appConfig } from '../config/appConfig'
import { shownBase } from '../lib/baseRasters'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { effectiveLayer } from '../lib/mapView'
import { samePlace, useRemoteChanges, type RemoteChange } from '../lib/remoteChanges'
import { themeToken } from '../lib/themeToken'
import { useNetworkLink } from '../lib/useOnline'
import { holdsTrupp, inPicture } from '../lib/useRemoteGlide'
import { cx } from '../lib/cx'
import s from './RemoteChangeMarks.module.css'

/** the room a name beside its symbol needs before it changes to the left side. Beside a Trupp it is
 *  always on the left: the Trupp's own name stands on the right. */
const TAG_ROOM_PX = 280

interface Props { entities: readonly Entity[]; layers: readonly LayerDef[]; isVisible: (id: LayerId) => boolean }

/**
 * What another device just moved on the Karte (lib/remoteChanges): a thin trail from a dashed ring
 * at the old place, and the symbol's and the device's name at the new one. Where the symbol is not
 * in the picture, a hint at the edge points to it instead. Nothing here takes a tap, and nothing is
 * shown for a symbol on a hidden Ebene. MapView mounts it in its `<Map>`.
 */
export function RemoteChangeMarks(props: Props) {
  const { held, items } = useRemoteChanges()
  return held || !items.length ? null : <Marks {...props} items={items} />
}

function Marks({ entities, layers, isVisible, items }: Props & { items: readonly RemoteChange[] }) {
  const map = useMap().current?.getMap()
  const online = useNetworkLink()
  const follow = useCallback((moved: () => void) => {
    map?.on('move', moved)
    map?.on('resize', moved)
    return () => { map?.off('move', moved); map?.off('resize', moved) }
  }, [map])
  // the picture on screen: what is in it, and which way the rest lies, follows the hand
  useSyncExternalStore(follow, () => map ? `${map.getBounds()}|${map.getBearing()}` : '')
  const there = useMemo(() => {
    const places = new Map(entities.filter((e) => isVisible(effectiveLayer(e))).map((e) => [e.id, e.coord]))
    // a symbol that stands elsewhere by now was moved on here: the word about its old target goes
    const moved = items.filter((i) => samePlace(places.get(i.id) ?? [NaN, NaN], i.to))
    // a docked Trupp that came along with its symbol: one word for both
    const host = new Map(entities.map((e) => [e.id, e.dockedTo]))
    return moved.filter((i) => !moved.some((h) => h.id === host.get(i.id)))
  }, [entities, isVisible, items])
  if (!map) return null
  // a move from outside the picture to outside it, and a new symbol in it, need no word here
  const shown = there.filter((i) => (i.from ? inPicture(map, i.from) || inPicture(map, i.to) : !inPicture(map, i.to)))
  if (!shown.length) return null
  const trails = {
    type: 'FeatureCollection' as const,
    features: shown.flatMap(({ from, to }) => from
      ? [{ type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: [from, to] } }] : []),
  }

  const { clientWidth: w, clientHeight: h } = map.getContainer()
  const copy = appConfig.copy
  const photo = shownBase(layers, { isVisible, online })?.icon === 'sat'
  const title = (i: RemoteChange) => fillTemplate(i.from ? copy.undoStep.moved : copy.remoteChanges.added, { name: i.name })
  // from the top down, as they stack
  const outside = shown.filter((i) => !inPicture(map, i.to)).sort((a, b) => map.project(a.to).y - map.project(b.to).y)
  return (
    <>
      <Source id="s-remote-trail" type="geojson" data={trails}>
        <Layer id="l-remote-trail" type="line"
          paint={{ 'line-color': photo ? '#ffffff' : themeToken('--ink-dim', '#424d5e'), 'line-width': photo ? 2 : 1.5 }} />
      </Source>
      {shown.map((i) => i.from && (
        <Fragment key={i.key}>
          <Marker longitude={i.from[0]} latitude={i.from[1]} style={{ pointerEvents: 'none' }}>
            <span className={cx(s.ring, photo && s.photo)} />
          </Marker>
          {inPicture(map, i.to) && <NameTag change={i} title={title(i)} left={holdsTrupp(entities, i.id) || map.project(i.to).x > w - TAG_ROOM_PX} />}
        </Fragment>
      ))}
      <div className={s.edges} role="status">
        {outside.map((i, n) => {
          const { x, y } = map.project(i.to)
          const turn = Math.atan2(y - h / 2, x - w / 2)
          return (
            <span key={i.key} className={cx(s.tag, s.edge)} style={{
              ['--x' as string]: `${Math.round(x)}px`, ['--y' as string]: `${Math.round(y)}px`, ['--nth' as string]: n, ['--of' as string]: outside.length,
              ['--side' as string]: `${-100 * Math.min(1, Math.max(0, x / w))}%`,
            }}>
              <span className={s.words}>
                <b>{title(i)}</b>
                <span>{i.by ? `${i.by} · ${copy.remoteChanges.outside}` : copy.remoteChanges.outside}</span>
              </span>
              <span className={s.arrow} style={{ transform: `rotate(${turn}rad)` }}><Icon id="arrow" /></span>
            </span>
          )
        })}
      </div>
    </>
  )
}

function NameTag({ change: { to, by }, title, left }: { change: RemoteChange; title: string; left: boolean }) {
  return (
    <Marker longitude={to[0]} latitude={to[1]} anchor={left ? 'right' : 'left'} offset={[left ? -24 : 24, 0]} style={{ pointerEvents: 'none', zIndex: 100 }}>
      <span className={s.tag} role="status"><span className={s.words}><b>{title}</b>{by && <span>{by}</span>}</span></span>
    </Marker>
  )
}
