/*
 * *ONE page head, ONE ROW* (28.09.2026, owner: «fix the headers, especially the one from the
 * trupps, which occupies way too much vertical space … as much space for the actual content as
 * possible»). Trupps (the Atemschutz-Link board too), Anwesenheit, Material, Checkliste and
 * Rapport wear one shape at every width ≥ 360: the titles block left — the `<h2>` and AT MOST
 * one quiet line under it («✓ Gespeichert», the counts, the Checkliste's subtitle) — the tiles
 * right, the title on the tiles' centre line (r23); `--tap` + `--head-pad-y` above and below (60px on a phone, 68
 * above; Surface.module.css · `.head`, tokens · `--head-*`). What does not fit gives up WORDS,
 * MEASURED, never per breakpoint (`lib/pageHeadFit` · `usePageHeadFit`, on the top bar's
 * `climbLadder`): (1) the quiet line's time («Gespeichert um 23:21» → «Gespeichert»), (2) the
 * tiles fold TOGETHER, ONE rank for the row: each tile's word moves UNDER its glyph at 11/700 (its
 * short word where it has one), a count stays beside its glyph («⚠ 4») – a folded tile is never a
 * bare glyph, on any device (owner picks HEADS.9 and 24a, button sweep 17.11.2026; 13-incident ·
 * «fold»; it was one tile at a time, to a bare glyph on a tablet) – the primary too, to its glyph
 * over its short word («+» over «Trupp»), told apart by its fill alone (round 18.11.2026 #5), (3) a
 * head's own last words (the quiet «✓ Gespeichert» keeps its ✓ — a LOUD sync state never folds; the
 * Rapport's title says the nav's «Rapport»), (4) the rare tiles move into the head's «⋯ Mehr»
 * (`data-fit-more`), and only as the LAST resort (≤ 359px, a locale that cannot fit) the tiles
 * take a second row (`data-fit-wrap`). Each head states its ladder where
 * its tiles are drawn — `data-fold="<rank>"` on the part, `.fold-long` / `.fold-short` inside
 * it (`HEAD_FOLD` in AtemschutzView / AnwesenheitView, `RP_FOLD` in ReportPreflight); text that
 * must never be cut wears `data-fit-check`, and every `<h2>` is checked. A new tile takes a rank
 * in that ladder — never a `useIsPhone` word switch, never a `@media` that drops a label, never
 * a row of its own. The 27.09. «Trupps head: the title line, then the tile row under it» (a
 * 121px phone head, 190 on the 820 tablet with «+ Trupp anmelden» wrapped to a third row) is
 * superseded, and so is «icons below 1080px» on the Rapport. The one tile family stays:
 * `.headTile` (Atemschutz.module.css) / `.head-tile` (13-incident.css).
 */

import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { WIDE_QUERY } from './breakpoints'
import { climbLadder, useHeadFit } from './useHeadFit'

