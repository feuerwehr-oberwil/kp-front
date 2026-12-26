// The phone apps' tools for this device are a chunk of their own. Keep the station map usable when it is
// missing on the first visit in flight mode. Retry on reconnect.
import { useEffect, type ComponentType, type Dispatch, type SetStateAction } from 'react'

export function useNativePlanPill<P>(native: boolean, load: () => Promise<{ default: ComponentType<P> }>, setComponent: Dispatch<SetStateAction<ComponentType<P>>>) {
  useEffect(() => {
    if (!native) return
    let mounted = true
    const prepare = () => {
      void load().then(({ default: part }) => { if (mounted) setComponent(() => part) }, () => {})
    }
    prepare()
    window.addEventListener('online', prepare)
    return () => { mounted = false; window.removeEventListener('online', prepare) }
  }, [native, load, setComponent])
}
