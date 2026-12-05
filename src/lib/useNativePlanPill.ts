// The browser precache excludes native plan tools. Keep the station map usable
// when their chunk is missing on the first visit in flight mode. Retry on reconnect.
import { useEffect, useState, type ComponentType } from 'react'

type Pill = ComponentType<{ phone: boolean }>

export function useNativePlanPill(native: boolean, load: () => Promise<{ default: Pill }>, fallback: Pill) {
  const [component, setComponent] = useState<Pill>(() => fallback)
  useEffect(() => {
    if (!native) return
    let mounted = true
    const prepare = () => {
      void load().then(({ default: pill }) => { if (mounted) setComponent(() => pill) }, () => {})
    }
    prepare()
    window.addEventListener('online', prepare)
    return () => { mounted = false; window.removeEventListener('online', prepare) }
  }, [native, load])
  return component
}
