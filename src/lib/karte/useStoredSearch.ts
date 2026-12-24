// What the search finds on this device without a network, for the Einsatz's offline list
// (components/panels/OfflineReadiness).
import { useEffect, useState } from 'react'
import { storedStationObjects } from '../api/stationReference'
import { onLinkPage } from '../linkMode'
import { loadAddresses, storedAddresses } from './stationAddresses'

/** Undefined until the device has answered. Asked anew each time `active` turns on (the list does it
 *  after every download): the object list can hold large footprints. A link's page never searches the
 *  station's lists, so there nothing is held. */
export function useStoredSearch(active: boolean) {
  const [held, setHeld] = useState<{ objects: boolean; addresses: number }>()
  useEffect(() => {
    if (!active) return
    let alive = true
    const probe = async () => {
      const [objects, register] = onLinkPage() ? [] : await Promise.all([storedStationObjects(), storedAddresses()])
      if (alive) setHeld({ objects: !!objects, addresses: register?.rows.length ?? 0 })
    }
    // …and once more when the addresses have come: right after a login they are still on their way
    void probe().then(async () => {
      if (!alive || !navigator.onLine || onLinkPage()) return
      await loadAddresses().catch(() => {})
      if (alive) await probe()
    })
    return () => { alive = false }
  }, [active])
  return held
}
