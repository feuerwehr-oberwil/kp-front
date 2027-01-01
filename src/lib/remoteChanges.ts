// What another device changed on the Karte, for the few seconds the Karte says so.
//
// ⚠️ DISPLAY ONLY. The merge writes the store whole and at once (workspace/useWorkspaceBlob ·
// applyWorkspace) and then tells this module what it changed. A wait or a glide here is where a
// marker is DRAWN (lib/useRemoteGlide); it never delays, drops or changes the merged data, and
// nothing in this file is saved, synced or undone.
//
//   noteRemoteChanges(before, after, by, trupps)   the merge, after it has written
//   useRemoteChangeMode('show' | 'hold' | 'now' | 'off')   the workspace: may the Karte speak now?
//   useRemoteChanges()                     the readers on the Karte

import { useLayoutEffect, useSyncExternalStore } from 'react'
import { appConfig } from '../config/appConfig'
import { fillTemplate } from './format'
import { newId } from './ids'
import { jsonEqual } from './jsonEqual'
import type { TacticalObject } from './tacticalObjects'
import { toast } from './ui'
import { objectName, sameBody } from './undoStepWords'
import type { Drawing, LngLat, Trupp } from '../types'

/** From this many changes at once one line says it, and nothing glides. */
const MANY = 5
/** how long a symbol travels */
export const GLIDE_MS = 600
/** how long the trail and the name stay after it arrived */
const STAY_MS = 4000

/** One symbol another device moved or set. */
export interface RemoteChange {
  key: string
  id: string
  name: string
  /** the device, when it is known */
  by?: string
  /** where it stood; absent = it is new */
  from?: LngLat
  to: LngLat
}
/** `held`: somebody is writing, so each moved symbol still stands at its `from`. `still`: nothing
 *  glides, each symbol stands at its own place at once. */
export interface RemoteChanges { held: boolean; still: boolean; items: readonly RemoteChange[] }

const NOTHING = { held: false, items: [] }

export const samePlace = (a: LngLat, b: LngLat) => a[0] === b[0] && a[1] === b[1]

const onlyCourse = (a: Drawing, b: Drawing) =>
  (b.startAttachment || b.endAttachment) && jsonEqual({ ...a, coords: 0 }, { ...b, coords: 0 })

/**
 * What the Karte has to say about a merge: the symbols it moved or brought, and how many things it
 * changed in all. An attached Leitung that only changed its course is not
 * counted: it follows its symbol.
 */
function remoteChangesOf(before: readonly TacticalObject[], after: readonly TacticalObject[]): { changes: Omit<RemoteChange, 'key' | 'by'>[]; ids: string[] } {
  const was = new Map(before.map((o) => [o.id, o]))
  const changes: Omit<RemoteChange, 'key' | 'by'>[] = []
  const ids: string[] = []
  for (const o of after) {
    const old = was.get(o.id)
    was.delete(o.id)
    if (old && sameBody(old, o)) continue
    if (!o.entity) { if (o.drawing && !(old?.drawing && onlyCourse(old.drawing, o.drawing))) ids.push(o.id); continue }
    ids.push(o.id)
    const to = o.entity.coord
    const from = old?.entity?.coord
    if (!Array.isArray(to) || (from && samePlace(from, to))) continue
    changes.push({ id: o.id, name: objectName(o) ?? appConfig.copy.entities.fallbackObjectName, from, to })
  }
  for (const gone of was.values()) if (gone.entity || gone.drawing) ids.push(gone.id)
  return { changes, ids }
}

type Mode = 'show' | 'hold' | 'now' | 'off'
let mode: Mode = 'off'
/** Is one of these Trupps in alarm or in a Notfall? The workspace's rule (useRemoteChangeMode). */
let inAlarm: (trupps: readonly Trupp[]) => boolean = () => false
let shown: RemoteChanges = { ...NOTHING, still: false }
/** everything that changed while somebody writes, by id, and who did it */
const waiting = { ids: new Set<string>(), by: new Set<string | undefined>() }
const listeners = new Set<() => void>()
const set = (next: Omit<RemoteChanges, 'still'>) => { shown = { ...next, still: mode === 'now' }; listeners.forEach((l) => l()) }

