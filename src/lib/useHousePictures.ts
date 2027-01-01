import { useEffect, useRef, useState } from 'react'
import { pictureSide, type House } from './house'
import { keepOutline } from './housePaint'
import { freeCanvas, housePicture, type HousePicture } from './housePicture'
import { useLatest } from './useLatest'

interface Loaded { source: string; pictures: ReadonlyMap<string, HousePicture>; missing: number[] }
const NONE: Omit<Loaded, 'source'> = { pictures: new Map(), missing: [] }

/** The pictures of the storeys, one after the other and the open storey's first: a tablet never decodes
 *  two at once, and a house that closes drops the one it is at. `missing` = storeys this device has no plan of; they come when it is online again. */
export function useHousePictures(house: House, open: number): { pictures: ReadonlyMap<string, HousePicture>; missing: number[] } {
  const [online, setOnline] = useState(0)
  useEffect(() => {
    const again = () => setOnline((n) => n + 1)
    window.addEventListener('online', again)
    return () => window.removeEventListener('online', again)
  }, [])
  const first = useLatest(open)
  // the same drawings again (a mark was placed, a storey renamed) load nothing
  const source = JSON.stringify(house.storeys.map((st) => st.drawings.map((d) => [d.key, d.url, d.clip])))
  const todo = useLatest(house)
  // kept with the drawings they belong to: another building never shows, or draws, these
  const [loaded, setLoaded] = useState<Loaded>({ source, ...NONE })
  const { pictures, missing } = loaded.source === source ? loaded : NONE
  const held = useRef(new Map<string, HousePicture>())
  useEffect(() => {
    const job = new AbortController(), { signal } = job
    const have = held.current
    const all = todo.current.storeys.flatMap((st) => st.drawings.map((d) => ({ ...d, floor: st.floor })))
    const failed = new Set<number>()
    // what is missing is known at the end; until then a second try keeps the line of the first
    const show = (without?: number[]) => setLoaded((was) => ({ source, pictures: new Map(have), missing: without ?? (was.source === source ? was.missing : []) }))
    void (async () => {
      for (const d of [...all].sort((a, b) => Number(b.floor === first.current) - Number(a.floor === first.current))) {
        if (signal.aborted) return
        if (have.has(d.key)) continue
        const picture = await housePicture(d, pictureSide(all.length, d.shape), signal).catch(() => null)
        if (signal.aborted) { if (picture) freeCanvas(picture.canvas); return }
        if (picture?.outline) keepOutline(d, picture.outline)
        if (picture) { have.set(d.key, picture); show() } else failed.add(d.floor)
      }
      if (!signal.aborted) show([...failed])
    })()
    return () => job.abort()
  }, [source, online, first, todo])
  // other drawings (another building, a new edition): the old pictures go
  useEffect(() => {
    const have = held.current
    return () => { for (const p of have.values()) freeCanvas(p.canvas); have.clear() }
  }, [source])
  return { pictures, missing }
}
