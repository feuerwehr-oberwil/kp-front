import { useEffect, useState } from 'react'
import type { BoardAnno } from '../types'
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

/** What goes with the switch: its view is fetched while it is only offered, so a tap finds it here, and
 *  an armed tool leaves the house for good – the sheet it works on comes up and stays. */
export function useHouseSwitch({ offered, warm, leaving, leave }: { offered: boolean; warm: () => Promise<unknown>; leaving: boolean; leave: () => void }): void {
  useEffect(() => { if (offered) void warm().catch(() => {}) }, [offered, warm])
  const now = useLatest(leave)
  useEffect(() => { if (leaving) now.current() }, [leaving, now])
}
