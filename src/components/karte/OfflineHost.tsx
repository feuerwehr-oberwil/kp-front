import { lazy, Suspense, useCallback, useState, type ReactNode } from 'react'
import type { LabEntry } from '../../lib/native/iosLab'
import { useOfflinePage } from '../../lib/openOfflineScreen'
import { useLabEntry } from '../../lib/useLabEntry'

const Screen = lazy(() => import('./OfflineScreen'))
const Lab = lazy(() => import('./IosLabScreen'))

/** Keep the map and its ongoing sync mounted when the device screen opens. */
export function OfflineHost({ children }: { children?: ReactNode }) {
  const [page, setPage, takeRetryRequest] = useOfflinePage()
  const [entry, setEntry] = useState<LabEntry>()
  useLabEntry(useCallback(next => { setEntry(next); setPage('lab') }, [setPage]))
  const lab = page === 'lab'
  return <><div style={{ display: 'contents' }} inert={page !== null}>{children}</div>
    {lab && <Suspense fallback={null}><Lab key={entry?.at} entry={entry} onClose={() => { setEntry(undefined); setPage(null) }} /></Suspense>}
    {page && !lab && <Suspense fallback={null}><Screen takeRetryRequest={takeRetryRequest} setup={page === 'setup'} onSetup={() => setPage('setup')}
    onDetails={() => setPage('details')} onClose={() => setPage(null)} /></Suspense>}
  </>
}
