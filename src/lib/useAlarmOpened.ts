import { useEffect } from 'react'
import { hasIosLab } from './nativePlatform'

/** «Öffnen» on a test alarm, also when it started the app. Loads the bridge only in the lab build. */
export function useAlarmOpened(onOpened: () => void): void {
  useEffect(() => {
    if (!hasIosLab()) return
    const listening = import('./native/iosLab').then(({ iosLab }) => iosLab.addListener('opened', onOpened))
    return () => void listening.then(handle => handle.remove())
  }, [onOpened])
}
