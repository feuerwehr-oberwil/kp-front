import { useEffect } from 'react'
import { isNativeApp } from '../nativePlatform'
import { useSteadyFns } from '../useSteadyFns'

export type ShortcutTarget = 'karte' | 'offline' | 'einsatz'

/** Accept only the explicit launcher intents declared in Android's shortcuts.xml. */
export function shortcutTarget(url: string): ShortcutTarget | undefined {
  switch (url) {
    case 'ch.kpfront.app://shortcut/karte': return 'karte'
    case 'ch.kpfront.app://shortcut/offline': return 'offline'
    case 'ch.kpfront.app://shortcut/einsatz': return 'einsatz'
  }
}

/** BridgeActivity forwards its launch intent through onNewIntent too. The App plugin
 * retains those URL events until the signed-in UI attaches its listener. */
export function useLauncherShortcuts(ready: boolean, onOpen: (target: ShortcutTarget) => void) {
  const { open } = useSteadyFns({ open: onOpen })
  useEffect(() => {
    if (!ready || !isNativeApp()) return
    let active = true
    const subscription = Promise.all([import('@capacitor/core'), import('@capacitor/app')])
      .then(([{ Capacitor }, { App }]) => {
        if (!active || Capacitor.getPlatform() !== 'android') return
        return App.addListener('appUrlOpen', ({ url }) => {
          const target = shortcutTarget(url)
          if (active && target) open(target)
        })
      })
    return () => {
      active = false
      void subscription.then(handle => handle?.remove())
    }
  }, [ready, open])
}
