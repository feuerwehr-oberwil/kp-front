// After «Abmelden»: the copies of the Einsätze this device keeps in IndexedDB go, unless something in
// them still waits for the server. ⚠️ This deletes in the same store where unsent entries wait, and
// losing one is worse than leaving a copy behind. So:
//   · one waiting thing of ANY account keeps every copy of that Einsatz, and what cannot be read
//     counts as waiting
//   · each delete asks the stored value again in the transaction that deletes it (idbUpdate)
//   · it runs under the Einsatz's tab lock: no engine writes meanwhile, in this tab or another
//   · it stops as soon as somebody is signed in: that copy is theirs
// A name this module does not know stays. Station data (plans, maps, objects, register) stays too.

import { cacheOwner, incidentLockName } from './api/workspaceCacheOwner'
import { idbKeys, idbRead, idbUpdate } from './idb'

type Stored = Record<string, unknown> | null
const some = (v: Stored, ...fields: string[]) => fields.some((f) => { const x = v?.[f]; return Array.isArray(x) ? x.length > 0 : !!x })
const always = () => true
const never = () => false

/** Every slot that belongs to one Einsatz: how its key names the Einsatz, and whether the stored value
 *  is all on the server. First match wins. */
const SLOTS: { key: RegExp; sent: (v: Stored) => boolean }[] = [
  // parked, refused and rescued work (workspaceSync · `<id>::<slot>`)
  { key: /^kp-front-ws-(.+?)::/, sent: never },
  { key: /^kp-front-ws-(.+)$/, sent: (v) => !some(v, 'dirty', 'unanswered') },
  { key: /^kp-journal-([^:]+)/, sent: (v) => !some(v, 'outbox', 'dead', 'refused') },
  { key: /^kp-audit-([^:]+):/, sent: (v) => !some(v, 'pending', 'rejected', 'refused', 'closed') },
  // a queue goes with its last upload, so one that is there holds something
  { key: /^kp-front-mediaq-(.+)$/, sent: never },
  { key: /^kp-front-mediab-([^/]+)\//, sent: never },
  { key: /^kp-front-(?:building-read:|building-|objects-|tafel-page:)(.+)$/, sent: always },
]
/** Lists over all Einsätze, fetched again after the sign-in: the Einsätze and the Mannschaft. */
const LISTS = ['kp-front-incidents', 'kp-front-roster']
/** How long an engine that is still closing may hold the Einsatz; after it the copy stays. */
const LOCK_WAIT_MS = 5_000

const free = () => cacheOwner === null

async function sweepIncident(id: string, slots: readonly { key: string; sent: (v: Stored) => boolean }[]): Promise<void> {
  const reads = await Promise.all(slots.map(async ({ key, sent }) => {
    if (sent === never) return false
    const read = await idbRead<Stored>(key)
    return read.ok && sent(read.value)
  }))
  if (!reads.every(Boolean)) return
  for (const { key, sent } of slots) {
    await idbUpdate<Record<string, unknown>>(key, (now) => (free() && sent(now) ? null : undefined))
  }
}

/** Run once nobody is signed in. Never rejects. */
export async function sweepSignedOut(): Promise<void> {
  // an Einsatz made offline lives in its author's own list until the server has it (localIncidents)
  const [all, creates] = [await idbKeys('kp-'), await idbKeys('kp-front-create-')]
  if (!all.ok || !creates.ok || !free()) return
  const made = new Set<string>()
  for (const key of creates.value ?? []) {
    const read = await idbRead<{ meta?: { id?: string } }[]>(key)
    if (!read.ok) return
    if (Array.isArray(read.value)) for (const r of read.value) if (r.meta?.id) made.add(r.meta.id)
  }
  const incidents = new Map<string, { key: string; sent: (v: Stored) => boolean }[]>()
  for (const key of all.value ?? []) {
    for (const slot of SLOTS) {
      const id = slot.key.exec(key)?.[1]
      if (!id) continue
      incidents.set(id, [...(incidents.get(id) ?? []), { key, sent: slot.sent }])
      break
    }
  }
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
  await Promise.all([...incidents].filter(([id]) => !made.has(id)).map(async ([id, slots]) => {
    const run = () => sweepIncident(id, slots)
    try {
      await (locks ? locks.request(incidentLockName(id), { signal: AbortSignal.timeout(LOCK_WAIT_MS) }, run) : run())
    } catch { /* another tab works on it, or the store failed: the copy stays */ }
  }))
  for (const key of LISTS) await idbUpdate(key, () => (free() ? null : undefined))
}
