/**
 * Put `items` into at most `columns` columns as evenly as their order allows: the tallest column is
 * as short as it can be, and read down the columns the items keep their order. No column is empty
 * while there are items for it. `weight` is an item's height in any unit – give it the height at
 * rest, so an item that opens does not move its neighbours to another column.
 */
export function balanceColumns<T>(items: readonly T[], columns: number, weight: (item: T) => number): T[][] {
  const n = Math.min(columns, items.length)
  if (n < 1) return []
  const fill = (cap: number): T[][] | null => {
    const out: T[][] = [[]]
    let height = 0
    for (const [i, item] of items.entries()) {
      const col = out[out.length - 1]
      const w = weight(item)
      const colsLeft = n - out.length
      // the next column starts when this one is full, or when each item left needs its own
      if (col.length && (height + w > cap || items.length - i <= colsLeft)) {
        if (!colsLeft) return null
        out.push([item])
        height = w
      } else {
        col.push(item)
        height += w
      }
    }
    return out
  }
  // the best cap is the height of some run of neighbours
  const caps = items.flatMap((_, from) => {
    let sum = 0
    return items.slice(from).map((item) => (sum += weight(item)))
  })
  const tallest = Math.max(...items.map(weight))
  for (const cap of caps.filter((c) => c >= tallest).sort((a, b) => a - b)) {
    const filled = fill(cap)
    if (filled) return filled
  }
  return [[...items]]
}