/**
 * The PAGE HEAD's ladder (28.09.2026, owner: «fix the headers … as much space for the actual
 * content as possible») — Trupps, Anwesenheit, Material, Checkliste and Einsatzrapport, the
 * Atemschutz-Link board included.
 *
 * A page head is ONE ROW: the titles block on the left (the <h2> and at most one quiet line
 * under it — «✓ Gespeichert», the counts), the tiles on the right, the title on their centre line. What
 * does not fit gives up WORDS, measured rather than ruled per breakpoint — the top bar's way
 * (lib/useHeadFit), on the same `climbLadder`:
 *
 *   1. the quiet line drops its time («Gespeichert um 23:21» → «Gespeichert»),
 *   2. the tiles fold TOGETHER — one rank for the whole row, never one tile at a time (owner pick
 *      24a, 17.11.2026): each word stands under its glyph (its short word where it has one), a
 *      count stays beside its icon («⚠ 4»). The primary folds with them («+» over «Trupp», its
 *      fill the only difference – round 18.11.2026 #5, owner: «Stack too. Primary difference
 *      should be color.»; it shortened a rank later, beside its own glyph). The ladder measures
 *      those narrower tiles like any other fold,
 *   3. the quiet line keeps its MARK («✓» — the sentence stays its `title`, and a LOUD state never
 *      folds: it is not a quiet line). That is the handed-over phone board's quiet state since
 *      09.09., and what buys the 390px Trupps head its one row while an alarm tile stands,
 *   4. the tiles close up: 6px apart and 8px inside a worded tile (`data-fit-tight` — the top bar's
 *      «gaps» rung; every tile stays a tap wide), which is what fits a 360px phone,
 *   5. a head with a «⋯ Mehr» tile moves its rare tiles into it (`data-fit-more`; Sol review, PR
 *      #702: the 390px Trupps head with ⚠, «Entfernte Trupps», «Teilen», «Ton freigeben» and
 *      «+ Trupp» wrapped to 164px) – they stay one tap further, never off the screen,
 *   6. only then — ≤ 359px, or a locale that cannot fit — the tiles take a second row (and open up
 *      again: that row has the room; the rare tiles come back out of «Mehr»).
 *
 * Before step 1, on a wide monitor only (breakpoints · WIDE_QUERY): the page's SEARCH and its filters
 * stand in the head, left of the view switch or the tiles, while the field keeps SEARCH_MIN there with
 * every word unfolded. It is the first thing to leave: without that room the search takes its own row
 * under the head, as on every smaller screen, and the ladder starts. See `usePageHeadFit`.
 *
 * The contract is markup, so every head states its own ladder where its tiles are drawn:
 *   - `data-fold="<rank>"` on each part that can give (the quiet line, a tile). Lower ranks give
 *     first; parts sharing a rank give together — every tile of a head shares ONE rank, the primary too.
 *     The ranks PRESENT are the steps — a tile that is not rendered (no alarm, nothing deleted)
 *     costs no step. The quiet line gives twice and lists two ranks (`data-fold="1 3"`: the time
 *     first, the word much later); a tile never does.
 *   - inside it, `.fold-long` is what shows until the part is folded and `.fold-short` what shows
 *     after; a folded tile shows its word (the short one, else the long one) UNDER its glyph
 *     (13-incident.css · «fold»); a count chip that must stay beside its glyph says
 *     `data-fold-beside`. The glyph is never `.fold-long`: it stays.
 *   - `data-more` on a tile that may move into the head's «Mehr» (step 5), and `data-more-tile` on
 *     that «Mehr» tile, a menu that repeats those tiles' actions (13-incident.css · «fold» shows
 *     one or the other). A head without a `data-more-tile` skips the step.
 *   - `data-fit-check` on text that must not be cut (a sync line, the Rapport's chip label); every
 *     <h2> in the head is checked anyway, except one marked `data-fit-free` (a title that is
 *     SUPPOSED to truncate, like the handed-over phone board's Einsatz name).
 *   - `data-search-slot` on an empty box in the head where the search may stand, and
 *     `data-search-line` on whichever box holds the search now (the slot or the row).
 * The head gets `data-folded="<level>"` on each folded part (how many of its ranks have come),
 * `data-fit="<step>"` on itself, `data-fit-tight` from step 4, `data-fit-more` at step 5 and
 * `data-fit-wrap` at the last (Surface.module.css · the wrap); `data-fit-search` while the search
 * stands in it (Surface.module.css · the search on a wide screen).
 */

/** The fold ranks present, ascending and distinct: one ladder step each, then the second row. */
export function foldRanks(ranks: readonly number[]): number[] {
  return [...new Set(ranks.filter((r) => Number.isFinite(r)))].sort((a, b) => a - b)
}

/** A part's own ranks, from its `data-fold` («1» or «1 8»). */
export function partRanks(attr: string | undefined): number[] {
  return (attr ?? '').split(/\s+/).filter(Boolean).map(Number).filter((r) => Number.isFinite(r))
}

/**
 * How far a part with these ranks has folded at `step` (0 = not at all, 1 = its first word gone,
 * 2 = its second …). `ranks` is the head's whole ladder (foldRanks); steps past it fold everything.
 */
export function foldLevel(ranks: readonly number[], step: number, own: readonly number[]): number {
  if (step <= 0 || !ranks.length) return 0
  const reached = ranks[Math.min(step, ranks.length) - 1]
  return own.filter((r) => r <= reached).length
}

