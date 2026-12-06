import { lazy, Suspense, type ReactNode } from 'react'
import { useOfflinePage } from '../../lib/openOfflineScreen'

const Screen = lazy(() => import('./OfflineScreen'))

/** Keep the map and its ongoing sync mounted when the device screen opens. */
export function OfflineHost({ children }: { children?: ReactNode }) {
  const [page, setPage] = useOfflinePage()
  return <><div style={{ display: 'contents' }} inert={page !== null}>{children}</div>
    {page && <Suspense fallback={null}><Screen setup={page === 'setup'} onSetup={() => setPage('setup')}
    onDetails={() => setPage('details')} onClose={() => setPage(null)} /></Suspense>}
  </>
}
