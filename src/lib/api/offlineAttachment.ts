// «Original als Beilage sichern». Only the selected server Einsatz is open. Acquire the offline
// Einsatz's edit lock, snapshot its owner's queues and keep them until the server confirms both ids.
// An unanswered upload stays with one Einsatz until the server confirms success or refusal.
import type { SymbolLibrary } from '../../types'
import { incident as demoIncident } from '../../data/demoIncident'
import { ApiError, apiUpload } from '../api'
import { MAX_FILE_UPLOAD_BYTES } from '../audioImport'
import { auditSlot, type StoredAuditEvents } from '../auditEventStore'
import { deploymentDefaultCenter } from '../deploymentConfig'
import { idbGet, idbKeys, idbRead, isStorageDegraded } from '../idb'
import { journalSlot } from '../journalSlots'
import { chronological, foldJournalRows, type Persisted } from '../journalStore'
import { buildKrokiPayload } from '../krokiPayload'
import { isMediaQueueDurable, bytesKey, keyFor as mediaSlot, type StoredMediaItem } from '../mediaQueue'
import { capturesQueued, incidentLockName } from '../tabLock'
import { SYMBOLS_CACHE_KEY } from '../useSymbols'
import { rowText } from '../verlauf'
import { deriveInitial, sanitizeWorkspace } from '../workspace'
import type { IncidentCreate, IncidentFull } from './incidents'
import type { AttachOutcome } from './localIncidents'
import type { Out } from './wire'
import { cacheKey } from './workspaceCacheOwner'
import type { CacheEntry } from './workspaceSync'

type Commit = (
  step: 'pin' | 'release' | 'finish', snapshot: ReadonlyMap<string, unknown>, freshMatches?: unknown,
) => Promise<boolean>

/** Print the original scene. Neither the current Einsatz nor its selected map position belongs here. */
async function originalMap(meta: IncidentFull, entry: CacheEntry | null) {
  const { ws, dropped, newerSchema } = sanitizeWorkspace(entry?.workspace)
  if (dropped || newerSchema) throw new Error('Unsupported workspace')
  const { doc, layers, trupps } = deriveInitial(ws, meta.id, {}, meta.type)
  if (!doc.entities.length && !doc.drawings.length && (meta.lat == null || meta.lng == null)) return null
  const pack = await idbGet<SymbolLibrary>(SYMBOLS_CACHE_KEY)
  return buildKrokiPayload({
    ...doc, layers, trupps,
    byName: Object.fromEntries((pack?.symbols ?? []).map(s => [s.name, s.svg])),
    center: meta.lng != null && meta.lat != null && (meta.lng || meta.lat)
      ? [meta.lng, meta.lat] : deploymentDefaultCenter() ?? demoIncident.center,
  })
}

/** Read a complete, owner-scoped original. A failed read must never become an empty Beilage. */
async function original(source: IncidentCreate, meta: IncidentFull, owner: string) {
  const id = meta.id
  const identity = owner + ':login'
  const slots = new Map<string, unknown>()
  async function read<T>(key: string) {
    const result = await idbRead<T>(key)
    if (!result.ok) throw result.error
    slots.set(key, result.value)
    return result.value
  }
  const [map, log, audit, queue, parked] = await Promise.all([
    read<CacheEntry>(cacheKey(id)), read<Persisted>(journalSlot(id, identity)),
    read<StoredAuditEvents>(auditSlot(id, identity)), read<StoredMediaItem[]>(mediaSlot(id)),
    idbKeys(cacheKey(id) + '::'),
  ])
  // A never-published Einsatz has no server rows, uploaded media or refused workspace slices.
  if (!parked.ok || parked.value?.length || (map && (map.owner !== owner || !map.workspace))
    || log?.rows.length || log?.sent?.length || !isMediaQueueDurable(id) || isStorageDegraded()) return null
  const journal = log ? [...log.outbox, ...(log.dead ?? []), ...(log.refused ?? [])] : []
  const lines = chronological(foldJournalRows(journal)).reverse().map(r => ({
    id: r.id, at: r.at ?? r.t, text: rowText(r),
  }))
  const form = new FormData()
  const media = []
  let bytes = 0
  for (const item of queue ?? []) {
    if (item.owner !== identity || item.incidentId !== id || item.status === 'uploaded' || !item.rev) return null
    // as a slot of the snapshot too, so the bytes go with the queue once the server has them
    const blob = 'blob' in item ? item.blob : await read<Blob>(bytesKey(item))
    if (!blob?.size) return null
    const { rowId, kind, filename, createdAt, rev, slot, target } = item
    media.push({ rowId, kind, filename, createdAt, rev, slot, target })
    bytes += blob.size
    form.append('files', blob, filename)
  }
  const payload = JSON.stringify({
    source, owner, started_at: meta.started_at, workspace: map?.workspace ?? null,
    journal, audit, media, lines, kroki: await originalMap(meta, map),
  })
  form.append('payload', payload)
  // Reject before pinning. The multipart parser can refuse the field before it sees either id.
  const tooLarge = bytes > MAX_FILE_UPLOAD_BYTES || new Blob([payload]).size > 16 * 1024 * 1024
  return { form, slots, tooLarge }
}

export async function saveAttachment(
  source: IncidentCreate, meta: IncidentFull, owner: string, target: string, retry: boolean, commit: Commit,
): Promise<AttachOutcome> {
  async function send(): Promise<AttachOutcome> {
    if (!await capturesQueued(meta.id)) return 'locked'
    const snapshot = await original(source, meta, owner)
    if (!snapshot) return 'storage'
    if (snapshot.tooLarge && !retry) return 'refused'
    if (!await commit('pin', snapshot.slots)) return 'storage'
    try {
      const ack = await apiUpload<Out<'OfflineAttachmentOut'>>(
        `/api/incidents/${encodeURIComponent(target)}/offline-attachment`, snapshot.form)
      if (ack.source_id !== meta.id || ack.incident_id !== target) return 'retry'
      return await commit('finish', snapshot.slots) ? 'attached' : 'storage'
    } catch (e) {
      if (!(e instanceof ApiError)) return 'retry'
      // A proxy or login error says nothing about the previous upload. Only the server
      // checks for a concurrent receipt before it marks a refusal for these two ids.
      const stale = e.status === 409 && e.code === 'stale_match'
      const unfiled = e.code === 'offline_not_filed' && e.data?.source_id === meta.id && e.data.incident_id === target
      if (!stale && !unfiled && (retry || e.status < 400 || e.status >= 500 || e.status === 408)) return 'retry'
      return await commit('release', snapshot.slots, stale ? e.data?.matches : undefined) ? 'refused' : 'storage'
    }
  }
  return navigator.locks
    ? navigator.locks.request(incidentLockName(meta.id), { ifAvailable: true }, lock => lock ? send() : 'locked')
    : send()
}
