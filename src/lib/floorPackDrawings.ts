import type { PlanPt } from './georef'

/*
 * The storey drawings of a ONE-page floor pack (Modul 6 with its storeys side by side), and how a
 * point crosses between such a sheet and the ground. The pack has ONE map fit, measured on its
 * reference drawing, so a point in any other drawing must first be laid onto the reference: plus
 * that drawing's join shift, the same one the Gebäude stack uses (lib/floorPackBinding ·
 * joinShifts). Without it a symbol in the 2. OG drawing stood in the street (owner, 19.11.2026).
 *
 * Read by the bake (tacticalObjects) and its inverse (planProjection) through `PlanFit.drawings`,
 * which `floorPackBinding · joinedDrawings` fills. No runtime imports: the bake is in the entry
 * chunk, and the pack code must not come in with it.
 */

type Clip = [number, number, number, number]

/** One storey drawing on its page: which one (storey + part, as `floorKey`), its rectangle in the
 *  sheet's normalized coordinates, and `shift` – its point p is the reference's point p + shift. */
export interface JoinedDrawing {
  storey: number
  part: number
  clip: Clip
  shift: [number, number]
  /** THE reference drawing. Told by this mark, never by a zero shift: another drawing can have a
   *  zero shift too. */
  reference?: true
}

/** The kinds that cross through their drawing: one point each, in the Entity's and the BoardAnno's
 *  word. Leitungen, Flächen, circles and a Trupp with its breadcrumbs go straight through the fit
 *  (follow-up, docs/plans-and-buildings.md). */
export const JOINED_KINDS: ReadonlySet<string> = new Set(['symbol', 'note', 'text', 'shape'])

/** the drawing at (x, y), or null outside every drawing */
export const drawingAt = <D extends { clip: Clip }>(drawings: readonly D[], x: number, y: number): D | null =>
  drawings.find(({ clip: [x0, y0, x1, y1] }) => x >= x0 && x <= x1 && y >= y0 && y <= y1) ?? null

/** A sheet point laid onto the reference drawing. Outside every drawing it is paper and stays. */
export function onReference(drawings: readonly JoinedDrawing[] | undefined, p: PlanPt): PlanPt {
  const d = drawings && drawingAt(drawings, p.x, p.y)
  return d ? { x: p.x + d.shift[0], y: p.y + d.shift[1] } : p
}

/** Reference point `q` in drawing `d`'s frame (`null` = bare paper), but only if that sheet point
 *  lies IN `d`: anywhere else the bake would read it back as another drawing's point. */
export function inFrame(drawings: readonly JoinedDrawing[], q: PlanPt, d: JoinedDrawing | null): PlanPt | null {
  const p = d ? { x: q.x - d.shift[0], y: q.y - d.shift[1] } : q
  return drawingAt(drawings, p.x, p.y) === d ? p : null
}

/** Where a ground point of storey `storey` stands on the sheet: in that storey's drawing (of
 *  several wings the one that holds it), else in the reference drawing, else on bare paper. `null`
 *  = this sheet cannot show it. */
export function onSheetOfStorey(drawings: readonly JoinedDrawing[], q: PlanPt, storey: number | null | undefined): PlanPt | null {
  const own = storey == null ? [] : drawings.filter((d) => d.storey === storey)
  for (const d of [...own, ...drawings.filter((x) => x.reference), null]) {
    const p = inFrame(drawings, q, d)
    if (p) return p
  }
  return null
}
