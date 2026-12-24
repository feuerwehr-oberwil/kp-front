// The «Personenübersicht», read off the picture (owner picks, 24.12.2026).
//
// Two lists and never one sum over both: the «Rettung» symbols say where persons were FOUND, by
// Status; the counted collection points say where persons ARE now. The same person can stand in
// both. Nothing is typed or stored for it: it is the picture of now, so a symbol that nobody taps
// again keeps its Status. Animals («Anzahl Tiere») and the «Bedienung» of a collection point (a
// name) are not read. «Zustand: erledigt» changes no number – the Status decides the row.

import { appConfig } from '../config/appConfig'
import type { SymbolProps } from '../types'
import type { MeasuredAt } from './readingsList'
import { stackRange } from './stackFloors'
import { customLabel } from './symbols'
import type { TacticalObject } from './tacticalObjects'
import { GEBAEUDE_PLAN_ID } from './whiteboard'

/** The Status field of the «Rettung» symbol (config/appConfig · VKF Rettungen). */
const STATUS_FIELD = 'Status'
/** THE order rule, the one list this module holds: these two heads first, each other Status with
 *  its own words after them, «ohne Status», and `RESCUED` last. The words are the stored values
 *  of the Status field, in every language. A station that replaces the offered list gets a head
 *  per word that stands on a symbol. */
const STATUS_FIRST = ['vermisst', 'eingesperrt']
const RESCUED = 'gerettet'
/** The collection points that count persons (copy · countBySymbol), in the order of their rows. */
const POINT_SYMBOLS = ['VKF Patientensammelstelle', 'VKF Sanitaetshilfsstelle', 'FW Verwundetennest', 'VKF Sammelstelle', 'VKF Totensammelstelle']

/** Is this a symbol the overview lists – a «Rettung» or a counted collection point? Its card
 *  offers the «Bezeichnung» field (components/ContextPanel), the name of its row here. */
export function countsPersons(symbol: string | undefined): boolean {
  return symbol === appConfig.symbols.rescueName || (!!symbol && POINT_SYMBOLS.includes(symbol))
}

/** One symbol of the overview: a «Rettung» or a counted collection point. */
export interface PersonsRow {
  id: string
  /** the symbol's pack name – the name of a collection point's row */
  symbol: string
  /** persons on the symbol; an unset count is 1, as its card reads (lib/gerettete) */
  n: number
  /** the symbol's «Beschriftung», '' when it has none */
  label: string
  /** the «Geschoss» («1. OG», a span «EG–2. OG»); without one «Karte», or the plan's code on a
   *  Modul sheet */
  where: string
  /** where a tap on the row goes (the «Messungen» rows' anchor) */
  at: MeasuredAt
}

/** The «Rettung» symbols of one Status, under one head. */
export interface PersonsStatusGroup {
  /** the Status as it stands on the first symbol of the group; '' = none set */
  status: string
  /** the head «gerettet»: its persons are not in `open`, and it starts folded shut */
  rescued: boolean
  /** persons under this head */
  n: number
  rows: PersonsRow[]
}

export interface PersonsOverview {
  /** «Rettungen – wo gefunden»: a head per Status, in the order rule above */
  groups: PersonsStatusGroup[]
  /** persons on a «Rettung» that is not «gerettet» – the chip's number */
  open: number
  /** «Sammelstellen – wo sie jetzt sind» */
  points: PersonsRow[]
}

/**
 * The overview of every «Rettung» symbol and counted collection point of the Einsatz.
 *
 * Read off the tactical STORE like the «Messungen» list (lib/readingsList): one object is one row
 * however many surfaces draw it, so a symbol near a linked plan counts once. Inside a head the
 * rows go by «Geschoss» from the top (a span by its top end), a symbol without one last; a tie
 * keeps store order.
 */
export function personsOverview(
  objects: readonly TacticalObject[],
  names: { plan: (planId: string) => string; storey: (floor: number) => string; karte: string },
): PersonsOverview {
  const rescue = appConfig.symbols.rescueName
  const byStatus = new Map<string, { status: string; rows: (PersonsRow & { top?: number })[] }>()
  const points: PersonsRow[] = []
  for (const o of objects) {
    const sheet = o.sheet
    const props: (SymbolProps & { kind?: string }) | undefined = sheet ? sheet.anno : o.entity
    if (!props || props.kind !== 'symbol' || !props.symbol) continue
    if (!countsPersons(props.symbol)) continue
    const isRescue = props.symbol === rescue
    // The storey. On the Gebäude it is the tiles the symbol is drawn on (lib/stackFloors): its
    // range, or its home tile. Elsewhere it is what the symbol's card sets: «Von / Bis Geschoss»
    // (one end or both), or the single badge of an older symbol.
    const stack = sheet?.planId === GEBAEUDE_PLAN_ID ? stackRange(sheet.anno) : undefined
    const badge = sheet ? sheet.anno.storey : o.entity?.floor
    const ends = (stack ? [stack.from, stack.to] : [props.floorFrom ?? props.floorTo ?? badge, props.floorTo ?? props.floorFrom ?? badge]).filter((f) => f != null)
    const [low, top] = ends.length ? [Math.min(...ends), Math.max(...ends)] : []
    const row = {
      id: o.id, symbol: props.symbol, n: props.count ?? 1, label: customLabel(props) ?? '',
      where: low == null || top == null ? (sheet ? names.plan(sheet.planId) : names.karte)
        : low === top ? names.storey(top) : `${names.storey(low)}–${names.storey(top)}`,
      at: sheet
        ? { surface: 'plan' as const, planId: sheet.planId, x: sheet.anno.x ?? 0.5, y: sheet.anno.y ?? 0.5, floor: sheet.anno.floor ?? 0 }
        : { surface: 'map' as const },
    }
    if (!isRescue) { points.push(row); continue }
    const status = props.fields?.[STATUS_FIELD]?.trim() ?? ''
    // «Gerettet» typed by hand is the head «gerettet»: one head per word, whatever its capitals
    const key = status.toLocaleLowerCase('de')
    const group = byStatus.get(key) ?? { status, rows: [] }
    group.rows.push({ ...row, top })
    byStatus.set(key, group)
  }
  const rank = (key: string) => {
    const first = STATUS_FIRST.indexOf(key)
    return first >= 0 ? first : key === RESCUED ? STATUS_FIRST.length + 2 : key === '' ? STATUS_FIRST.length + 1 : STATUS_FIRST.length
  }
  // Array.prototype.sort is stable: a free Status keeps the place of its first symbol in the store
  const groups = [...byStatus].sort(([a], [b]) => rank(a) - rank(b)).map(([key, g]): PersonsStatusGroup => ({
    status: g.status,
    rescued: key === RESCUED,
    n: g.rows.reduce((sum, r) => sum + r.n, 0),
    rows: g.rows.sort((a, b) => (a.top == null ? Number(b.top != null) : b.top == null ? -1 : b.top - a.top)).map(({ top: _top, ...r }) => r),
  }))
  return {
    groups,
    open: groups.reduce((sum, g) => sum + (g.rescued ? 0 : g.n), 0),
    points: points.sort((a, b) => POINT_SYMBOLS.indexOf(a.symbol) - POINT_SYMBOLS.indexOf(b.symbol)),
  }
}
