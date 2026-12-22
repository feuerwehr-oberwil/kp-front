import { useEffect, useRef, useState } from 'react'
import type { VehicleInventory } from './inventory'

/** Where the lists live (admin/stationDataApi): read them all, store one, erase one for good. */
interface Doors {
  read: () => Promise<VehicleInventory[]>
  store: (list: VehicleInventory) => Promise<unknown>
  erase: (id: string) => Promise<unknown>
}

/**
 * The tool lists at work on /admin › Fahrzeugfotos (admin/VehiclePhotosView): read once, then every
 * change – `change` on one list, `take` for several at once (an import) – stores the whole document
 * of each vehicle, in order. A save that fails keeps the change on screen, is offered again (`send`)
 * and goes along with the next one. `undo` walks back through this visit's changes; only `remove`
 * has no way back.
 */
export function useInventoryEditor({ read, store, erase }: Doors) {
  const [load, setLoad] = useState<'loading' | 'error' | 'ok'>('loading')
  const [lists, setLists] = useState<VehicleInventory[]>([])
  const [save, setSave] = useState<'saved' | 'saving' | { failed: unknown }>('saved')
  /** per step the lists as they were before it */
  const [history, setHistory] = useState<VehicleInventory[][]>([])
  /** the lists as last changed: a photo takes seconds to upload, and what was framed meanwhile must
   *  be in the document its answer writes */
  const latest = useRef(lists)
  /** the vehicles whose last change is not stored yet */
  const unsaved = useRef(new Set<string>())
  const queue = useRef(Promise.resolve())

  const show = (now: VehicleInventory[]) => { latest.current = now; setLists(now) }
  useEffect(() => {
    read().then((now) => { latest.current = now; setLists(now); setLoad('ok') }, () => setLoad('error'))
  }, [read])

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
  const put = (next: VehicleInventory[]) => {
    const known = latest.current.map((v) => next.find((n) => n.id === v.id) ?? v)
    show([...known, ...next.filter((n) => !known.includes(n))])
    for (const v of next) unsaved.current.add(v.id)
    send()
  }
  /** Put these lists in the place of the ones with their ids – one step back. New ones are added. */
  const take = (next: VehicleInventory[]) => {
    const before = latest.current.filter((v) => next.some((n) => n.id === v.id))
    if (before.length) setHistory((h) => [...h, before].slice(-50))
    put(next)
  }
  const change = (id: string, to: (list: VehicleInventory) => VehicleInventory) => {
    const from = latest.current.find((v) => v.id === id)
    if (from) take([to(from)])
  }
  /** Take the last change back; answers a vehicle it was on. */
  const undo = (): string | undefined => {
    const last = history[history.length - 1]
    if (!last) return undefined
    setHistory((h) => h.slice(0, -1))
    put(last)
    return last[0].id
  }
  /** Delete a vehicle, after the saves before it. Rejects when that failed. */
  const remove = (id: string): Promise<void> => {
    const done = queue.current.then(() => erase(id)).then(() => {
      show(latest.current.filter((v) => v.id !== id))
      setHistory((h) => h.map((step) => step.filter((v) => v.id !== id)).filter((step) => step.length))
    })
    queue.current = done.catch(() => {})
    return done
  }

  return { load, lists, save, change, take, send, undo, canUndo: history.length > 0, remove }
}
