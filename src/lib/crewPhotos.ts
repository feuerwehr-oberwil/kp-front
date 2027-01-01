import { useEffect, useSyncExternalStore } from 'react'
import { ApiError, apiRequestRaw, throwResponseError } from './api'
import { cacheOwner, ownerChanged, ownerEpoch } from './api/workspaceCacheOwner'
import type { Out } from './api/wire'
import { onLinkPage } from './linkMode'

/** base64 JPEGs by person id */
type CrewPhotos = Out<'CrewPhotosOut'>['photos']
type Held = { photos: CrewPhotos; etag?: string }

const NOTHING: Held = { photos: {} }
/** as often as the Mannschaft beside them (lib/usePersonnel) */
const REFRESH_MS = 5 * 60_000

// ⚠️ In memory only: a photo is never written to the device, so «Abmelden» leaves none behind.
let held = NOTHING
const readers = new Set<() => void>()
const hold = (next: Held) => { held = next; for (const reader of readers) reader() }
ownerChanged.add(() => hold(NOTHING))

/** the sign-in the request under way belongs to (ownerEpoch) */
let asking: number | null = null

async function refresh() {
  const epoch = ownerEpoch
  if (!cacheOwner || onLinkPage() || asking === epoch || document.visibilityState !== 'visible') return
  asking = epoch
  try {
    const res = await apiRequestRaw('/api/personnel/photos', { cache: 'no-store', headers: held.etag ? { 'If-None-Match': held.etag } : {} })
    if (res.status === 304) return
    if (!res.ok) return await throwResponseError(res)
    const { photos } = await res.json() as Out<'CrewPhotosOut'>
    // an answer to somebody who has signed out meanwhile is not the next person's
    if (epoch === ownerEpoch) hold({ photos, etag: res.headers.get('ETag') ?? undefined })
  } catch (e) {
    // no answer: what is held stays. A refusal: it goes
    if (e instanceof ApiError && (e.status === 401 || e.status === 403) && epoch === ownerEpoch) hold(NOTHING)
  } finally { if (asking === epoch) asking = null }
}

const subscribe = (reader: () => void) => { readers.add(reader); return () => { readers.delete(reader) } }

/**
 * The crew's small photos beside the names in the Anwesenheit (backend · api/personnel_photos), one
 * answer for the whole crew. Asked for when the Anwesenheit opens, kept in memory while the app runs
 * and the same account is signed in; without a network after a start there are none. ⚠️ A link page
 * never gets them, whoever the device is signed in as.
 */
export function useCrewPhotos(): CrewPhotos {
  useEffect(() => {
    const ask = () => { void refresh() }
    ask()
    const timer = setInterval(ask, REFRESH_MS)
    window.addEventListener('online', ask)
    document.addEventListener('visibilitychange', ask)
    return () => {
      clearInterval(timer)
      window.removeEventListener('online', ask)
      document.removeEventListener('visibilitychange', ask)
    }
  }, [])
  return useSyncExternalStore(subscribe, () => held.photos)
}
