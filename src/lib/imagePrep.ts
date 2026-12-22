// Make a camera photo uploadable — for the Rapport-Beilagen (and anything else that takes a
// picture straight off a phone).
//
// Two things go wrong with a raw camera file, and both fail SILENTLY where it hurts most:
//   · the server accepts jpeg/png/webp only (api/media), and an iPhone hands over HEIC,
//   · a modern phone photo is 4–12 MB, over the upload cap a deployment sets (the demo: 5 MB).
// Either way the upload 4xx'd, the Beilage stayed a local blob: URL, and the printed Rapport
// quietly came out without the picture. Re-encoding here removes both causes at once.
//
// Downscaling is not a compromise for this job: a Beilage prints at ~180 mm wide, so ~2200 px on
// the long edge is already more than the paper can show. What matters is that the document stays
// READABLE, which is what the long edge buys.
//
// ⚠️ Every decode in this file runs through ONE lane (lib/serialQueue). A decode is the full
// bitmap of the camera file (~48 MB for 12 MP) plus a canvas, and a ten-photo multi-select used to
// start ten of them in the same tick — enough to have an iPhone's tab killed before the first
// upload began. One at a time, the peak is one picture.
//
// ⚠️ …and no picture over MAX_DECODE_PIXELS is decoded at all. A file's size says nothing about
// its pixels: a highly compressed 13 000 × 13 000 PNG is a small file and ~645 MiB decoded. The
// header says, and is read first (headerPixels); a picture over the limit is treated like one the
// browser cannot decode – no thumbnail, and the upload is the original, losslessly without its
// metadata where that needs no decode, for the server to judge.

import { serialQueue } from './serialQueue'
import { stripImageMetadata } from './stripMetadata'

const decodeLane = serialQueue()

/** Longest edge after preparation (px) — comfortably above what an A4 plate can print. */
const MAX_EDGE = 2200
/** JPEG quality — high enough for the small print on an ID card, small enough to upload. */
const QUALITY = 0.85

/** Longest edge of a session thumbnail (px) — a Verlauf chip is 40 CSS px, a map marker 56,
 *  so 160 device px covers a 3× phone with room to spare. */
const THUMB_EDGE = 160
/** JPEG quality of a thumbnail — it is looked at, never printed. */
const THUMB_QUALITY = 0.7

/** The most pixels a picture may have to be decoded here – the server's own budget for a full
 *  decode (backend/app/image_safety.py · MAX_PIXELS), ~256 MB as RGBA. */
const MAX_DECODE_PIXELS = 64_000_000
/** How much of a PNG or WebP is read for its pixel size (their headers sit at the start). A JPEG
 *  is walked segment by segment instead (`jpegPixels`): its metadata before the frame header has
 *  no bound. A header not found is decoded as before. */
const HEAD_BYTES = 256 * 1024
/** At most this many JPEG segments are walked to the frame header. */
const MAX_JPEG_SEGMENTS = 512

/** The types the backend accepts as a photo (mirrors api/media · _ALLOWED_PHOTO). */
const SERVER_OK = new Set(['image/jpeg', 'image/png', 'image/webp'])

/**
 * Re-encode `file` to a JPEG the server will take, scaled to at most MAX_EDGE on the long edge.
 *
 * Falls back to the ORIGINAL file whenever the browser can't decode it (an old browser meeting a
 * HEIC, a canvas that refuses) — the upload may then fail, but it fails the same way it did
 * before rather than dropping the picture here. A file that is already small and of an accepted
 * type is passed through untouched, so nothing is recompressed for no reason. A picture too large
 * to decode here (MAX_DECODE_PIXELS) goes up as it came, without its metadata where that can be
 * taken off losslessly – a rotated JPEG keeps its EXIF, the server turns it upright by it.
 */
export async function prepareUploadImage(file: Blob, maxEdge = MAX_EDGE): Promise<Blob> {
  const smallEnough = file.size <= 1_500_000
  const tooLarge = await overDecodeLimit(file)
  if (tooLarge || (smallEnough && SERVER_OK.has(file.type))) {
    // …but never WITH its metadata (review of #304): the pass-through uploaded the camera's whole
    // EXIF — the GPS fix of wherever it was taken among it. Taken off losslessly; a rotated JPEG,
    // or anything that cannot be cleaned with confidence, goes through the canvas below instead.
    // What the app keeps of a picture's metadata was read off the original before (lib/photoGeo).
    const clean = await stripped(file)
    if (clean) return clean
    if (tooLarge) return file
  }
  return decodeLane(async () => {
    try {
      const canvas = await decodeToCanvas(file, maxEdge)
      if (!canvas) return file
      return (await encodeJpeg(canvas, QUALITY)) ?? file
    } catch {
      return file
    }
  })
}

