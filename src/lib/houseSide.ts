// The list beside the house (components/BuildingHouse): every symbol and Trupp stands in one column at the
// side, with a line to its spot, so that none covers another. Where each row stands; no DOM.

/** a mark that wants a row: how high its spot is on the screen, and how tall the row is */
export interface SideItem { y: number; h: number; open: boolean }

/** the free px between two rows */
const GAP = 8

/**
 * The middle of each item's row, as near to its spot as the others let it, in the order of `items`; null
 * = no room, it stands on its spot. Where not all fit, the open storey's come first; where even those do
 * not, they move together.
 */
export function sideRows(items: readonly SideItem[], top: number, bottom: number): (number | null)[] {
  const rows = items.map((): number | null => null), room = Math.max(0, bottom - top)
  const tall = (list: readonly number[]) => list.reduce((sum, i) => sum + items[i].h + GAP, -GAP)
  const all = items.map((_, i) => i).sort((a, b) => items[a].y - items[b].y || a - b)
  const taken = tall(all) <= room ? all : all.filter((i) => items[i].open)
  if (!taken.length) return rows
  const over = tall(taken) - room
  const step = over > 0 && taken.length > 1 ? GAP - over / (taken.length - 1) : GAP
  // down the column, each no higher than the one before lets it, and no lower than those after it need
  let free = top, rest = taken.reduce((sum, i) => sum + items[i].h + step, -step)
  for (const i of taken) {
    const { y, h } = items[i]
    const at = Math.max(free, Math.min(y - h / 2, bottom - rest))
    rows[i] = at + h / 2
    free = at + h + step
    rest -= h + step
  }
  return rows
}
