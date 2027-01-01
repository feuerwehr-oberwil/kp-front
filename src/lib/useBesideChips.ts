import { useLayoutEffect, type RefObject } from 'react'

const GAP = 8

/** Where a bottom-centre bar goes when the chips at the bottom left («Personen · 2 nicht gerettet»)
 *  reach into its place: `shift` px to the right, or – where the view bar leaves no room there –
 *  `raise`, above them. All x in screen px. */
export function besideChips(centre: number, width: number, chipsRight: number, limit: number): { shift: number; raise: boolean } {
  const over = chipsRight + GAP - (centre - width / 2)
  if (over <= 0) return { shift: 0, raise: false }
  return centre + width / 2 + over + GAP <= limit ? { shift: Math.ceil(over), raise: false } : { shift: 0, raise: true }
}

/** Keeps the action bar of a selection (SelectionBar, TwinTeamPill's dock) and the Koordinaten card off the chip row, from
 *  tablet width up: writes `--beside-x`, or `data-raised` and `--beside-y`, on the bar (11-measure.css). On the DOM,
 *  not as state: the answer needs the layout of both. A phone has the chips step aside instead. */
export function useBesideChips(bar: RefObject<HTMLElement | null>, key: unknown = null) {
  useLayoutEffect(() => {
    const el = bar.current
    if (!el) return
    const boxes = (sel: string) => [...document.querySelectorAll(sel)].map((o) => o.getBoundingClientRect()).filter((b) => b.width > 0)
    const fit = () => {
      const chips = boxes('.wb-botleft > *')
      const at = el.getBoundingClientRect()
      const centre = (at.left + at.right) / 2 - (parseFloat(el.style.getPropertyValue('--beside-x')) || 0)
      const right = boxes('.view-bar, .maplibregl-ctrl-bottom-right').filter((b) => b.left > centre)
      const { shift, raise } = chips.length
        ? besideChips(centre, el.offsetWidth, Math.max(...chips.map((b) => b.right)), Math.min(window.innerWidth, ...right.map((b) => b.left)))
        : { shift: 0, raise: false }
      el.style.setProperty('--beside-x', `${shift}px`)
      // the chips may stand on two lines
      if (raise) el.style.setProperty('--beside-y', `${window.innerHeight - Math.min(...chips.map((b) => b.top)) + GAP}px`)
      el.toggleAttribute('data-raised', raise)
    }
    fit()
    const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
    sized?.observe(el)
    sized?.observe(document.documentElement)
    // its pane: the split view and its divider move the bar without a resize of either
    const pane = el.closest('.map-pane, .page-pane')
    if (pane) sized?.observe(pane)
    // the row itself comes with its first chip, also from another device: observing it fits the bar
    let rows: Element[] = []
    const watchRows = () => {
      const now = [...document.querySelectorAll('.wb-botleft')]
      if (now.length === rows.length && now.every((row, i) => row === rows[i])) return
      for (const row of rows) sized?.unobserve(row)
      rows = now
      for (const row of rows) sized?.observe(row)
      fit()
    }
    watchRows()
    const mounted = new MutationObserver(watchRows)
    mounted.observe(document.querySelector('.app') ?? document.body, { childList: true, subtree: true })
    return () => { sized?.disconnect(); mounted.disconnect() }
  }, [bar, key])
}
