import { lazy, Suspense, useCallback, type ReactNode } from 'react'
import { useOfflinePage } from '../../lib/openOfflineScreen'
import { useAlarmOpened } from '../../lib/useAlarmOpened'

const Screen = lazy(() => import('./OfflineScreen'))
const Lab = lazy(() => import('./IosLabScreen'))

/** Keep the map and its ongoing sync mounted when the device screen opens. */
export function OfflineHost({ children }: { children?: ReactNode }) {
  const [page, setPage, takeRetryRequest] = useOfflinePage()
  useAlarmOpened(useCallback(() => setPage('labAlarm'), [setPage]))
  const lab = page === 'lab' || page === 'labAlarm'
  return <><div style={{ display: 'contents' }} inert={page !== null}>{children}</div>
    {lab && <Suspense fallback={null}><Lab key={page} start={page === 'labAlarm' ? 'alarm' : undefined} onClose={() => setPage(null)} /></Suspense>}
    {page && !lab && <Suspense fallback={null}><Screen takeRetryRequest={takeRetryRequest} setup={page === 'setup'} onSetup={() => setPage('setup')}
    onDetails={() => setPage('details')} onClose={() => setPage(null)} /></Suspense>}
  </>
}
