/** the room a name beside its symbol needs */
const TAG_ROOM_PX = 280
/** what the nav rail covers of the map's left edge; a phone has none */
const RAIL_PX = 120

/** Where the name stands at a symbol drawn at `x`, `y` in a map `w` wide: on the right, else on the
 *  left, else above it (below it near the top, where the bars are). Beside a Trupp never on the
 *  right: the Trupp's own name is there. */
export function tagPlace({ x, y }: { x: number; y: number }, w: number, trupp: boolean, phone: boolean): { anchor: 'left' | 'right' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'; offset: [number, number] } {
  const edge = phone ? 8 : RAIL_PX
  if (!trupp && x <= w - TAG_ROOM_PX) return { anchor: 'left', offset: [24, 0] }
  if (x >= edge + TAG_ROOM_PX) return { anchor: 'right', offset: [-24, 0] }
  const below = y < 200
  const dy = below ? 34 : -34
  return x < w / 2
    ? { anchor: below ? 'top-left' : 'bottom-left', offset: [Math.max(-12, edge - x), dy] }
    : { anchor: below ? 'top-right' : 'bottom-right', offset: [12, dy] }
}
