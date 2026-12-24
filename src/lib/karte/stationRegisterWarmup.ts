// Warm the device registers on account sign-in, including direct incident launches.
import { useEffect } from 'react'
import { onReachable } from '../connectivity'
import { onLinkPage } from '../linkMode'
import { loadAddresses } from './stationAddresses'
import { loadBuildings } from './stationBuildings'

export function useRegisterWarmup(account: string | null) {
  useEffect(() => {
    // an Einsatz-Link opened on a signed-in device is the link's page: it stores no register
    if (!account || onLinkPage()) return
    const prepare = () => {
      if (navigator.onLine) void Promise.allSettled([loadAddresses(), loadBuildings()])
    }
    prepare()
    // …and again each time the server answers after it could not be reached
    return onReachable(prepare)
  }, [account])
}
