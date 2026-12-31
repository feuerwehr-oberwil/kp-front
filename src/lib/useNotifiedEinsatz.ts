import { useEffect } from 'react'
import { claimBootNotifyTarget, claimNotifiedEinsatz, handOverNotifyTarget } from './notifyTarget'
import { useSteadyFns } from './useSteadyFns'

/** A tapped notification that names its Einsatz (sw-notify.js · incidentId): `onOpen` opens that one
 *  and shows the target in it. A tap that started the app waits until it is `ready`. */
export function useNotifiedEinsatz(ready: boolean, onOpen: (incidentId: string, target: string) => void) {
  const { open } = useSteadyFns({ open: onOpen })
  useEffect(() => {
    const claim = () => {
      const tapped = ready ? claimNotifiedEinsatz() : null
      if (tapped) open(tapped.incidentId, tapped.target)
    }
    claim()
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined
    const onMsg = (e: MessageEvent) => {
      const { type, target, incidentId } = (e.data ?? {}) as { type?: unknown; target?: unknown; incidentId?: unknown }
      if (type !== 'kp-notification-click' || typeof target !== 'string' || typeof incidentId !== 'string') return
      handOverNotifyTarget(target, incidentId)
      claim()
    }
    sw?.addEventListener('message', onMsg)
    return () => sw?.removeEventListener('message', onMsg)
  }, [ready, open])
}

/** The browser app's icon shortcuts (vite.config · shortcuts), once the start is `ready`. `log` only
 *  with no Einsatz open: an open one shows its own Verlauf. */
export function useStartShortcuts(ready: boolean, on: { create: () => void; log?: () => void }) {
  const { create, log } = useSteadyFns({ create: on.create, log: () => on.log?.() })
  const noEinsatz = !!on.log
  useEffect(() => {
    if (!ready) return
    if (claimBootNotifyTarget(['neu'])) create()
    if (noEinsatz && claimBootNotifyTarget(['journal'])) log()
  }, [ready, noEinsatz, create, log])
}
