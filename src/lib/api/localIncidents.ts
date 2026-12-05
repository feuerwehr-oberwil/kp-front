// An offline incident's creation receipt. Existing incident outboxes hold its edits.
// Until the receipt is acknowledged, dependent requests see the usual transport failure.
import { appConfig } from '../../config/appConfig'
import { ApiError, apiPost, isUnverifiable } from '../api'
import { idbGet, idbUpdate } from '../idb'
import { newId } from '../ids'
import type { IncidentCreate, IncidentFull } from './incidents'

type Receipt = { body: IncidentCreate; meta: IncidentFull }
const key = (owner: string) => `kp-front-create-${owner}`
let owner: string | null = null
let receipts: Receipt[] = []
let loaded = Promise.resolve()
const errors = new Map<string, string>()
const listeners = new Set<() => void>()
const sending = new Map<string, Promise<void>>()
function changed() { for (const cb of listeners) cb() }
export function subscribeCreates(cb: () => void) {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

/** Restore only the signed-in editor's outstanding creates. */
export function setCreateOwner(next: string | null) {
  if (next === owner) return
  if (owner) window.removeEventListener('online', flushCreates)
  owner = next
  if (next) window.addEventListener('online', flushCreates)
  receipts = []
  errors.clear()
  changed()
  loaded = next ? idbGet<Receipt[]>(key(next)).then(rows => {
    if (next === owner) { receipts = rows ?? []; changed() }
  }) : Promise.resolve()
}

export function localIncident(id: string) {
  return receipts.find(r => r.meta.id === id)?.meta
}

export function createStatus(id: string) {
  return localIncident(id) ? errors.get(id) ?? appConfig.copy.journal.delivery.onlyHere : null
}

export async function localIncidentList() {
  await loaded
  return receipts.map(r => r.meta)
}

export async function createOrKeep(body: IncidentCreate) {
  const id = newId('incident')
  const withId = { ...body, id }
  const author = owner
  try {
    if (navigator.onLine !== false || !author) return await apiPost<IncidentFull>('/api/incidents', withId, author ? { 'X-Create-Owner': author } : undefined)
  } catch (err) {
    if (!isUnverifiable(err) || !author) throw err
  }
  await loaded
  if (!author || author !== owner) throw new ApiError(403, appConfig.copy.errors.httpForbidden)
  const at = new Date().toISOString()
  const meta: IncidentFull = {
    id, title: body.title, type: body.type ?? null, priority: body.priority ?? null, text: body.text ?? null,
    address: body.address ?? null, lat: body.lat ?? null, lng: body.lng ?? null, started_at: body.started_at ?? at,
    status: 'offen', is_archived: false, is_exercise: body.is_exercise ?? false, source: 'manual', source_ref: null,
    divera_id: null, auto_opened: false, closed_at: null, report_done_at: null, workspace_rev: 0,
    created_by: author, created_at: at, updated_at: at, details_json: body.details_json ?? null, map_workspace_json: null,
  }
  const receipt = { meta, body: withId }
  if (!await idbUpdate<Receipt[]>(key(author), rows => [...(rows ?? []), receipt])) {
    throw new ApiError(507, appConfig.copy.incidentSwitcher.badgeStorage)
  }
  if (author !== owner) throw new ApiError(403, appConfig.copy.errors.httpForbidden)
  receipts = [...receipts, receipt]
  changed()
  return meta
}

/** Concurrent reconnects join one POST. Only an acknowledgement can retire a receipt. */
async function publish(receipt: Receipt) {
  const author = owner
  if (!author || receipt.meta.created_by !== author) return
  try {
    await apiPost<IncidentFull>('/api/incidents', receipt.body, { 'X-Create-Owner': author })
    if (author !== owner) return
    const id = receipt.meta.id
    if (await idbUpdate<Receipt[]>(key(author), rows => rows?.filter(r => r.meta.id !== id) ?? null)) {
      if (author !== owner) return
      receipts = receipts.filter(r => r.meta.id !== id)
      errors.delete(id)
      changed()
    }
  } catch (err) {
    if (owner === author && !isUnverifiable(err)) {
      errors.set(receipt.meta.id, err instanceof ApiError ? err.detail : appConfig.copy.incidentSwitcher.badgeError)
      changed()
    }
  }
}

export async function flushCreates() {
  await loaded
  if (!receipts.length || navigator.onLine === false) return
  for (const receipt of receipts) {
    const id = receipt.meta.id
    if (!sending.has(id)) sending.set(id, publish(receipt).finally(() => sending.delete(id)))
    await sending.get(id)
  }
}

/** Keep child requests in their native retry paths until creation has committed. */
export function waitingForCreate(path: string) {
  return receipts.length > 0 && !!localIncident(/^\/api\/incidents\/([^/?]+)/.exec(path)?.[1] ?? '')
}
