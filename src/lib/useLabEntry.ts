import { useEffect } from 'react'
import type { LabEntry } from './native/iosLab'
import { hasIosLab } from './nativePlatform'

/** A test alarm's «Öffnen», the widget or the control brought the app to the front, or started it.
 *  Loads the bridge only in the lab build. */
export function useLabEntry(onEntry: (entry: LabEntry) => void): void {
  useEffect(() => {
    if (!hasIosLab()) return
    const listening = import('./native/iosLab').then(({ iosLab }) => iosLab.addListener('opened', onEntry))
    return () => void listening.then(handle => handle.remove())
  }, [onEntry])
}
