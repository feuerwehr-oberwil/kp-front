import { useLayoutEffect, useState, type RefObject } from 'react'

/**
 * The width a row of NON-shrinking items needs: the items side by side, the gaps between them,
 * and the inline padding of the frame around the row. The WheelPopover sizes itself by it, so
 * its Leeren · Jetzt · OK fit in any language without a table of estimates (WheelPicker).
 *
 *   const need = useRowNeed(actionsRef, popoverRef)   // 0 until measured
 *
 * Measured before the first paint, and again whenever an item changes size – a word measured in
 * the fallback face before Sora arrived is the usual case. The items must not shrink or wrap
 * (`flex: none; white-space: nowrap`), or the row measures its squeezed size.
 */
export function useRowNeed(row: RefObject<HTMLElement | null>, frame: RefObject<HTMLElement | null>): number {
  const [need, setNeed] = useState(0)
  useLayoutEffect(() => {
    const el = row.current
    const box = frame.current
    if (!el || !box) return
    const measure = () => {
      const pad = getComputedStyle(box)
      setNeed(rowNeed([...el.children].map((c) => c.getBoundingClientRect().width),
        getComputedStyle(el).columnGap, pad.paddingLeft, pad.paddingRight))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    for (const c of el.children) ro.observe(c)
    return () => ro.disconnect()
  }, [row, frame])
  return need
}

/** The arithmetic of `useRowNeed`, pure: widths + (n − 1) gaps + both paddings, rounded up to a
 *  whole pixel. CSS lengths come in as computed strings; one that does not parse counts 0. */
export function rowNeed(widths: number[], gap: string, padLeft: string, padRight: string): number {
  const px = (v: string) => Number.parseFloat(v) || 0
  const sum = widths.reduce((a, w) => a + w, 0)
  return Math.ceil(sum + px(gap) * Math.max(0, widths.length - 1) + px(padLeft) + px(padRight))
}