/** Does the head NOT fit — something painting past its edge, or a title / checked text cut? */
export function pageHeadCrowded(head: HTMLElement): boolean {
  if (head.scrollWidth > head.clientWidth + 1) return true
  for (const el of head.querySelectorAll<HTMLElement>('h2:not([data-fit-free]), [data-fit-check]')) {
    if (el.offsetParent === null) continue
    if (el.scrollWidth > el.clientWidth + 1) return true
    // a checked line ellipsizes in its last span (the sync line's word, the chip's count)
    for (const c of el.querySelectorAll<HTMLElement>(':scope span')) {
      if (c.offsetParent !== null && c.clientWidth > 0 && c.scrollWidth > c.clientWidth + 1) return true
    }
  }
  return false
}

/** The gap between the search field and its filters, SurfaceControls · `.controls`. */
const SEARCH_GAP = 8

/** The width the filters beside the search field take, wherever the line stands now. */
function filtersWidth(head: HTMLElement): number {
  const filters = head.parentElement?.querySelectorAll<HTMLElement>('[data-search-line] > button') ?? []
  return [...filters].reduce((sum, el) => sum + el.offsetWidth + SEARCH_GAP, 0)
}

/** Fold step by step until the head fits; returns the step it stopped at (0 = nothing folded). */
export function fitPageHead(head: HTMLElement, crowded: (head: HTMLElement) => boolean = pageHeadCrowded): number {
  const parts = [...head.querySelectorAll<HTMLElement>('[data-fold]')].map((el) => ({ el, own: partRanks(el.dataset.fold) }))
  const ranks = foldRanks(parts.flatMap((p) => p.own))
  const tight = ranks.length + 1
  // the «Mehr» step stands between closing up and the second row, only where a head has the tile
  const more = head.querySelector('[data-more-tile]') ? tight + 1 : null
  const wrap = (more ?? tight) + 1
  const apply = (step: number) => {
    for (const { el, own } of parts) {
      const level = foldLevel(ranks, step, own)
      if (level) el.dataset.folded = String(level)
      else delete el.dataset.folded
    }
    head.toggleAttribute('data-fit-tight', step >= tight && step < wrap)
    head.toggleAttribute('data-fit-more', step === more)
    head.toggleAttribute('data-fit-wrap', step === wrap)
    head.dataset.fit = String(step)
  }
  const slot = head.querySelector<HTMLElement>('[data-search-slot]')
  if (slot && window.matchMedia?.(WIDE_QUERY).matches) {
    apply(0)
    slot.style.setProperty('--search-filters', `${filtersWidth(head)}px`)
    head.toggleAttribute('data-fit-search', true)
    if (!crowded(head)) return 0
  }
  head.removeAttribute('data-fit-search')
  return climbLadder(wrap, apply, () => crowded(head))
}

/** Keep a page head fitted — on `key`, on a resize, and whenever its own width changes.
 *  Returns whether the search belongs in the head's `data-search-slot`: the page draws it there or in
 *  its own row. A field that had the focus gets it back in its new place, the caret where it was. */
export function usePageHeadFit(ref: RefObject<HTMLElement | null>, key: string): boolean {
  const [searchInHead, setSearchInHead] = useState(false)
  const placed = useRef(false)
  const caret = useRef<{ from: number | null; to: number | null } | null>(null)
  const searchField = (head: HTMLElement | null) =>
    head?.parentElement?.querySelector<HTMLInputElement>('[data-search-line] input') ?? null
  const fit = useCallback((head: HTMLElement) => {
    // read before the fit: it hides the slot, and a hidden field has lost the focus
    const field = searchField(head)
    const focused = !!field && field === document.activeElement
    fitPageHead(head)
    const inHead = head.hasAttribute('data-fit-search')
    if (inHead === placed.current) return
    placed.current = inHead
    if (focused) caret.current = { from: field.selectionStart, to: field.selectionEnd }
    setSearchInHead(inHead)
  }, [])
  useHeadFit(ref, key, fit, true)
  useLayoutEffect(() => {
    const kept = caret.current
    caret.current = null
    const field = searchField(ref.current)
    if (!kept || !field || document.activeElement !== document.body) return
    field.focus({ preventScroll: true })
    field.setSelectionRange(kept.from, kept.to)
  }, [ref, searchInHead])
  return searchInHead
}
