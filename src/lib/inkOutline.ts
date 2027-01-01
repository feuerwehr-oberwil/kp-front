import { convexHull, type Pt } from './footprint'

/** the long side of the small copy a drawing is read from: the walls are still there, a room stamp is not */
export const OUTLINE_SIDE = 200
/** a pixel darker than this in any channel is ink – plans carry light grey walls */
const INK = 242
/** parts this close to each other (px) belong together: a wall with a door in it */
const REACH = 2
/** a part with less ink than this share of the largest one is a label beside the building */
const SMALL = 0.1

/**
 * The outline a house storey is cut to: the convex hull of the building in a plan drawing, in
 * fractions of the picture – without the labels and arrows that stand apart from it. Null for an
 * empty picture. Convex on purpose: a wing's courtyard stays paper, and nothing of the building is cut.
 */
export function inkOutline({ data, width: w, height: h }: Pick<ImageData, 'data' | 'width' | 'height'>): Pt[] | null {
  const ink = new Uint8Array(w * h)
  for (let i = 0; i < ink.length; i++) ink[i] = Math.min(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) < INK ? 1 : 0
  // `part` of each pixel: 0 = none yet. Parts are found over the ink within REACH of each other
  const part = new Int32Array(w * h)
  const sizes: number[] = [0]
  const todo: number[] = []
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start] || part[start]) continue
    const id = sizes.length
    let size = 0
    part[start] = id
    todo.push(start)
    for (let at = todo.pop(); at != null; at = todo.pop()) {
      const x = at % w, y = (at - x) / w
      size++
      for (let dy = -REACH; dy <= REACH; dy++) for (let dx = -REACH; dx <= REACH; dx++) {
        const nx = x + dx, ny = y + dy, n = ny * w + nx
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || !ink[n] || part[n]) continue
        part[n] = id
        todo.push(n)
      }
    }
    sizes.push(size)
  }
  const most = Math.max(...sizes)
  if (!most) return null
  // a pixel is a square: its four corners, so a one-pixel wall at the edge is inside
  const pts: Pt[] = []
  for (let i = 0; i < part.length; i++) {
    if (!part[i] || sizes[part[i]] < most * SMALL) continue
    const x = i % w, y = (i - x) / w
    pts.push([x / w, y / h], [(x + 1) / w, y / h], [x / w, (y + 1) / h], [(x + 1) / w, (y + 1) / h])
  }
  return convexHull(pts)
}
