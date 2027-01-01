import type { Pt } from './footprint'
import type { HouseDrawing } from './house'
import { inkOutline, OUTLINE_SIDE } from './inkOutline'
import { planRegionCropUrl } from './pdfRaster'
import { composeTiles } from './planTileRaster'
import { planUrl } from './whiteboard'

export interface HousePicture {
  canvas: HTMLCanvasElement
  /** the building in it (lib/inkOutline), in fractions of the picture */
  outline: Pt[] | null
}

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
 * keeps for offline use (lib/planTilePrefetch), or for a sheet without tiles from the PDF's own
 * raster (lib/pdfRaster). Rejects when this device has neither.
 */
export async function housePicture({ url, clip }: Pick<HouseDrawing, 'url' | 'clip'>, side: number): Promise<HousePicture> {
  const canvas = await composeTiles(planUrl(url), clip, side).catch(() => null) ?? await fromPdf(planUrl(url), clip, side)
  const small = scaled(canvas, canvas.width, canvas.height, OUTLINE_SIDE, { willReadFrequently: true })
  const outline = small.ctx ? inkOutline(small.ctx.getImageData(0, 0, small.canvas.width, small.canvas.height)) : null
  freeCanvas(small.canvas)
  return { canvas, outline }
}

async function fromPdf(url: string, clip: HouseDrawing['clip'], side: number): Promise<HTMLCanvasElement> {
  const img = new Image()
  img.src = (await planRegionCropUrl(url, clip)).url
  await img.decode()
  return scaled(img, img.naturalWidth, img.naturalHeight, side).canvas
}
