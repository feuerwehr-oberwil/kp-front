import { useEffect, useRef } from 'react'
import { arrivalTone } from './alarm'
import { alarmedAt } from './diveraDismiss'
import { newsAt } from './incidentAlerts'
import type { DiveraAlarm, IncidentMeta } from './incidents'

/**
 * Ring the «Neuer Alarm» tone once when a new alarm row arrives (owner pick UX journeys B3·7,
 * 25.11.2026). App hands in the key of the alarm row on the strip – `alarm:<divera_id>` for an
 * untaken dispatch, `incident:<id>` for an Einsatz that opened by itself – and whether this
 * device rings now: on the Karte home, not inside an Einsatz.
 *
 * Every key is rung for at most once per page, and a key seen while `ring` was false counts as
 * seen: walking from the Einsatz back to the Karte must not ring an alarm that is already on
 * the strip. A row that is there at boot rings nothing either – the audio is still locked then,
 * and the first tap only arms it.
 */
export function useArrivalTone(key: string | null, ring: boolean): void {
  const seen = useRef(new Set<string>())
  useEffect(() => {
    if (key == null || seen.current.has(key)) return
    seen.current.add(key)
    if (ring) arrivalTone()
  }, [key, ring])
}

/**
 * The one arrival this device announces, rung for and named in the Meldeleiste alike: of the
 * untaken dispatch and the Einsatz that opened by itself, the one that went out last. An older
 * alarm that reached the board late must not hide the Einsatz of a minute ago; it stays in the
 * lists and comes forward when that row is gone. At the same time the dispatch: it waits for a
 * decision. App shows the row of the kind this returns.
 */
export function useArrival(alarm: DiveraAlarm | null | undefined, incident: IncidentMeta | null, ring: boolean): 'alarm' | 'incident' | null {
  const kind = alarm && !(incident && newsAt(incident) > Date.parse(alarmedAt(alarm))) ? 'alarm' : incident ? 'incident' : null
  useArrivalTone(kind === 'alarm' ? `alarm:${alarm?.divera_id}` : kind === 'incident' ? `incident:${incident?.id}` : null, ring)
  return kind
}
