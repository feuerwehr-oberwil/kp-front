// @vitest-environment jsdom
//
// A Beilage that cannot be re-encoded falls back to the original file: it will fail visibly at
// upload and the operator can retry, which beats dropping the picture here.
//
// jsdom has no canvas, so the decode/encode edges are stubbed. That is not a weakening of the
// test: what this file is guarding is the scaling arithmetic and the quality ladder, which are
// ours — whether Safari's toBlob honours a quality argument is not something a unit test can
// find out anyway.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { localThumb, prepareUploadImage } from './imagePrep'
import { parseExif, readExif } from './exif'

const fixture = (name: string) => new Uint8Array(readFileSync(`src/lib/fixtures/exif/${name}`))

/** Sizes the fake encoder returns, biggest first — one per quality rung. */
let encoded: number[] = []
/** Canvas dimensions the code under test asked for, in call order. */
let drawn: Array<{ w: number; h: number }> = []
/** Quality arguments toBlob was called with. */
let qualities: number[] = []

function stubCanvas() {
  drawn = []
  qualities = []
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({ drawImage: vi.fn() })) as never
  HTMLCanvasElement.prototype.toBlob = function (cb, type, quality) {
    drawn.push({ w: this.width, h: this.height })
    qualities.push(quality as number)
    const size = encoded[qualities.length - 1] ?? 0
    cb(size < 0 ? null : new Blob([new Uint8Array(size)], { type: type as string }))
  }
}

function stubBitmap(width: number, height: number) {
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width, height, close: vi.fn() })))
}

beforeEach(() => {
  encoded = []
  stubCanvas()
  stubBitmap(4032, 3024)
})
afterEach(() => vi.unstubAllGlobals())

const aPhoto = () => new Blob([new Uint8Array(6_000_000)], { type: 'image/heic' })

describe('prepareUploadImage keeps its own, different bargain', () => {
  it('passes a small file of an accepted type straight through', async () => {
    const small = new Blob([fixture('no-exif.jpg')], { type: 'image/jpeg' })
    expect(await prepareUploadImage(small)).toBe(small)
    expect(qualities).toEqual([])
  })

  // review of #304
  it('takes the metadata off a small file before it goes up — losslessly', async () => {
    const withGps = new Blob([fixture('gps-only.jpg')], { type: 'image/jpeg' })
    const up = await prepareUploadImage(withGps)
    expect(up).not.toBe(withGps)
    expect(qualities).toEqual([]) // not re-encoded
    expect(up.type).toBe('image/jpeg')
    expect(parseExif(new Uint8Array(await up.arrayBuffer()))).toBeNull()
    expect(await readExif(withGps)).not.toBeNull() // …the original still had it
  })

  it('re-encodes a small ROTATED JPEG instead — its EXIF cannot go without turning the picture', async () => {
    encoded = [50_000]
    const rotated = new Blob([fixture('gps-heading.jpg')], { type: 'image/jpeg' })
    const up = await prepareUploadImage(rotated)
    expect(qualities).toHaveLength(1)
    expect(up).not.toBe(rotated)
  })

  it('re-encodes a small file it cannot walk, rather than upload it as it came', async () => {
    encoded = [50_000]
    const junk = new Blob([new Uint8Array(1000)], { type: 'image/jpeg' })
    expect(await prepareUploadImage(junk)).not.toBe(junk)
    expect(qualities).toHaveLength(1)
  })

  it('falls back to the original file when the encode fails', async () => {
    encoded = [-1] // toBlob hands back null
    const file = aPhoto()
    expect(await prepareUploadImage(file)).toBe(file)
  })
})

