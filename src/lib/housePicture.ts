import type { Pt } from './footprint'
import type { HouseDrawing } from './house'
import { inkOutline, OUTLINE_SIDE } from './inkOutline'
import { planRegionUrl, REGION_DROPPED } from './pdfRaster'
import { composeTiles, tileSides } from './planTileRaster'
import { planUrl } from './whiteboard'

export interface HousePicture {
  canvas: HTMLCanvasElement
  /** the building in it (lib/inkOutline), in fractions of the picture */
  outline: Pt[] | null
}

/** a picture smaller than this shows no walls */
const COARSEST = 100
/** a tile that takes longer gives way to a softer one: the storeys wait for each other */
const TILE_MS = 12_000

const sized = (w: number, h: number) => {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w)); canvas.height = Math.max(1, Math.round(h))
  return canvas
}
const scaled = (from: CanvasImageSource, w: number, h: number, side: number, opts?: CanvasRenderingContext2DSettings) => {
  const k = Math.min(1, side / Math.max(w, h))
  const canvas = sized(w * k, h * k), ctx = canvas.getContext('2d', opts)
  if (ctx) ctx.imageSmoothingQuality = 'high'
  ctx?.drawImage(from, 0, 0, canvas.width, canvas.height)
  return { canvas, ctx }
}
/** Safari keeps a dropped canvas' pixels until it collects it, unless it is emptied first */
export const freeCanvas = (canvas: HTMLCanvasElement) => { canvas.width = 0; canvas.height = 0 }

/**
 * One storey drawing as a small picture, `side` px at most: from the server's tiles, which the device
 * keeps for offline use (lib/planTilePrefetch) – softer ones where the sharp ones are not all here – or
 * for a sheet without tiles from the PDF, at this size only (lib/pdfRaster). Rejects when this device has
 * neither, and when `signal` drops it: then it asks for nothing more and holds no pixels.
 */
export async function housePicture({ url, clip }: Pick<HouseDrawing, 'url' | 'clip'>, side: number, signal: AbortSignal): Promise<HousePicture> {
  const canvas = await fromTiles(planUrl(url), clip, side, signal) ?? await fromPdf(planUrl(url), clip, side, signal)
  const small = scaled(canvas, canvas.width, canvas.height, OUTLINE_SIDE, { willReadFrequently: true })
  const outline = small.ctx ? inkOutline(small.ctx.getImageData(0, 0, small.canvas.width, small.canvas.height)) : null
  freeCanvas(small.canvas)
  return { canvas, outline }
}

const keepOn = (signal: AbortSignal) => { if (signal.aborted) throw new Error('house closed') }

async function fromTiles(url: string, clip: HouseDrawing['clip'], side: number, signal: AbortSignal): Promise<HTMLCanvasElement | null> {
  for (const px of await tileSides(url, clip, side, COARSEST)) {
    keepOn(signal)
    try { return await composeTiles(url, clip, px, { signal, tileMs: TILE_MS }) } catch { /* a tile of this level is not here */ }
  }
  keepOn(signal)
  return null
}

async function fromPdf(url: string, clip: HouseDrawing['clip'], side: number, signal: AbortSignal): Promise<HTMLCanvasElement> {
  const render = () => planRegionUrl(url, clip, side * side, side, () => !signal.aborted)
  const img = new Image()
  // a house closed just before may have dropped the very render this one shares: only then it is asked for again
  img.src = await render().catch((e: unknown) => {
    if (signal.aborted || !(e instanceof Error && e.message === REGION_DROPPED)) throw e
    return render()
  })
  keepOn(signal)
  await img.decode()
  keepOn(signal)
  return scaled(img, img.naturalWidth, img.naturalHeight, side).canvas
}
