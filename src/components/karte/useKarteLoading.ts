// «Karte & Objekte» — what the map still waits for (docs/karte-objekte.md · «What is loading»): the pill under
// the bar at a slow start, and each row's word in Ebenen.

import { useState } from 'react'
import { appConfig } from '../../config/appConfig'
import { fillTemplate } from '../../lib/format'
import { HELD_REGISTERS } from '../../lib/api/stationReference'
import { useLayerData } from '../../lib/layerData'
import { useLate } from '../../lib/useLate'
import type { LayerDef } from '../../types'
import { OBJECTS_ROW, UNDERGROUND_ROW } from './useKarteLayers'

/** `held`: on this device · `missing`: not on it, or not to be had. Only the phone apps keep a station's layers on
 *  purpose, so only there a row says `held`. */
export type RowState = 'held' | 'loading' | 'missing'

/** A start that is done sooner shows no sign. */
const PILL_AFTER_MS = 800
/** A map that cannot start, or a download that hangs, ends the sign here; Ebenen still says what is loading. */
const PILL_MAX_MS = 30_000

/** The words of the start's pill: the first thing that is still on its way, null when there is none or the start
 *  is younger than PILL_AFTER_MS. Once everything was there it is over for this mount: a layer switched on
 *  later says so in its own row. */
export function useStartPill({ mapDrawn, objects, underground, vehicles, layers }: {
  mapDrawn: boolean
  /** still asked for, and its row is on */
  objects: boolean
  underground: boolean
  vehicles: boolean
  layers: readonly LayerDef[]
}): string | null {
  const C = appConfig.copy.karte
  const loads = useLayerData()
  const late = useLate(true, PILL_AFTER_MS)
  const tooLong = useLate(true, PILL_MAX_MS)
  const layer = layers.find((l) => !l.base && l.visible && loads.get(l.id)?.state === 'loading')
  const name = objects ? C.layerObjects : underground ? C.layerUnderground : layer ? layer.label : vehicles ? appConfig.copy.layerPanel.builtin.fahrzeuge : null
  const words = !mapDrawn ? C.loadingMap : name && fillTemplate(C.loadingLayer, { name })
  const [over, setOver] = useState(false)
  if (!over && (!words || tooLong)) setOver(true)
  return late && !over ? words : null
}

/** Each Ebenen row's word. `objects` and `under` are what the map has of them; `held` is the device's own count
 *  (lib/useHeldLayers) and the only source of `held`. */
export function rowStates({ held, objects, under, vehicles }: {
  held: ReadonlyMap<string, 'held' | 'missing'>
  objects: 'loading' | 'ok' | 'none'
  under: 'loading' | 'ok' | 'none' | undefined
  /** the live positions are still asked for */
  vehicles: boolean
}): ReadonlyMap<string, RowState> {
  const out = new Map<string, RowState>(held)
  const say = (id: string, state: RowState | undefined) => { if (state) out.set(id, state) }
  say(OBJECTS_ROW, objects === 'loading' ? 'loading' : objects === 'none' ? 'missing' : held.get(HELD_REGISTERS.objects))
  // `none`: the station has no such register, and its row says so
  if (under !== 'none') say(UNDERGROUND_ROW, under === 'loading' ? 'loading' : held.get(HELD_REGISTERS.underground))
  if (vehicles) say(appConfig.gps.layerId, 'loading')
  return out
}
