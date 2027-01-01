import { useEffect, useRef, useState } from 'react'
import type { BoardAnno, BoardTool } from '../types'
import { busiestStorey, houseMarks, type House } from './house'
import { incidentPrefStore } from './incidentPrefStore'
import { useLatest } from './useLatest'

/** The storey this device has open in the house, per incident; nothing stored = the sheets. A way of
 *  looking, like a folded storey (lib/floorPrefs), so it never reaches the server. */
const store = incidentPrefStore<number>({
  key: (incidentId) => `kp.house.${incidentId}`,
  parse: (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined),
})

/** The two faces of the Gebäude on this device: the storey open in the house, or null for «Blätter». A
 *  storey this building does not have gives way to the one with the most marks – once: it stays open
 *  while marks arrive on another. */
export function useHouseFace(incidentId: string | undefined, house: House | null, annos: readonly BoardAnno[]): [number | null, (storey: number | null) => void] {
  const [shown, setShown] = useState(() => ({ incidentId, storey: incidentId ? store.read(incidentId) ?? null : null }))
  // another Einsatz in the same board: its own face
  if (shown.incidentId !== incidentId) setShown({ incidentId, storey: incidentId ? store.read(incidentId) ?? null : null })
  else if (house && shown.storey != null && !house.storeys.some((st) => st.floor === shown.storey)) setShown({ incidentId, storey: busiestStorey(house, houseMarks(house, annos)) })
  return [shown.storey, (storey) => {
    setShown({ incidentId, storey })
    if (!incidentId) return
    if (storey == null) store.clear(incidentId)
    else store.write(incidentId, storey)
  }]
}

/**
 * An armed tool leaves the house: the sheet it works on comes up. «Symbol» is only a visit to the sheet –
 * once it is put down and nothing is selected any more, `comeBack` gets the symbols that were not there
 * before, and the house shows where they stand. Any other tool stays on the sheet, and so does a visit that
 * `stay` ended.
 */
export function useHouseSwitch({ tool, shown, settled, annos, leave, comeBack }: {
  tool: BoardTool
  /** the house is the face that is shown */
  shown: boolean
  /** no tool is armed and nothing is selected */
  settled: boolean
  annos: readonly BoardAnno[]
  leave: () => void
  comeBack: (placed: BoardAnno[]) => void
}): { stay: () => void } {
  /** the marks there were when the visit began */
  const visit = useRef<ReadonlySet<string> | null>(null)
  const now = useLatest({ annos, leave, comeBack })
  const armed = tool !== 'pan'
  useEffect(() => {
    if (!armed) return
    if (shown) { visit.current = tool === 'symbol' ? new Set(now.current.annos.map((a) => a.id)) : null; now.current.leave() }
    else if (tool !== 'symbol') visit.current = null
  }, [armed, shown, tool, now])
  useEffect(() => {
    const before = visit.current
    if (!settled || !before) return
    visit.current = null
    now.current.comeBack(now.current.annos.filter((a) => a.kind === 'symbol' && !before.has(a.id)))
  }, [settled, now])
  return { stay: () => { visit.current = null } }
}
