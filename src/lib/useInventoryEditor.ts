import { useCallback, useEffect, useRef, useState } from 'react'
import type { LoadedInventory } from './inventory'

/** Does `old` show a photo another one has been stored over since? There is no way back to it. */
const outdated = (old: LoadedInventory, now: LoadedInventory) =>
  old.id === now.id && old.sides.some((s) => now.sides.some((n) => n.id === s.id && n.url !== s.url))

/**
 * The tool lists at work on /admin › Fahrzeugfotos (admin/VehiclePhotosView): read once with
 * `read`, then every `change` stores the vehicle's whole document at once with `store`, in order.
 * A save that fails keeps the change on screen, is offered again (`send`) and goes along with the
 * next one. `undo` walks back through this visit's changes, up to a photo that was replaced.
 */
export function useInventoryEditor(read: () => Promise<LoadedInventory[]>, store: (list: LoadedInventory) => Promise<unknown>) {
  const [load, setLoad] = useState<'loading' | 'error' | 'ok'>('loading')
  const [lists, setLists] = useState<LoadedInventory[]>([])
  const [save, setSave] = useState<'saved' | 'saving' | { failed: unknown }>('saved')
  const [history, setHistory] = useState<LoadedInventory[]>([])
  /** the lists as last changed: a photo takes seconds to upload, and what was framed meanwhile must
   *  be in the document its answer writes */
  const latest = useRef(lists)
  /** the vehicles whose last change is not stored yet */
  const unsaved = useRef(new Set<string>())
  const queue = useRef(Promise.resolve())

  /** Read the lists (again): what an import or a deletion left. */
  const reload = useCallback(() => read().then((now) => {
    latest.current = now
    setLists(now); setHistory([]); setLoad('ok')
  }, () => setLoad('error')), [read])
  useEffect(() => { void reload() }, [reload])

  const send = () => {
    setSave('saving')
    queue.current = queue.current.then(async () => {
      for (const id of [...unsaved.current]) {
        const list = latest.current.find((v) => v.id === id)
        unsaved.current.delete(id)
        try { if (list) await store(list) } catch (e) { unsaved.current.add(id); throw e }
      }
    }).then(() => setSave(unsaved.current.size ? 'saving' : 'saved'), (failed: unknown) => setSave({ failed }))
  }
  const put = (next: LoadedInventory) => {
    latest.current = latest.current.map((v) => (v.id === next.id ? next : v))
    setLists(latest.current)
    unsaved.current.add(next.id)
    send()
  }
  const change = (id: string, to: (list: LoadedInventory) => LoadedInventory) => {
    const from = latest.current.find((v) => v.id === id)
    if (!from) return
    const next = to(from)
    setHistory((h) => [...h, from].filter((old) => !outdated(old, next)).slice(-50))
    put(next)
  }
  /** Take the last change back; answers the vehicle it was on. */
  const undo = (): string | undefined => {
    const last = history[history.length - 1]
    if (!last) return undefined
    setHistory((h) => h.slice(0, -1))
    put(last)
    return last.id
  }

  return { load, lists, save, change, send, reload, undo, canUndo: history.length > 0 }
}
