// Warm the device registers on account sign-in, including direct incident launches.
import { useEffect } from 'react'
import { loadAddresses } from './stationAddresses'
import { loadBuildings } from './stationBuildings'

export function useRegisterWarmup(account: string | null) {
  useEffect(() => {
    if (!account) return
    const prepare = () => {
      if (navigator.onLine) void Promise.allSettled([loadAddresses(), loadBuildings()])
    }
    prepare()
    window.addEventListener('online', prepare)
    return () => window.removeEventListener('online', prepare)
  }, [account])
}
