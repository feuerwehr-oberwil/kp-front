// Keep the station's two lists (addresses, buildings) on the device: from the account sign-in on,
// also when an Einsatz is opened directly.
import { useEffect } from 'react'
import { ApiError } from '../api'
import { onReachable } from '../connectivity'
import { idbGet, idbKeys, idbSet, type ReadThroughSource } from '../idb'
import { onLinkPage } from '../linkMode'
import { ADDRESSES_CACHE, loadAddressRegister } from './stationAddresses'
import { BUILDINGS_CACHE, loadBuildings } from './stationBuildings'

const HOUR_MS = 3_600_000

/** Ask for one list, unless the server answered for it in the last day (the last hour while the
 *  device holds none: the station has none, or its first import still runs). */
async function refresh(key: string, load: () => Promise<{ source: ReadThroughSource } | undefined>) {
  const [answered, held] = await Promise.all([idbGet<number>(`${key}-answered`), idbKeys(key)])
  const wait = held.ok && held.value?.includes(key) ? 24 * HOUR_MS : HOUR_MS
  if (answered && Math.abs(Date.now() - answered) < wait) return
  try {
    if ((await load())?.source === 'cache') return
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) return
  }
  await idbSet(`${key}-answered`, Date.now())
}

let warming: Promise<unknown> | undefined

/** Both lists on this device, asked for once a day: the server renews them weekly, and reading and
 *  storing them again stops a slow phone for about 0.3 s. Callers at the same time share one run. */
export async function warmRegisters(): Promise<void> {
  if (!navigator.onLine) return
  warming ??= Promise.all([refresh(ADDRESSES_CACHE, loadAddressRegister), refresh(BUILDINGS_CACHE, loadBuildings)])
    .finally(() => { warming = undefined })
  await warming
}

export function useRegisterWarmup(account: string | null) {
  useEffect(() => {
    // an Einsatz-Link opened on a signed-in device is the link's page: it stores no register
    if (!account || onLinkPage()) return
    void warmRegisters()
    // …and again each time the server answers after it could not be reached
    return onReachable(() => { void warmRegisters() })
  }, [account])
}
