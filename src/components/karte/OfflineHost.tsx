import { lazy, Suspense, type ReactNode } from 'react'
import { useOfflinePage } from '../../lib/openOfflineScreen'
import { useCoveringPage } from '../../lib/overlays/layer'

const Screen = lazy(() => import('./OfflineScreen'))

/** Keep the map and its ongoing sync mounted when the device screen opens. */
export function OfflineHost({ children }: { children?: ReactNode }) {
  const [open, setOpen, takeRetryRequest] = useOfflinePage()
  useCoveringPage(open)
  return <><div style={{ display: 'contents' }} inert={open} data-covered={open || undefined}>{children}</div>
    {open && <Suspense fallback={null}><Screen takeRetryRequest={takeRetryRequest} onClose={() => setOpen(false)} /></Suspense>}
  </>
}
