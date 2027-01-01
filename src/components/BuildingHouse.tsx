// «3D», the second face of the Gebäude (docs/plans-and-buildings.md · The house): all storeys as one
// house. It only shows and opens – a tap opens a storey, the fingers turn the house and come near; every
// mark is made on «Blätter» (Whiteboard). Geometry: lib/house, the rows beside it: lib/houseSide. Movement
// and touch: lib/useHouseStage, lib/useHousePress. Canvas: lib/housePaint. Pictures: lib/useHousePictures, bounded for old tablets.
//
// ONE canvas holds paper, pictures and ink. The marks that stand on a storey are the sheet's own
// (PlanAnno), moved over the canvas by their transform: a symbol or a Trupp into its row beside the house,
// with a line to its spot, so that none covers another. Nothing is drawn while nothing moves.

import { useMemo, type RefObject } from 'react'
import type { BoardAnno, Trupp } from '../types'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { fillTemplate, formatSymbolName } from '../lib/format'
import { glyphColor, houseInk, houseMarks, houseTrail, storeyDots, type House, type HouseView } from '../lib/house'
import { besideHouse } from '../lib/housePaint'
import { ghostTrailLabel, type TruppTrail } from '../lib/truppTrails'
import { truppOut } from '../lib/truppPhase'
import { shownTeamColor } from '../lib/teamColors'
import { customLabel } from '../lib/symbols'
import { useHousePictures } from '../lib/useHousePictures'
import { useHouseStage, type HouseControls, type HouseFrom, type HouseInset } from '../lib/useHouseStage'
import { useNightTheme } from '../lib/useNightTheme'
import { Icon } from '../lib/icons'
import { PlanAnno, type PlanAnnoBoard } from './PlanAnno'
import { Segmented } from './Segmented'
import s from './BuildingHouse.module.css'
// ⚠️ The board that opens this chunk, so it is always here already. Named so that the bundler sees this chunk
// need ALL that the board needs: with only a part of it, it cuts the app's shared file in two along that part,
// and every start loads more files.
import './Whiteboard'

interface Props {
  house: House
  annos: readonly BoardAnno[]
  trupps: readonly Trupp[]
  hiddenTrails: ReadonlySet<string>
  ghostTrails: readonly TruppTrail[]
  /** what the sheet hands its marks (Whiteboard · annoBoard) */
  board: PlanAnnoBoard
  /** the storey that stands open */
  open: number
  onOpen: (storey: number) => void
  nameOf: (storey: number) => string
  inset: HouseInset
  phone: boolean
  /** how the house is looked at, kept by the board for when it comes back; null = as it opens */
  viewRef: RefObject<HouseView | null>
  /** «Einpassen» and the zoom keys. `onTurned` says whether it is looked at another way than it opened */
  controlsRef: RefObject<HouseControls | null>
  onTurned: (turned: boolean) => void
  /** opened from the Karte: the house rises from its place there */
  from?: HouseFrom | null
}

/** the sheet width an upright mark is laid out at, and a shape before it is scaled into the plane – near
 *  the size the house has there, so the shape's outline keeps its strength */
const SHEET = 400
const plane = (phone: boolean) => (phone ? 400 : 1000)
/** dots a storey's row shows before «+n» */
const DOTS = 3
const zero = () => 0
const nothing = () => {}

