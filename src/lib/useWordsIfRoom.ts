import { useLayoutEffect, type RefObject } from 'react'

/** The Gebäude's «+ UG» (Whiteboard), in the middle just above the row. */
const ADD_FLOOR = '.wb-floor-add-down'

/**
 * Says a chip's words while its row (`.wb-botleft`) has the room: with them, every tile of the row
 * stands on one line and ends before the view bar on its side of the screen, and on the Gebäude
 * before «+ UG». Else `data-short` on the anchor takes them away (PersonsChip.module.css · .more).
 * Set on the DOM, not as state: the answer needs the layout of all of them. `key` = what changes the
 * chip's own width; empty = no words to say.
 */
export function useWordsIfRoom(anchor: RefObject<HTMLElement | null>, key: string) {
  useLayoutEffect(() => {
    const el = anchor.current, row = el?.closest('.wb-botleft'), pane = row?.parentElement
    if (!el || !row || !pane || !key) return
    const fit = () => {
      el.removeAttribute('data-short')
      const tiles = [...row.children].map((t) => t.getBoundingClientRect()).filter((b) => b.right > b.left)
      const left = Math.min(...tiles.map((b) => b.left)), right = Math.max(...tiles.map((b) => b.right))
      const top = Math.max(...tiles.map((b) => b.top)), bottom = Math.min(...tiles.map((b) => b.bottom))
      const meets = (o: Element | null, sameLine: boolean) => {
        const b = o?.getBoundingClientRect()
        return !!b && b.left > left && b.left < right + 8 && (!sameLine || (b.top < bottom && b.bottom > top))
      }
      // a tile that starts under another one's foot is on a second line.
      // «+ UG» is asked for its column alone: the stack is placed after this and may be moved
      if (top >= bottom || [...document.querySelectorAll('.view-bar')].some((o) => meets(o, true)) || meets(pane.querySelector(ADD_FLOOR), false)) el.setAttribute('data-short', '')
    }
    fit()
    // «+ UG» comes and goes without a change of size, with the right to write (a closed Einsatz)
    let floors = !!pane.querySelector(ADD_FLOOR)
    const mounted = new MutationObserver(() => {
      const now = !!pane.querySelector(ADD_FLOOR)
      if (now !== floors) { floors = now; fit() }
    })
    mounted.observe(pane, { childList: true, subtree: true })
    // the row's own width (a chip before this one came or went), the pane's and the screen's: the
    // Karte's pane has a box only in the split view (21-split.css)
    const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
    for (const box of [row, pane, document.documentElement]) sized?.observe(box)
    return () => { mounted.disconnect(); sized?.disconnect() }
  }, [anchor, key])
}
