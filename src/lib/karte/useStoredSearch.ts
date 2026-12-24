// What the search finds on this device without a network, for the Einsatz's offline list
// (components/panels/OfflineReadiness).
import { useEffect, useState } from 'react'
import { storedStationObjects } from '../api/stationReference'
import { onReachable } from '../connectivity'
import { onLinkPage } from '../linkMode'
import { storedAddresses } from './stationAddresses'
import { warmRegisters } from './stationRegisterWarmup'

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
    // …and once more when the addresses have come: after a login, or after a gap, they are on their way
    const arrive = async () => {
      if (!alive || onLinkPage()) return
      await warmRegisters()
      const register = await storedAddresses()
      if (alive) setHeld((now) => now && { ...now, addresses: register?.rows.length ?? 0 })
    }
    void probe().then(arrive)
    const stop = onReachable(() => { void arrive() })
    return () => { alive = false; stop() }
  }, [active])
  return held
}