/** Show `items`, and take exactly these away again after their time. */
function show(items: readonly RemoteChange[]) {
  const ids = new Set(items.map((i) => i.id))
  set({ held: false, items: [...(shown.held ? [] : shown.items.filter((i) => !ids.has(i.id))), ...items] })
  const keys = new Set(items.map((i) => i.key))
  setTimeout(() => {
    const left = shown.items.filter((i) => !keys.has(i.key))
    if (left.length < shown.items.length) set(left.length ? { ...shown, items: left } : NOTHING)
  }, GLIDE_MS + STAY_MS)
}

function sayMany(n: number, by: string | undefined) {
  const R = appConfig.copy.remoteChanges
  toast(fillTemplate(by ? R.manyBy : R.many, { n, device: by ?? '' }), { kind: 'remote-changes', duration: STAY_MS })
}

/** The merge wrote `after` over `before`. `by`: the device whose saves it brought, when known. Never
 *  throws: an object it cannot read costs the glide, not the pull. ⚠️ `trupps` are the merged ones: an
 *  alarm that comes with the move counts before the workspace has drawn it. */
export function noteRemoteChanges(before: readonly TacticalObject[], after: readonly TacticalObject[], by: string | undefined, trupps: readonly Trupp[] = []): void {
  if (mode === 'off') return
  try {
    if (inAlarm(trupps)) setMode('now')
    note(before, after, by)
  } catch { set(NOTHING) }
}

function note(before: readonly TacticalObject[], after: readonly TacticalObject[], by: string | undefined) {
  const { changes, ids } = remoteChangesOf(before, after)
  if (!ids.length) return
  if (mode !== 'hold') {
    if (ids.length >= MANY) {
      // what still glides or stands from before may be among them: its way is an old one now
      const left = shown.items.filter((i) => !ids.includes(i.id))
      if (left.length < shown.items.length) set({ ...shown, items: left })
      sayMany(ids.length, by)
    } else if (changes.length) show(changes.map((c) => ({ ...c, by, key: newId('rc') })))
    return
  }
  ids.forEach((id) => waiting.ids.add(id))
  waiting.by.add(by)
  const standing = new Map((shown.held ? shown.items : []).map((i) => [i.id, i]))
  const there = new Set(after.map((o) => o.id))
  for (const c of changes) {
    const first = standing.get(c.id)
    // moved twice while it waits: one way, from where it still stands; new stays new
    standing.set(c.id, { ...c, from: first ? first.from : c.from, by: first && first.by !== by ? undefined : by, key: newId('rc') })
  }
  // gone meanwhile, or moved back to where it stands: nothing to tell
  set({ held: true, items: [...standing.values()].filter((i) => there.has(i.id) && !(i.from && samePlace(i.from, i.to))) })
}

function setMode(next: Mode) {
  if (next === mode) return
  const was = mode
  mode = next
  if (next === 'off') { waiting.ids.clear(); waiting.by.clear(); set(NOTHING) }
  if (next === 'now') set(shown) // what glides or waits stands at its own place from here on
  if (was !== 'hold' || next === 'off') return
  const { items } = shown
  const n = waiting.ids.size
  const by = waiting.by.size === 1 ? [...waiting.by][0] : undefined
  waiting.ids.clear(); waiting.by.clear()
  if (n >= MANY) { set(NOTHING); sayMany(n, by) } else if (items.length) show(items)
}

/** `show` while the Karte is on screen, `hold` while somebody writes an Eintrag over it, `off`
 *  otherwise: a page without the Karte has nothing to say, and says nothing late.
 *  ⚠️ `now` while a Trupp is in alarm or in a Notfall, whoever writes: nothing waits and nothing
 *  glides, so nobody looks for a Trupp at an old place. Before the paint that shows the alarm. */
export function useRemoteChangeMode(next: Mode, alarmed: typeof inAlarm): void {
  useLayoutEffect(() => { inAlarm = alarmed }, [alarmed])
  useLayoutEffect(() => { setMode(next) }, [next])
  useLayoutEffect(() => () => setMode('off'), [])
}

export const useRemoteChanges = (): RemoteChanges => useSyncExternalStore(subscribe, () => shown)
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
