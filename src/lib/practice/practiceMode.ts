// «Üben»: the private practice Einsatz that lives only on this device (owner pick, 19.11.2026:
// «only its own device» – nothing reaches the server, every role works in it, offline too).
//
// One practice incident per device: a stable UUID in localStorage (`kp.practice.id`), minted on
// first use. While it exists, lib/practice/installFetch routes every request that names it to
// lib/practice/localServer instead of the network — the incident is never created on the server,
// is in no Einsätze list and has nothing to delete there.
//
// «Neu beginnen» (`resetPractice`) RETIRES the id instead of emptying it: a fresh id is minted,
// the old one joins `kp.practice.retired` (still intercepted, answered 410, never stored — a
// teardown beacon of the page being left cannot recreate it) and every IndexedDB/localStorage key
// that names it is deleted on the next boot (`purgeRetired`), when no store of it is alive any more.
//
// ⚠️ This module is in the ENTRY chunk (main.tsx installs the seam before anything else): it
// imports lib/ids (import-free), lib/idb on demand, and nothing heavier. The seed and the way
// out, which need the copy and the config, live in lib/practice/practiceSeed; the fake server is
// loaded on the first practice request (installFetch).
//
// The mode flag (`kp.practice.on`) says whether App boots INTO the practice Einsatz: «Üben» in a
// menu sets it, «Übungsplatz verlassen» (practiceSeed · leavePractice) clears it. `?ueben=1`
// / `?ueben=0` sets it from the address (readPracticeParam, called once from main.tsx) – the e2e
// and proof scripts' entry.

import { newIncidentUuid } from '../ids'

const ID_KEY = 'kp.practice.id'
const ON_KEY = 'kp.practice.on'
const RETIRED_KEY = 'kp.practice.retired'
/** how many retired ids stay intercepted — a late beacon comes within seconds of the reload */
const RETIRED_KEEP = 5

function lsGet(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}
function lsSet(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch { /* private mode: practice is simply not remembered */ }
}

/** This device's practice incident id, minted on first ask. */
export function practiceId(): string {
  const known = lsGet(ID_KEY)
  if (known) return known
  // a server-shaped incident id (the routes are typed uuid), not a `newId` record id
  const id = newIncidentUuid()
  lsSet(ID_KEY, id)
  return id
}

/** The id, without minting one — for the request filter, which must not create state. */
export function knownPracticeId(): string | null {
  return lsGet(ID_KEY)
}

export function retiredPracticeIds(): string[] {
  try {
    const v: unknown = JSON.parse(lsGet(RETIRED_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch { return [] }
}

export function isPracticeIncident(id: string | null | undefined): boolean {
  return !!id && id === knownPracticeId()
}

export function practiceModeOn(): boolean {
  return lsGet(ON_KEY) === '1'
}

export function setPracticeMode(on: boolean): void {
  lsSet(ON_KEY, on ? '1' : null)
}

/** `?ueben=1` / `?ueben=0` — the scripted entry. Strips the parameter so a reload is plain. */
export function readPracticeParam(): void {
  const url = new URL(window.location.href)
  const v = url.searchParams.get('ueben')
  if (v === null) return
  setPracticeMode(v === '1')
  url.searchParams.delete('ueben')
  window.history.replaceState(window.history.state, '', url.toString())
}

/** «Neu beginnen»: retire the current id and mint a fresh one. The caller reloads the page; the
 *  next boot purges the retired id's keys (purgeRetired). */
export function resetPractice(): string {
  const old = lsGet(ID_KEY)
  if (old) lsSet(RETIRED_KEY, JSON.stringify([old, ...retiredPracticeIds().filter((x) => x !== old)].slice(0, RETIRED_KEEP)))
  lsSet(ID_KEY, null)
  return practiceId()
}

/** Delete every stored key that names a retired practice id: the local server's own slots and
 *  the client's per-incident caches (workspace, Verlauf and audit outboxes, building card, …). */
export async function purgeRetired(): Promise<void> {
  const retired = retiredPracticeIds()
  if (!retired.length) return
  // lib/idb on demand: this module is in the entry chunk, the store is not
  const { idbDel, idbKeys } = await import('../idb')
  const keys = await idbKeys('')
  if (keys.ok) {
    await Promise.all((keys.value ?? []).filter((k) => retired.some((id) => k.includes(id))).map((k) => idbDel(k)))
  }
  try {
    const doomed: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && retired.some((id) => k.includes(id))) doomed.push(k)
    }
    for (const k of doomed) localStorage.removeItem(k)
  } catch { /* nothing to purge without localStorage */ }
}

/** Does this URL path belong to a practice incident – the current one or a retired one? Returns
 *  its id. The seam's filter (installFetch) and the fake server's router (localServer) share it. */
export function practiceTarget(pathname: string, ctx: { id: string; retired: readonly string[] }): string | null {
  if (!pathname.startsWith('/api/')) return null
  for (const id of [ctx.id, ...ctx.retired]) if (id && pathname.includes(id)) return id
  return null
}
