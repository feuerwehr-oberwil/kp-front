// «3D», the second face of the Gebäude (docs/plans-and-buildings.md · The house): all storeys as one
// house. It only shows and opens – a tap opens a storey, a drag turns the house; every mark is made on
// «Blätter» (Whiteboard). Geometry: lib/house. Movement and touch:
// lib/useHouseStage. Canvas: lib/housePaint. Pictures: lib/useHousePictures, bounded for old tablets.
//
// ONE canvas holds paper, pictures and ink. The marks that stand on a storey are the sheet's own
// (PlanAnno), moved over the canvas by their transform. Nothing is drawn while nothing moves.

import { useMemo, type RefObject } from 'react'
import type { BoardAnno, Trupp } from '../types'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { fillTemplate } from '../lib/format'
import { houseInk, houseMarks, houseTrail, storeyDots, type House } from '../lib/house'
import { ghostTrailLabel, type TruppTrail } from '../lib/truppTrails'
import { truppOut } from '../lib/truppPhase'
import { shownTeamColor } from '../lib/teamColors'
import { useHousePictures } from '../lib/useHousePictures'
import { useHouseStage, type HouseFrom, type HouseInset } from '../lib/useHouseStage'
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
  /** «Einpassen»: back to the angle it opened at. `onTurned` says whether it stands at another one */
  resetRef: RefObject<(() => void) | null>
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

export function BuildingHouse({ house, annos, trupps, hiddenTrails, ghostTrails, board, open, onOpen, nameOf, inset, phone, resetRef, onTurned, from }: Props) {
  const C = appConfig.copy.whiteboard.house
  const night = useNightTheme()
  const marks = useMemo(() => houseMarks(house, annos), [house, annos])
  const { ink, risers } = useMemo(() => houseInk(house, annos, { hiddenTrails, ghosts: ghostTrails }), [house, annos, hiddenTrails, ghostTrails])
  const points = useMemo(() => houseTrail(house, annos, { hiddenTrails, ghosts: ghostTrails }), [house, annos, hiddenTrails, ghostTrails])
  const standing = useMemo(() => [...points.map(({ floor, at }) => ({ floor, at })), ...marks], [points, marks])
  const { pictures, missing } = useHousePictures(house, open)

  const { stage, canvas, markLayer, list, room, press } = useHouseStage({
    house, pictures, marks: standing, ink, risers, open, night, board, inset, phone, sheet: plane(phone), from, resetRef, onTurned, onOpen,
  })

  const own: PlanAnnoBoard = useMemo(() => ({
    ...board, sW: SHEET, sH: SHEET, scale: 1, mapX: zero, mapY: zero, tool: 'pan', readOnly: true, captionMode: 'off', chipRef: nothing,
  }), [board])
  const lying = useMemo(() => ({ ...own, sW: plane(phone), sH: plane(phone) }), [own, phone])
  const storeys = [...house.storeys].reverse().map(({ floor }) => {
    const dots = storeyDots(marks, floor, trupps, (name) => board.sym.byName[name])
    const names = dots.map((d) => d.name).filter(Boolean).join(', ')
    return {
      value: floor, title: names ? `${nameOf(floor)} – ${names}` : nameOf(floor),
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
            </div>
          ))}
        </div>
      </div>
      <div ref={list} className={s.list} style={{ top: inset.top, left: inset.sideways, maxHeight: Math.max(0, room.height - 8) }}>
        <Segmented tabs scroll ariaLabel={C.storeys} options={storeys} value={open} onChange={onOpen} />
      </div>
      {(missing.length > 0 || !phone) && (
        <p className={s.hint} style={{ left: room.left, right: room.right, bottom: inset.bottom + 4 }}>
          {missing.length > 0 ? fillTemplate(C.missing, { storeys: missing.map(nameOf).join(', ') }) : C.hint}
        </p>
      )}
    </div>
  )
}
