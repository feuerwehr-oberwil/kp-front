import { useEffect, useRef, useState } from 'react'
import type { VehicleInventory } from './inventory'

/** Where the lists live (admin/stationDataApi): read them all, store one, erase one with its photos. */
interface Doors {
  read: () => Promise<VehicleInventory[]>
  store: (list: VehicleInventory) => Promise<unknown>
  erase: (id: string) => Promise<unknown>
}

/** vehicles, each with the list it gets – none: it goes */
type Step = [id: string, list: VehicleInventory | undefined][]

/**
 * The tool lists at work on /admin › Fahrzeugfotos (admin/VehiclePhotosView): read once, then every
 * change – `change` on one list, `take` for several at once (an import), `remove` for a vehicle –
 * shows at once and is stored in order, a vehicle's whole document each time. What fails stays on
 * screen, is offered again (`send`) and goes along with the next change. `undo` walks back through
 * this visit's changes; only `remove` has no way back.
 */
export function useInventoryEditor({ read, store, erase }: Doors) {
  const [load, setLoad] = useState<'loading' | 'error' | 'ok'>('loading')
  const [lists, setLists] = useState<VehicleInventory[]>([])
  const [save, setSave] = useState<'saved' | 'saving' | { failed: unknown }>('saved')
  /** the vehicles each change touched, as they were before it */
  const [history, setHistory] = useState<Step[]>([])
  /** the lists as last changed: a photo takes seconds to upload, and what was framed meanwhile must
   *  be in the document its answer writes */
  const latest = useRef(lists)
  /** the vehicles whose last change is not stored yet */
  const unsaved = useRef(new Set<string>())
  const queue = useRef(Promise.resolve())

  useEffect(() => {
    read().then((now) => { latest.current = now; setLists(now); setLoad('ok') }, () => setLoad('error'))
  }, [read])

  const send = () => {
    setSave('saving')
    queue.current = queue.current.then(async () => {
      for (const id of [...unsaved.current]) {
        const list = latest.current.find((v) => v.id === id)
        unsaved.current.delete(id)
        try { await (list ? store(list) : erase(id)) } catch (e) { unsaved.current.add(id); throw e }
      }
    }).then(() => setSave(unsaved.current.size ? 'saving' : 'saved'), (failed: unknown) => setSave({ failed }))
  }
  const put = (step: Step) => {
    const now = new Map(latest.current.map((v) => [v.id, v]))
    for (const [id, list] of step) {
      if (list) now.set(id, list)
      else now.delete(id)
      unsaved.current.add(id)
    }
    latest.current = [...now.values()]
    setLists(latest.current)
    send()
  }
  /** Put these lists in the place of the ones with their ids, new ones beside them – one step back. */
  const take = (next: VehicleInventory[]) => {
    const before: Step = next.map(({ id }) => [id, latest.current.find((v) => v.id === id)])
    setHistory((h) => [...h, before].slice(-50))
    put(next.map((v) => [v.id, v]))
  }
  const change = (id: string, to: (list: VehicleInventory) => VehicleInventory) => {
    const from = latest.current.find((v) => v.id === id)
    if (from) take([to(from)])
  }
  /** Take the last change back; answers a vehicle it was on. */
  const undo = (): string | undefined => {
    if (!history.length) return undefined
    const last = history[history.length - 1]
    setHistory((h) => h.slice(0, -1))
    put(last)
    return last[0][0]
  }
  const remove = (id: string) => {
    setHistory((h) => h.map((step) => step.filter(([v]) => v !== id)).filter((step) => step.length))
    put([[id, undefined]])
  }

  return { load, lists, save, change, take, send, undo, canUndo: history.length > 0, remove }
}
