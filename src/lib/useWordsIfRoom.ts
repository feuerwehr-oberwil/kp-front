import { useLayoutEffect, type RefObject } from 'react'

/**
 * Says a chip's words while its row (`.wb-botleft`) has the room: with them, the row stays on one
 * line and ends before the view bar on its side of the screen, and on the Gebäude before «+ UG»,
 * which stands in the middle down there. Else `data-short` on the anchor takes them away
 * (PersonsChip.module.css · .more). Set on the DOM, not as state: the answer needs the layout of
 * both. `key` = what changes the chip's own width; empty = no words to say.
 */
export function useWordsIfRoom(anchor: RefObject<HTMLElement | null>, key: string) {
  useLayoutEffect(() => {
    const el = anchor.current, row = el?.closest('.wb-botleft'), pane = row?.parentElement
    if (!el || !row || !pane || !key) return
    const fit = () => {
      el.removeAttribute('data-short')
      const at = el.getBoundingClientRect(), first = (row.firstElementChild ?? el).getBoundingClientRect()
      const wrapped = at.top >= first.bottom
      const meets = (sel: string, from: ParentNode, sameLine: boolean) => [...from.querySelectorAll(sel)].some((o) => {
        const b = o.getBoundingClientRect()
        return b.left > first.left && b.left < at.right + 8 && (!sameLine || (b.top < at.bottom && b.bottom > at.top))
      })
      // «+ UG» is asked for its column alone: the stack is placed after this and may be moved
      if (wrapped || meets('.view-bar', document, true) || meets('.wb-floor-add-down', pane, false)) el.setAttribute('data-short', '')
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return
    // the row's own width (a chip before this one came or went), the pane's and the screen's: the
    // Karte's pane has a box only in the split view (21-split.css)
    const watch = new ResizeObserver(fit)
    for (const box of [row, pane, document.documentElement]) watch.observe(box)
    return () => watch.disconnect()
  }, [anchor, key])
}
