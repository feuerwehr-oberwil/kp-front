// An offline incident's creation receipt. Existing incident outboxes hold its edits.
// Until the receipt is acknowledged, dependent requests see the usual transport failure.
//
// A publish can be HELD (field test 21.12.2026, owner pick «Vor dem Senden prüfen»): the server
// names running Einsätze that may be the same event (backend app/incident_duplicates). The
// receipt keeps them and waits. Only the operator's decision sends it again, and that consent
// names exactly the matches the operator compared. Nothing merges, re-keys or drops the work:
// the outboxes hold it until a separate publish or «Original als Beilage sichern».
// An unanswered attachment stays pinned to one target. Only a matching receipt may retire it.
// A stale target returns the current matches and restores the original for editing.
// A second tab can hold an older list in memory. Each change tells the other tabs, and a publish
// checks the shared receipt first.
import { appConfig } from '../../config/appConfig'
import { ApiError, apiGet, apiPatch, apiPost, isUnverifiable, setCreateQueue } from '../api'
import { commitSnapshot, idbGet, idbUpdate } from '../idb'
import { newId } from '../ids'
import { serverNowIso } from '../serverClock'
import type { IncidentCreate, IncidentFull, IncidentMeta } from './incidents'

/** `{code}` of the hold – mirrors backend app/incident_duplicates · POSSIBLE_DUPLICATE_CODE. */
const POSSIBLE_DUPLICATE_CODE = 'possible_duplicate'

/** A running Einsatz the server named as a possible duplicate, as its list serves it. */
export type DuplicateMatch = IncidentMeta & { has_alarm_text: boolean }
/** An offline Einsatz that waits for the operator: the Einsatz, and what to compare it with. */
type Review = { matches: DuplicateMatch[]; attachingTo?: string }
export type HeldCreate = { incident: IncidentFull; uploading: boolean } & Review
/** How a publish ended. `held`: the server named matches. `unreached`: no answer, try again. */
type PublishOutcome = 'published' | 'held' | 'unreached' | 'refused'

/** `changed`: the form had sent this id before, and this is what the person changed since (createOrKeep) */
type Receipt = { body: IncidentCreate; meta: IncidentFull; review?: Review; changed?: Partial<IncidentCreate> }
export type AttachOutcome = 'attached' | 'retry' | 'refused' | 'locked' | 'storage' | 'offline'
const attaching = new Set<string>()
/** Einsätze the server holds while their receipt still sends its edit: requests need not wait for it */
const made = new Set<string>()
const isReceiptList = (v: unknown): v is Receipt[] => Array.isArray(v)
const key = (owner: string) => `kp-front-create-${owner}`
let owner: string | null = null
let receipts: Receipt[] = []
let held: HeldCreate[] = []
let loaded = Promise.resolve()
const errors = new Map<string, string>()
type CreateListener = (publishedId?: string) => void
const listeners = new Set<CreateListener>()
const sending = new Map<string, Promise<PublishOutcome>>()
function setReceipts(next: Receipt[], publishedId?: string) {
  receipts = next
  setCreateQueue(next.length ? { pendingCreate } : null)
  // one array per change: useSyncExternalStore reads it as its snapshot
  held = next.flatMap(r => r.review ? [{ incident: r.meta, ...r.review, uploading: attaching.has(r.meta.id) }] : [])
  for (const cb of listeners) cb(publishedId)
}

/** The other tabs of this device. `null` where the browser has no channel. */
let tabs: BroadcastChannel | null = null
/** Take a change that is already in the shared store, and tell the other tabs to read it. */
function share(next: Receipt[], publishedId?: string) {
  setReceipts(next, publishedId)
  tabs?.postMessage(publishedId)
}
async function readShared(publishedId?: string) {
  const author = owner
  if (!author) return
  const rows = await idbGet<unknown>(key(author))
  if (author === owner && isReceiptList(rows)) setReceipts(rows, publishedId)
}