// review of #961: a highly compressed 13 000 × 13 000 PNG is a small file but ~645 MiB decoded
describe('a picture too large to decode on this device', () => {
  const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
  const u24le = (n: number) => [n & 255, (n >>> 8) & 255, n >>> 16]
  const png = (w: number, h: number) =>
    new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...u32(13), 0x49, 0x48, 0x44, 0x52, ...u32(w), ...u32(h), 8, 6, 0, 0, 0])], { type: 'image/png' })
  // SOI, an APP1 of 20 bytes, then a baseline SOF0
  const jpeg = (w: number, h: number) =>
    new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 20, ...new Array<number>(18).fill(0), 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3])], { type: 'image/jpeg' })
  const ascii = (t: string) => [...t].map((c) => c.charCodeAt(0))
  const webp = (w: number, h: number) =>
    new Blob([new Uint8Array([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBPVP8X'), 10, 0, 0, 0, 0, 0, 0, 0, ...u24le(w - 1), ...u24le(h - 1)])], { type: 'image/webp' })

  it.each([['PNG', png], ['JPEG', jpeg], ['WebP', webp]])('%s over the limit: no decode, the thumbnail rejects', async (_, make) => {
    await expect(localThumb(make(13_000, 13_000))).rejects.toThrow()
    expect(createImageBitmap).not.toHaveBeenCalled()
  })

  // a camera's metadata (EXIF, XMP, an embedded preview) has no bound: 400 KB of APP2 segments
  // before the frame header still find it
  it('a JPEG whose frame header sits past 400 KB of metadata: no decode either', async () => {
    const app2 = [0xff, 0xe2, 0xff, 0xff, ...new Array<number>(0xfffd).fill(0)]
    const meta = Array.from({ length: 7 }, () => app2).flat()
    const sof = [0xff, 0xc0, 0, 17, 8, 13_000 >> 8, 13_000 & 255, 13_000 >> 8, 13_000 & 255, 3]
    const file = new Blob([new Uint8Array([0xff, 0xd8, ...meta, ...sof])], { type: 'image/jpeg' })
    expect(file.size).toBeGreaterThan(400_000)
    await expect(localThumb(file)).rejects.toThrow()
    expect(createImageBitmap).not.toHaveBeenCalled()
  })

  it('the upload keeps the original rather than decode it – the server says no', async () => {
    const huge = new Blob([png(13_000, 13_000), new Uint8Array(2_000_000)], { type: 'image/png' })
    expect(await prepareUploadImage(huge)).toBe(huge)
    expect(createImageBitmap).not.toHaveBeenCalled()
  })

  it('an over-limit JPEG goes up without its metadata, still without a decode', async () => {
    const bytes = fixture('gps-only.jpg')
    // the fixture with its frame header claiming 13 000 × 13 000 px
    const sof = bytes.findIndex((v, i) => v === 0xff && bytes[i + 1] === 0xc0)
    bytes.set([13_000 >> 8, 13_000 & 255, 13_000 >> 8, 13_000 & 255], sof + 5)
    const huge = new Blob([bytes, new Uint8Array(2_000_000)], { type: 'image/jpeg' })
    const up = await prepareUploadImage(huge)
    expect(createImageBitmap).not.toHaveBeenCalled()
    expect(parseExif(new Uint8Array(await up.arrayBuffer()))).toBeNull()
    expect(await readExif(huge)).not.toBeNull()
  })

  it('a header that cannot be read never fails the upload: decoded as before', async () => {
    const file = aPhoto()
    vi.spyOn(file, 'slice').mockImplementation(() => { throw new DOMException('gone', 'NotReadableError') })
    await expect(prepareUploadImage(file)).resolves.toBeInstanceOf(Blob)
    expect(createImageBitmap).toHaveBeenCalledTimes(1)
  })

  it('a normal photo decodes as before', async () => {
    encoded = [5_000]
    const photo = new Blob([fixture('no-exif.jpg')], { type: 'image/jpeg' })
    expect((await localThumb(photo)).size).toBe(5_000)
    expect(createImageBitmap).toHaveBeenCalledTimes(1)
    expect(drawn).toEqual([{ w: 160, h: 120 }])
  })
})
