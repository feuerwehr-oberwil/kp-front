// Save-reliability rails for the capture view (/e/<token>): sessionStorage text drafts
// (a phone lock mid-sentence must not lose the Kurzbericht), a debounced flusher that
// chains overlapping saves per field/line, and the clock-skew readout for the backend's
// X-Server-Time header. Pure logic — the CaptureApp wires it to inputs and saveAction.
//
// A draft is one lib/incidentPrefStore value per incident AND field (best-effort; the storage is
// passed in — sessionStorage in the app, a map in tests). ⚠️ Key and stored shape are what a
// phone holds mid-Einsatz: `kp.capture.draft.<incident>.<field>` → `{"v": text, "at": ms}`.

import { incidentPrefStore, type PrefStorage } from './incidentPrefStore'

/** A stored draft: the text, and when it was typed (`at` is written, never read). */
interface StoredDraft { v: string; at?: number }

const drafts = (store: PrefStorage, field: string) => incidentPrefStore<StoredDraft>({
  key: (incidentId) => `kp.capture.draft.${incidentId}.${field}`,
  parse: (d) => (typeof d === 'object' && d !== null && 'v' in d && typeof d.v === 'string' ? { v: d.v } : undefined),
  storage: () => store,
})

export function saveDraft(store: PrefStorage, incidentId: string, field: string, value: string): void {
  drafts(store, field).write(incidentId, { v: value, at: Date.now() })
}

export function loadDraft(store: PrefStorage, incidentId: string, field: string): string | null {
  return drafts(store, field).read(incidentId)?.v ?? null
}

export function clearDraft(store: PrefStorage, incidentId: string, field: string): void {
  drafts(store, field).clear(incidentId)
}

/** Drafts clear on successful save, so a surviving draft that differs from the saved
 *  value is by definition newer/unsaved — it wins. Identical or absent → saved value. */
export function restoreDraft(store: PrefStorage, incidentId: string, field: string, saved: string): string {
  const draft = loadDraft(store, incidentId, field)
  return draft !== null && draft !== saved ? draft : saved
}

/** The typed texts this phone still holds, of the Einsätze `of` picks: none of them reached the server. */
export function keptDrafts(store: Storage, of: (incidentId: string) => boolean): { incidentId: string; field: string; text: string }[] {
  const out: { incidentId: string; field: string; text: string }[] = []
  try {
    for (let i = 0; i < store.length; i++) {
      const m = /^kp\.capture\.draft\.([^.]+)\.(.+)$/.exec(store.key(i) ?? '')
      const text = m && of(m[1]) ? loadDraft(store, m[1], m[2])?.trim() : ''
      if (m && text) out.push({ incidentId: m[1], field: m[2], text })
    }
  } catch { /* no storage, nothing kept */ }
  return out
}

// The title of each Einsatz opened here, so a text kept for it still says where it belongs once the
// list no longer names it.
const titles = (store: PrefStorage) => incidentPrefStore<string>({
  key: (incidentId) => `kp.capture.title.${incidentId}`,
  parse: (t) => (typeof t === 'string' ? t : undefined),
  storage: () => store,
})
export const noteTitle = (store: PrefStorage, incidentId: string, title: string): void => titles(store).write(incidentId, title)
export const titleOf = (store: PrefStorage, incidentId: string): string | undefined => titles(store).read(incidentId)

/** An entry the server did not take because its Einsatz left the poster. */
export interface LostEntry { incidentId: string; title: string; text: string }
const LOST_KEY = 'kp.capture.lost'
const isLost = (e: unknown): e is LostEntry => typeof e === 'object' && e !== null
  && 'incidentId' in e && typeof e.incidentId === 'string' && 'title' in e && typeof e.title === 'string' && 'text' in e && typeof e.text === 'string'

/** The lost entries outlive a reload (a phone drops a page in the background) until «Erledigt». */
export function loadLost(store: PrefStorage): LostEntry[] {
  try {
    const kept: unknown = JSON.parse(store.getItem(LOST_KEY) ?? '[]')
    return Array.isArray(kept) ? kept.filter(isLost) : []
  } catch { return [] }
}
export function saveLost(store: PrefStorage, lost: readonly LostEntry[]): void {
  try {
    if (lost.length) store.setItem(LOST_KEY, JSON.stringify(lost))
    else store.removeItem(LOST_KEY)
  } catch { /* best-effort */ }
}

export interface DebouncedFlush<T> {
  /** remember the latest value and (re)start the debounce timer */
  push: (v: T) => void
  /** flush a pending value immediately (blur/unmount); no-op when clean */
  flushNow: () => Promise<void>
  /** drop the pending value and timer without flushing */
  cancel: () => void
}

/**
 * Debounce-with-chaining: `push` keeps only the LATEST value and flushes it `delayMs`
 * after the last push. A value pushed while a flush is in flight is flushed right after
 * it settles (never dropped, never concurrent per instance). Flush errors are the
 * callback's to surface — a rejection here is swallowed so a timer can't go unhandled.
 */
export function makeDebouncedFlush<T>(delayMs: number, flush: (v: T) => Promise<unknown>): DebouncedFlush<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  let latest: { v: T } | null = null
  let inFlight = false
  const fire = async () => {
    if (inFlight) return // the in-flight loop below picks `latest` up after its await
    inFlight = true
    while (latest) {
      const { v } = latest
      latest = null
      try { await flush(v) } catch { /* the flush callback owns error handling */ }
    }
    inFlight = false
  }
  return {
    push(v) {
      latest = { v }
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { timer = null; void fire() }, delayMs)
    },
    async flushNow() {
      if (timer) { clearTimeout(timer); timer = null }
      await fire()
    },
    cancel() {
      if (timer) clearTimeout(timer)
      timer = null
      latest = null
    },
  }
}

/** Device-minus-server clock skew in whole minutes (positive = device runs ahead),
 *  or null when the header value isn't a parseable timestamp. */
export function serverSkewMinutes(headerIso: string, deviceNowMs: number): number | null {
  const server = Date.parse(headerIso)
  if (!Number.isFinite(server)) return null
  return Math.round((deviceNowMs - server) / 60000)
}
