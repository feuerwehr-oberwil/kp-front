// Whose offline workspace copies this device holds, and who may read them. Split out of
// ./workspaceSync (22.12.2026) for the login: lib/auth settles the owner and the login screen
// lists unsent work, and neither needs the sync engine. Importing them from there put the engine
// and everything it merges (~65 KB gzipped) in front of the PIN pad.
// ⚠️ Keep this module's imports to the store: the «entry» budget (scripts/check-bundle-size.mjs)
// fails when the login reaches the engine again.
//
// The owner, the denial and the epoch are live bindings: this module alone assigns them, the
// engine reads the current value through its import.

import { idbKeys, idbRead } from '../idb'

/** The main cache slot of one Einsatz. */
export const cacheKey = (id: string) => `kp-front-ws-${id}`
/** The lock name of Einsatz `id` – one per Einsatz, shared by every tab of the browser
 *  (lib/tabLock). Here, because lib/signOutSweep takes it without React. */
export const incidentLockName = (id: string) => `kp-front-incident-${id}`
/** Marks an owner slot as a terminal quota recovery (workspaceSync · quotaKey). */
export const quotaPrefix = '__quota__:'

/** The part of a cache entry (workspaceSync · CacheEntry) this module reads. */
interface StoredEntry { dirty: boolean; owner?: string; editedAt?: number }

/** One Einsatz's unsent workspace edits on this device and whose they are. */
export interface UnsentWorkspace {
  /** AuthUser.id of the account that made the edits */
  owner: string
  incidentId: string
  /** when the newest edit was made (server-aligned clock); 0 on an entry from before the stamp */
  editedAt: number
}

/**
 * Every owner-stamped, unsynced workspace entry this device holds: the main slots (a session that
 * was refused or signed out leaves its work there), owner parking and terminal quota recoveries. For the login
 * screen, which has no engine to ask and must say WHOSE work is waiting (sweep 09.11.2026, UX.2).
 * It reports who and when, never what: the blobs stay under their keys, untouched. The orphan,
 * refused and role slots are not listed (no sign-in sends them). An unreadable store or slot
 * lists nothing — the answer only informs, it never decides anything. Whoever acts on «nothing»
 * passes `unreadable`: it is called when the list may be short.
 */
export async function unsentWorkspaces(unreadable?: () => void): Promise<UnsentWorkspace[]> {
  const prefix = cacheKey('')
  const keys = await idbKeys(prefix)
  if (!keys.ok) { unreadable?.(); return [] }
  const found = await Promise.all((keys.value ?? []).map(async (key): Promise<UnsentWorkspace | null> => {
    const [incidentId, slot] = key.slice(prefix.length).split('::')
    if (!incidentId || (slot?.startsWith('__') && !slot.startsWith(quotaPrefix))) return null
    const read = await idbRead<StoredEntry>(key)
    if (!read.ok) unreadable?.()
    const entry = read.ok ? read.value : null
    if (!entry?.dirty || !entry.owner) return null
    return { owner: entry.owner, incidentId, editedAt: entry.editedAt ?? 0 }
  }))
  return found.filter((u) => u !== null)
}

// --- Who may read this device's offline cache ----------------------------------------
// The cache is the product's core promise, so exactly two things close it, and NEITHER of them
// is a lost connection: a session a reachable server has explicitly refused (SEC-10 — a revoked
// or signed-out login must not keep reading the device's copy), and a cache another user filled.
// Silence — airplane mode, a restarting server — refuses nothing and still reads.
//
// Device state, not per-instance: one engine exists per open incident, but the answer is about
// the browser session. lib/auth is the only writer, because it is the only place that knows.
export let cacheOwner: string | null = null
export let cacheDenied = false
export let ownerEpoch = 0
// Only engines with an armed disk write register. Start those writes before the incoming
// engine reads the shared slot to park its predecessor's work (including the last keystroke).
export const pendingCacheWrites = new Set<() => Promise<boolean>>()
/** Told when the signed-in person changes or goes: what a page holds in memory for that account
 *  alone is dropped there (lib/crewPhotos). */
export const ownerChanged = new Set<() => void>()

/** The signed-in user settled (boot probe, login, logout). A real user id also LIFTS a denial —
 *  the account is back, and the edits it left behind are its own again; `null` only drops
 *  ownership, so a logout keeps the lock it set. */
export function setWorkspaceCacheOwner(userId: string | null): void {
  const changed = userId !== cacheOwner
  if (changed) {
    for (const flush of pendingCacheWrites) void flush()
    ownerEpoch++
  }
  cacheOwner = userId
  if (userId) cacheDenied = false
  if (changed) for (const tell of ownerChanged) tell()
}

/** A reachable server explicitly refused this session (401 / logout). Cached workspaces stop
 *  being readable at once. Nothing is deleted: unsynced edits stay on the device and are handed
 *  back the moment the same user signs in — writing is never locked, only reading. */
export function denyWorkspaceCache(): void {
  cacheDenied = true
}
