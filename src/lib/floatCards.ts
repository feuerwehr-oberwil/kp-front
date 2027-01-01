// ONE card open at a time in the floating chip row (owner, staging 27.10.2026: the Gebäude card and
// the «Messungen» list stood open together, one over the other – «check why it … can be opened with
// other things»).
//
// The row's cards (BuildingFloat's Gebäude card, the Messungen list, …) are non-modal and each keeps
// its own `open` state, so nothing tied them together. Each one calls `useOnlyOpenCard(open, close)`:
// the moment it opens it says so here, and every other open card closes itself. A card that does not
// call it is not closed by the others and does not close them – joining is one line.

import { useEffect, useId, useMemo, useRef, type RefObject } from 'react'

const listeners = new Set<(id: string) => void>()

/** `open` this card, `close` it (called when ANOTHER card of the row opens). */
export function useOnlyOpenCard(open: boolean, close: () => void) {
  const id = useId()
  const latest = useRef({ open, close })
  useEffect(() => { latest.current = { open, close } })
  useEffect(() => {
    // only an OPEN card closes: `close` may do more than hide (BuildingFloat marks the card read)
    const onOpen = (other: string) => { if (other !== id && latest.current.open) latest.current.close() }
    listeners.add(onOpen)
    return () => { listeners.delete(onOpen) }
  }, [id])
  useEffect(() => {
    if (open) for (const l of [...listeners]) l(id)
  }, [open, id])
}

/** marks a chip of the floating row (`.wb-botleft`) that opens a card of its own */
export const cardCell = { 'data-card-cell': '' }

/** the row holds four such chips: the building, «Personen», «Messungen», «Magazin» */
const OTHERS = [0, 1, 2]

/**
 * The other card chips of `anchor`'s row, for `useLayer · inside`. A tap on one must not close this
 * card on the press: the row gets narrower then, and the chip moves away before the finger lifts.
 * Its click opens the other card, which closes this one (`useOnlyOpenCard`).
 */
export function useOtherCells(anchor: RefObject<HTMLElement | null>): RefObject<HTMLElement | null>[] {
  return useMemo(() => OTHERS.map((i) => ({
    get current() {
      const cells = anchor.current?.closest('.wb-botleft')?.querySelectorAll<HTMLElement>('[data-card-cell]') ?? []
      return [...cells].filter((c) => c !== anchor.current)[i] ?? null
    },
  })), [anchor])
}