export function BuildingHouse({ house, annos, trupps, hiddenTrails, ghostTrails, board, open, onOpen, nameOf, inset, phone, viewRef, controlsRef, onTurned, from }: Props) {
  const C = appConfig.copy.whiteboard.house
  const night = useNightTheme()
  const { byName } = board.sym
  const marks = useMemo(() => houseMarks(house, annos).map((m) => ({
    ...m, beside: besideHouse(m.anno), color: m.anno.kind === 'resource' ? shownTeamColor(m.anno.color) : glyphColor(byName[m.anno.symbol ?? '']),
  })), [house, annos, byName])
  const { ink, risers } = useMemo(() => houseInk(house, annos, { hiddenTrails, ghosts: ghostTrails }), [house, annos, hiddenTrails, ghostTrails])
  const points = useMemo(() => houseTrail(house, annos, { hiddenTrails, ghosts: ghostTrails }), [house, annos, hiddenTrails, ghostTrails])
  const standing = useMemo(() => [...points.map(({ floor, at }) => ({ floor, at })), ...marks], [points, marks])
  const { pictures, missing } = useHousePictures(house, open)

  const { stage, canvas, markLayer, list, names, near, room, roomy, press } = useHouseStage({
    house, pictures, marks: standing, ink, risers, open, night, board, inset, phone, sheet: plane(phone), from, viewRef, controlsRef, onTurned, onOpen,
    aside: marks.some((m) => m.beside),
  })

  const own: PlanAnnoBoard = useMemo(() => ({
    ...board, sW: SHEET, sH: SHEET, scale: 1, mapX: zero, mapY: zero, tool: 'pan', readOnly: true, captionMode: 'off', chipRef: nothing,
  }), [board])
  const lying = useMemo(() => ({ ...own, sW: plane(phone), sH: plane(phone) }), [own, phone])
  const storeys = [...house.storeys].reverse().map(({ floor }) => {
    const dots = storeyDots(marks, floor, trupps, (name) => byName[name])
    const here = dots.map((d) => d.name).filter(Boolean).join(', ')
    return {
      value: floor, title: here ? `${nameOf(floor)} – ${here}` : nameOf(floor),
      label: <>
        <span className={s.name}>{nameOf(floor)}</span>
        {dots.length > 0 && <span className={s.dots}>
          {dots.slice(0, DOTS).map((d) => <i key={d.id} style={{ '--dot': d.color } as React.CSSProperties} />)}
          {dots.length > DOTS && <b>+{dots.length - DOTS}</b>}
        </span>}
      </>,
    }
  })

  return (
    <div className={cx(s.house, phone && s.phone)} role="region" aria-label={C.label}>
      <div ref={stage} className={s.stage} data-testid="house" {...press}>
        <canvas ref={canvas} aria-hidden />
        <div ref={markLayer} className={s.marks}>
          {points.map((p) => (
            <div key={p.id} className={p.floor === open ? s.near : undefined}>
              <span className={cx(s.point, p.ghost && 'wb-ghost-trail-dot', trupps.some((t) => t.id === p.anno?.truppId && truppOut(t)) && 'wb-trail-dot raus')}>
                <span className="wb-trail-mark" style={p.anno && { background: shownTeamColor(p.anno.color) }} />
              </span>
              {p.ghost && p.last && <span className={cx('wb-ghost-label', s.ghost)}><Icon id="footprint" />{ghostTrailLabel(p.ghost, appConfig.copy.whiteboard.team, trupps)}</span>}
            </div>
          ))}
          {marks.map((m) => (
            <div key={m.id} className={m.floor === open ? s.near : undefined}>
              <PlanAnno a={m.anno} selected={false} grouped={false} networked={false} editing={false} trailShown={false} board={m.anno.kind === 'shape' ? lying : own} />
              {roomy && m.beside && m.anno.kind === 'symbol' && <span className={s.what}>{customLabel(m.anno) ?? formatSymbolName(m.anno.symbol ?? '')}</span>}
            </div>
          ))}
        </div>
        {roomy && <div ref={names} className={s.names} aria-hidden>
          {house.storeys.map(({ floor }) => <span key={floor} className={floor === open ? s.on : undefined}>{nameOf(floor)}</span>)}
        </div>}
      </div>
      <div ref={list} className={s.list} style={{ top: inset.top, left: inset.sideways, maxHeight: Math.max(0, room.height - 8) }}>
        <Segmented tabs scroll ariaLabel={C.storeys} options={storeys} value={open} onChange={onOpen} />
      </div>
      {(missing.length > 0 || (!phone && !near)) && (
        <p className={s.hint} style={{ left: room.left, right: room.right, bottom: inset.bottom + 4 }}>
          {missing.length > 0 ? fillTemplate(C.missing, { storeys: missing.map(nameOf).join(', ') }) : C.hint}
        </p>
      )}
    </div>
  )
}