/** Only a server acknowledgement supplies an id. Sign-out also empties the queue. */
export function subscribeCreates(cb: CreateListener) {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

/** Restore only the signed-in editor's outstanding creates. */
export function setCreateOwner(next: string | null) {
  if (next === owner) return
  if (owner) window.removeEventListener('online', flushCreates)
  owner = next
  tabs?.close()
  tabs = next && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('kp-front-creates') : null
  if (tabs) tabs.onmessage = (e: MessageEvent<string | undefined>) => void readShared(e.data)
  if (next) window.addEventListener('online', flushCreates)
  errors.clear()
  setReceipts([])
  loaded = next ? idbGet<unknown>(key(next)).then(rows => {
    // a slot that is not a list holds no receipt: a corrupt entry must not throw at sign-in
    if (next === owner) setReceipts(isReceiptList(rows) ? rows : [])
  }) : Promise.resolve()
}

/** Whose creates these are: the signed-in editor, `null` without one. */
export const createOwner = () => owner

export function localIncident(id: string) {
  return receipts.find(r => r.meta.id === id && !r.review?.attachingTo)?.meta
}

/** The offline Einsätze that wait for the operator's decision, oldest first. */
export function heldCreates() {
  return held
}

export function createStatus(id: string) {
  const receipt = receipts.find(r => r.meta.id === id)
  if (!receipt) return null
  return errors.get(id) ?? (receipt.review ? appConfig.copy.duplicateReview.status : appConfig.copy.journal.delivery.onlyHere)
}

export async function localIncidentList() {
  await loaded
  return receipts.filter(r => !r.review?.attachingTo).map(r => r.meta)
}

/** `body.id`: the id the form gave its first attempt, whose answer the page may not have seen. Only
 *  that attempt can have made the Einsatz that stands under it, so it is the answer, with what other
 *  devices changed since. `changed`: what the person changed in the form after that attempt; only
 *  this goes up as an edit. */
export async function createOrKeep(body: IncidentCreate, changed: Partial<IncidentCreate> = {}): Promise<IncidentFull> {
  const id = body.id ?? newId('incident')
  const author = owner
  const earlier = async (inc: IncidentFull) => {
    if (!Object.keys(changed).length) return inc
    // another account signed in during a wait: the edit is not theirs to send
    if (author !== owner) throw new ApiError(403, appConfig.copy.errors.httpForbidden)
    return apiPatch<IncidentFull>(`/api/incidents/${id}`, changed)
  }
  if (body.id) await loaded
  const waiting = body.id && localIncident(id)
  if (waiting) return earlier(waiting)
  const offline = !!author && navigator.onLine === false
  const at = serverNowIso()
  // Keep the time of the start, even with an empty alarm time: a replay without one is refused.
  // Never change a body after the first POST because the server may already have its receipt.
  const withId = { ...body, id, started_at: body.started_at ?? at }
  try {
    if (!offline) return await apiPost<IncidentFull>('/api/incidents', withId, author ? { 'X-Create-Owner': author } : undefined)
  } catch (err) {
    if (body.id && err instanceof ApiError && err.status === 409 && !err.code) return earlier(await apiGet<IncidentFull>(`/api/incidents/${id}`))
    if (!isUnverifiable(err) || !author) throw err
  }
  await loaded
  if (!author || author !== owner) throw new ApiError(403, appConfig.copy.errors.httpForbidden)
  const meta: IncidentFull = {
    id, title: body.title, type: body.type ?? null, priority: body.priority ?? null, text: body.text ?? null,
    address: body.address ?? null, lat: body.lat ?? null, lng: body.lng ?? null, started_at: withId.started_at,
    status: 'offen', is_archived: false, is_exercise: body.is_exercise ?? false, source: 'manual', source_ref: null,
    divera_id: null, auto_opened: false, closed_at: null, report_done_at: null, workspace_rev: 0,
    created_by: author, created_at: at, updated_at: at, details_json: body.details_json ?? null, map_workspace_json: null,
  }
  const receipt: Receipt = { meta, body: withId, ...(body.id && { changed }) }
  // The form can send twice before either answer is lost: one receipt per id. The attempt with the
  // person's changes stands, in whichever order the two fail, with the question it may wait for.
  let kept: Receipt | undefined, next = receipt
  if (!await idbUpdate<Receipt[]>(key(author), rows => {
    kept = rows?.find(r => r.meta.id === id)
    if (kept && (kept.review?.attachingTo || !Object.keys(changed).length)) return
    next = kept?.review ? { ...receipt, review: kept.review } : receipt
    kept = undefined
    return [...(rows ?? []).filter(r => r.meta.id !== id), next]
  })) {
    throw new ApiError(507, appConfig.copy.incidentSwitcher.badgeStorage)
  }
  if (author !== owner) throw new ApiError(403, appConfig.copy.errors.httpForbidden)
  if (kept) return earlier(kept.meta)
  share([...receipts.filter(r => r.meta.id !== id), next])
  return meta
}

/** A closed target can leave no matches. Each remaining card needs an id, title and start. */
function duplicateMatches(matches: unknown): DuplicateMatch[] | null {
  const isMatch = (m: unknown): m is DuplicateMatch =>
    typeof m === 'object' && m !== null && ['id', 'title', 'started_at'].every(field => typeof Reflect.get(m, field) === 'string')
  return Array.isArray(matches) && matches.every(isMatch) ? matches : null
}

/** Concurrent reconnects join one POST. Only an acknowledgement can retire a receipt.
 *  `reviewed`: the matches the operator compared, for a separate Einsatz (`publishSeparately`). */
async function publish(receipt: Receipt, reviewed?: readonly string[]): Promise<PublishOutcome> {
  const author = owner
  if (!author || receipt.meta.created_by !== author) return 'refused'
  const id = receipt.meta.id
  const stored = await idbGet<unknown>(key(author))
  if (owner !== author || !isReceiptList(stored)) return 'refused'
  const current = stored.find(r => r.meta.id === id)
  if (!current || current.meta.created_by !== author) return 'refused'
  const review = current.review
  if (review && (review.attachingTo || !reviewed || review.matches.some(m => !reviewed.includes(m.id)))) {
    setReceipts(receipts.map(r => r.meta.id === id ? current : r))
    return review.attachingTo ? 'refused' : 'held'
  }
  try {
    await apiPost<IncidentFull>('/api/incidents', receipt.body, {
      'X-Create-Owner': author,
      // the server holds an Einsatz opened offline while a running one may be the same event
      'X-Create-Offline': '1',
      ...(reviewed?.length ? { 'X-Create-Reviewed': reviewed.join(',') } : {}),
    }).catch(async (err: unknown) => {
      // the form's first attempt had made it: only what changed since is owed
      if (!receipt.changed || owner !== author || !(err instanceof ApiError) || err.status !== 409 || err.code) throw err
      if (!Object.keys(receipt.changed).length) return
      made.add(id)
      try { await apiPatch(`/api/incidents/${id}`, receipt.changed) } finally { made.delete(id) }
    })
    if (author !== owner) return 'refused'
    // the form can store a corrected attempt while this one is on its way: that one is still owed
    const sent = JSON.stringify(receipt.body)
    let corrected = false
    if (await idbUpdate<Receipt[]>(key(author), rows => {
      corrected = !!rows?.some(r => r.meta.id === id && JSON.stringify(r.body) !== sent)
      return corrected ? undefined : rows?.filter(r => r.meta.id !== id) ?? null
    })) {
      if (author !== owner) return 'refused'
      if (corrected) return 'published'
      errors.delete(id)
      share(receipts.filter(r => r.meta.id !== id), id)
    }
    return 'published'
  } catch (err) {
    if (owner !== author) return 'refused'
    const matches = err instanceof ApiError && err.status === 409 && err.code === POSSIBLE_DUPLICATE_CODE
      ? duplicateMatches(err.data?.matches) : null
    if (matches?.length) {
      // A late 409 must not unlock a Beilage upload in another tab. Keep the same
      // destination in memory as in the shared receipt, including after a restart.
      let next: Receipt = { ...receipt, review: { matches } }
      await idbUpdate<Receipt[]>(key(author), rows => {
        const existing = rows?.find(r => r.meta.id === id)
        if (!existing) return
        if (existing.review?.attachingTo) {
          next = existing
          return
        }
        next = { ...existing, review: { matches } }
        return rows?.map(r => r === existing ? next : r)
      })
      if (owner !== author) return 'refused'
      errors.delete(id)
      share(receipts.map(r => r.meta.id === id ? next : r))
      return 'held'
    }
    if (isUnverifiable(err)) return 'unreached'
    errors.set(id, err instanceof ApiError ? err.detail : appConfig.copy.incidentSwitcher.badgeError)
    setReceipts(receipts)
    return 'refused'
  }
}

function send(receipt: Receipt, reviewed?: readonly string[]) {
  const id = receipt.meta.id
  let job = sending.get(id)
  if (!job) {
    job = publish(receipt, reviewed).finally(() => sending.delete(id))
    sending.set(id, job)
  }
  return job
}

export async function flushCreates() {
  await loaded
  if (!receipts.length || navigator.onLine === false) return
  for (const receipt of receipts) {
    // a held Einsatz waits for the operator: a reconnect or a queued edit never sends it
    if (!receipt.review) await send(receipt)
  }
}

/**
 * The operator compared the matches on screen and wants a separate Einsatz. The consent names
 * exactly those matches: when the server finds another one, the Einsatz is held again with the
 * new comparison (`held`). The outboxes send their edits once it is published.
 */
export async function publishSeparately(id: string): Promise<PublishOutcome> {
  await loaded
  const receipt = receipts.find(r => r.meta.id === id)
  if (!receipt?.review || receipt.review.attachingTo || attaching.has(id)) return 'refused'
  return send(receipt, receipt.review.matches.map(m => m.id))
}

/** The operator has opened this matching Einsatz and confirmed the read-only Beilage. */
export async function attachOriginal(id: string, target: string): Promise<AttachOutcome> {
  await loaded
  const author = owner
  const receipt = receipts.find(r => r.meta.id === id)
  const pinned = receipt?.review?.attachingTo
  if (!author || receipt?.meta.created_by !== author || !receipt.review?.matches.some(m => m.id === target)
    || (pinned && pinned !== target) || sending.has(id) || attaching.has(id)) return 'refused'

  if (navigator.onLine === false) return 'offline'
  attaching.add(id)
  setReceipts(receipts)
  try {
    const { saveAttachment } = await import('./offlineAttachment')
    return await saveAttachment(receipt.body, receipt.meta, author, target, !!pinned, async (step, slots, freshMatches) => {
      const next = await commitSnapshot<Receipt[]>(key(author), slots, step === 'finish', rows => {
        const item = rows.find(r => r.meta.id === id)
        if (owner !== author || !item?.review || item.meta.created_by !== author
          || item.review.attachingTo !== (step === 'pin' ? pinned : target)
          || !item.review.matches.some(m => m.id === target)) return
        if (step === 'finish') return rows.filter(r => r !== item)
        item.review.attachingTo = step === 'pin' ? target : undefined
        if (step === 'release') item.review.matches = duplicateMatches(freshMatches) ?? item.review.matches
        return rows
      })
      if (!next || owner !== author) return false
      share(next)
      return true
    })
  } catch {
    return 'storage'
  } finally {
    attaching.delete(id)
    if (owner === author && receipts.some(r => r.meta.id === id)) setReceipts(receipts)
  }
}

/** Keep child requests in their native retry paths until creation has committed. */
function pendingCreate(path: string) {
  const id = /^\/api\/incidents\/([^/?]+)/.exec(path)?.[1]
  const receipt = receipts.find(r => r.meta.id === id && !made.has(r.meta.id))
  return receipt && (async () => !receipt.review && await send(receipt) === 'published')
}