/** `file` without its metadata (lib/stripMetadata), or `null` when it has to be re-encoded. */
async function stripped(file: Blob): Promise<Blob | null> {
  try {
    const r = stripImageMetadata(new Uint8Array(await file.arrayBuffer()), file.type)
    return r.kind === 'unchanged' ? file : r.kind === 'clean' ? new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: file.type }) : null
  } catch {
    return null
  }
}

/**
 * A small JPEG of `file` for the chips and markers of THIS session — the picture a Verlauf row
 * shows while its upload has not landed and the server has no thumbnail to ask for
 * (lib/mediaUrl · thumbUrl). Same decode as the upload, at chip size; rejects when the browser
 * cannot decode the file, and the caller then shows nothing rather than the full picture.
 */
export function localThumb(file: Blob, edge = THUMB_EDGE): Promise<Blob> {
  return decodeLane(async () => {
    const canvas = await decodeToCanvas(file, edge)
    const blob = canvas && (await encodeJpeg(canvas, THUMB_QUALITY))
    if (!blob) throw new Error('thumbnail failed')
    return blob
  })
}

/** Decode `file` and draw it into a canvas scaled to at most `maxEdge` on the long edge,
 *  preserving the aspect ratio. `null` when the browser gives us no 2d context; throws for a
 *  picture whose header claims more than MAX_DECODE_PIXELS, before anything is decoded. */
async function decodeToCanvas(file: Blob, maxEdge: number): Promise<HTMLCanvasElement | null> {
  if (await overDecodeLimit(file)) throw new Error('too many pixels to decode')
  const bitmap = await loadBitmap(file)
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height))
  const w = Math.max(1, Math.round(bitmap.width * scale))
  const h = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(bitmap, 0, 0, w, h)
  if ('close' in bitmap) bitmap.close()
  return canvas
}

const encodeJpeg = (canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> =>
  new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality))

/** Decode via createImageBitmap (handles what the platform can decode, incl. HEIC on iOS),
 *  falling back to an <img> for browsers without it. */
async function loadBitmap(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') return createImageBitmap(file)
  const url = URL.createObjectURL(file)
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('decode failed'))
      img.src = url
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Whether `file`'s header claims more than MAX_DECODE_PIXELS – a picture nothing on this device
 *  may decode (also the Objektbesuch photo sheet, objectVisits/ovFormat · usePhotoUrl). Never
 *  throws: a header that cannot be read says nothing, and the file takes the path it took before. */
export async function overDecodeLimit(file: Blob): Promise<boolean> {
  try {
    const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer())
    const pixels = head[0] === 0xff && head[1] === 0xd8 ? await jpegPixels(file) : headerPixels(head)
    return pixels !== null && pixels > MAX_DECODE_PIXELS
  } catch {
    return false
  }
}

const u16be = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1]
const u32be = (b: Uint8Array, at: number) => ((b[at] << 24) >>> 0) + ((b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3])
const u24le = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)
const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n))

/** Width × height as the header of a PNG (IHDR) or a WebP (VP8 / VP8L / VP8X) states it, or `null`
 *  when `head` does not say (another format, a malformed file). Never throws. */
function headerPixels(head: Uint8Array): number | null {
  const b = head
  if (b.length >= 24 && u32be(b, 0) === 0x89504e47 && ascii(b, 12, 4) === 'IHDR') return u32be(b, 16) * u32be(b, 20)
  if (b.length >= 30 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    const chunk = ascii(b, 12, 4)
    if (chunk === 'VP8X') return (u24le(b, 24) + 1) * (u24le(b, 27) + 1)
    if (chunk === 'VP8L' && b[20] === 0x2f) {
      // 14 bits width − 1, then 14 bits height − 1, little-endian
      const bits = u24le(b, 21) + b[24] * 0x1000000
      return ((bits & 0x3fff) + 1) * (Math.floor(bits / 0x4000) % 0x4000 + 1)
    }
    if (chunk === 'VP8 ') return ((b[26] | (b[27] << 8)) & 0x3fff) * ((b[28] | (b[29] << 8)) & 0x3fff)
  }
  return null
}

/** Width × height of a JPEG as its first SOFn segment (C0–CF, except DHT C4, JPG C8 and DAC CC)
 *  states it, or `null` when it is not found. Walks the segments by their lengths and reads only
 *  each segment's first 9 bytes, so metadata of any size before the frame header is skipped
 *  without being read. */
async function jpegPixels(file: Blob): Promise<number | null> {
  let at = 2
  for (let n = 0; n < MAX_JPEG_SEGMENTS && at + 9 <= file.size; n++) {
    const b = new Uint8Array(await file.slice(at, at + 9).arrayBuffer())
    if (b[0] !== 0xff) return null
    const marker = b[1]
    if (marker === 0xff) { at += 1; continue } // fill byte
    if ((marker >= 0xd0 && marker <= 0xd9) || marker === 0x01) { at += 2; continue } // no length
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return u16be(b, 5) * u16be(b, 7)
    }
    if (marker === 0xda) return null // the scan began without a frame header
    at += 2 + u16be(b, 2)
  }
  return null
}
