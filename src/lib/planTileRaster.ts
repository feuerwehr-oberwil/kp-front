/**
 * A RASTER of a tiled sheet (or of one region of it), composed from the server's tiles.
 *
 * Several callers want pixels rather than a view: the Karte's plan backdrop and the ink scan
 * that trims a new Gebäude's frame. Each used to
 * take them from a pdf.js bake — one more multi-second walk over the page's display list and a
 * page-sized bitmap held for it (components/PdfViewport). For a sheet with a pyramid the same
 * pixels are a handful of small images away, so they are drawn from those instead; `null` means
 * «no pyramid here» and the caller keeps its pdf.js path.
 */
import {
  loadTileManifest, pickLevel, sheetLayout, sourcePages, tileSource, tileUrl, visibleTiles,
} from './planTiles'

type Clip = readonly [number, number, number, number]
const WHOLE: Clip = [0, 0, 1, 1]

/** For a caller with a softer picture to fall back on: `signal` drops the raster, and a tile that takes
 *  longer than `tileMs` counts as missing. Without it a tile may take as long as the link needs. */
export interface TilePatience { signal: AbortSignal; tileMs: number }

async function tileImage(url: string, patience?: TilePatience): Promise<ImageBitmap> {
  const load = async (signal?: AbortSignal) => {
    const res = await fetch(url, { credentials: 'same-origin', signal })
    if (!res.ok) throw new Error(`tile ${res.status}`)
    return createImageBitmap(await res.blob())
  }
  if (!patience) return load()
  // one signal of the two by hand: AbortSignal.any is missing on older iPadOS
  const either = new AbortController(), stop = () => either.abort()
  if (patience.signal.aborted) stop()
  patience.signal.addEventListener('abort', stop)
  const timer = setTimeout(stop, patience.tileMs)
  try {
    return await load(either.signal)
  } finally {
    clearTimeout(timer)
    patience.signal.removeEventListener('abort', stop)
  }
}

/** how the clip lies on a layout: its size in sheet fractions, and its height / width */
const clipShape = ([x0, y0, x1, y1]: Clip, aspect: number) => ({ cw: x1 - x0, ch: y1 - y0, shape: ((y1 - y0) * aspect) / (x1 - x0) })
/** the picture's size in whole px: the clip's own shape, its long side at `maxSide`. Which level covers it
 *  is asked of THIS width, in both functions below, or they disagree at the edge between two levels */
const outSize = (maxSide: number, shape: number) => ({
  outW: Math.max(1, Math.round(shape >= 1 ? maxSide / shape : maxSide)),
  outH: Math.max(1, Math.round(shape >= 1 ? maxSide : maxSide * shape)),
})

/**
 * The sides to ask `composeTiles` for, one after the other, by a caller that takes a softer picture
 * over none: `maxSide`, then the clip's own size in every coarser level of the pyramid, down to
 * `minSide`. Empty when the sheet has no tiles, or this device does not know of them.
 */
export async function tileSides(url: string, clip: Clip, maxSide: number, minSide: number): Promise<number[]> {
  const source = tileSource(url)
  const manifest = source && await loadTileManifest(source).catch(() => null)
  if (!source || !manifest) return []
  const layout = sheetLayout(sourcePages(manifest, source))
  const { cw, shape } = clipShape(clip, layout.aspect)
  const box = layout.boxes.find((b) => clip[1] < b.top + b.height && clip[3] > b.top)
  if (!box || !(cw > 0)) return []
  const first = pickLevel(box.page, (outSize(maxSide, shape).outW / cw) * box.width)
  const coarser = box.page.levels.filter((l) => l.width < first.width)
    .map((l) => Math.round((l.width / box.width) * cw * Math.max(1, shape)))
  return [maxSide, ...coarser.filter((side) => side >= minSide).sort((a, b) => b - a)]
}

/**
 * `clip` of the sheet behind `url` (fractions of the sheet as the BOARD lays it out — for a
 * single page that is the page), drawn `maxSide` px on its long side at most, on white.
 * Resolves null when the sheet has no tiles; REJECTS when it has but one could not be had.
 */
export async function composeTiles(url: string, clip: Clip = WHOLE, maxSide = 1800, patience?: TilePatience): Promise<HTMLCanvasElement | null> {
  const source = tileSource(url)
  if (!source || typeof createImageBitmap !== 'function') return null
  const manifest = await loadTileManifest(source).catch(() => null)
  if (!manifest) return null
  const layout = sheetLayout(sourcePages(manifest, source))
  const [cx0, cy0, cx1, cy1] = clip
  const { cw, ch, shape } = clipShape(clip, layout.aspect)
  if (!(cw > 0) || !(ch > 0)) return null
  const { outW, outH } = outSize(maxSide, shape)
  const canvas = document.createElement('canvas')
  canvas.width = outW
  canvas.height = outH
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no 2d ctx')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, outW, outH)
  ctx.imageSmoothingQuality = 'high'
  try {
    for (const box of layout.boxes) {
      // this page's part of the clip, in PAGE fractions
      const rect: [number, number, number, number] = [
        Math.max(0, (cx0 - box.left) / box.width), Math.max(0, (cy0 - box.top) / box.height),
        Math.min(1, (cx1 - box.left) / box.width), Math.min(1, (cy1 - box.top) / box.height),
      ]
      if (rect[2] <= rect[0] || rect[3] <= rect[1]) continue
      // px the WHOLE page would span at the output's resolution — what the level has to cover
      const level = pickLevel(box.page, (outW / cw) * box.width)
      for (const t of visibleTiles(level, manifest.tileSize, rect)) {
        const bitmap = await tileImage(tileUrl(source, box.page.page, level.z, t.x, t.y), patience)
        try {
          if (patience?.signal.aborted) throw new Error('raster dropped')
          const sx = box.left + t.left * box.width, sy = box.top + t.top * box.height // sheet fractions
          ctx.drawImage(
            bitmap,
            ((sx - cx0) / cw) * outW, ((sy - cy0) / ch) * outH,
            ((t.width * box.width) / cw) * outW + 0.5, ((t.height * box.height) / ch) * outH + 0.5,
          )
        } finally {
          bitmap.close?.()
        }
      }
    }
  } catch (e) {
    canvas.width = canvas.height = 0 // Safari keeps the pixels of a dropped canvas for a while
    throw e
  }
  return canvas
}
