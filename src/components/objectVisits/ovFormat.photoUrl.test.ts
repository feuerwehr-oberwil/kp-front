// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { attachmentUrl } from '../../objectVisits/api'
import type { LocalAttachment } from '../../objectVisits/store'
import { usePhotoUrl } from './ovFormat'

// A photo tile's picture (usePhotoUrl without `full`). Sweep 03.12.2026: a photo with no thumbnail
// on the device – a picture too large to thumbnail – showed its full blob instead, so the tile
// decoded the very picture the thumbnailer refused (the crash class #961 closed).

const local = vi.hoisted(() => ({ att: null as LocalAttachment | null }))
vi.mock('../../objectVisits/store', () => ({ readAttachment: async () => ({ ok: true, value: local.att }) }))

const blob = new Blob(['full'], { type: 'image/jpeg' })
const thumb = new Blob(['thumb'], { type: 'image/jpeg' })
const att = (a: Pick<LocalAttachment, 'blob' | 'thumb'>): LocalAttachment => ({ ...a, type: 'image/jpeg', sha256: 'x', size: 4 })

/** the tile's (or with `opts.full` the sheet's) settled answer, and which blobs were turned into
 *  object URLs on the way */
async function tile(a: LocalAttachment | null, opts: Parameters<typeof usePhotoUrl>[2] = {}) {
  local.att = a
  const made: unknown[] = []
  URL.createObjectURL = vi.fn((b: Blob | MediaSource) => { made.push(b); return `blob:${made.length}` })
  URL.revokeObjectURL = vi.fn()
  const { result } = renderHook(() => usePhotoUrl('ov1', 'ova1', opts))
  await waitFor(() => expect(result.current).not.toEqual({ url: null, fallback: null, local: false }))
  return { state: result.current, made }
}

describe('usePhotoUrl · a photo tile', () => {
  it('shows the device’s thumbnail when it has one, as before', async () => {
    const { state, made } = await tile(att({ blob, thumb }))
    expect(state).toEqual({ url: 'blob:1', fallback: null, local: true })
    expect(made).toEqual([thumb])
  })

  it('keeps its placeholder, never the full picture, when the device has no thumbnail', async () => {
    const { state, made } = await tile(att({ blob, thumb: null }))
    expect(state).toEqual({ url: null, fallback: null, local: true })
    expect(made).toEqual([])
  })

  it('asks the server’s thumbnail when the device holds nothing, as before', async () => {
    const { state } = await tile(null)
    expect(state).toEqual({ url: attachmentUrl('ov1', 'ova1', true), fallback: null, local: false })
  })
})

// Sweep 03.12.2026 (block 17): the device that took a picture it could not thumbnail keeps its
// bytes (outbox · releaseSettled needs a thumbnail to release them), so its tile stayed empty even
// once the server had made a thumbnail – which a device holding nothing already shows.
describe('usePhotoUrl · a tile without a thumbnail on the device', () => {
  it('shows the server’s thumbnail once the photo is uploaded', async () => {
    const { state, made } = await tile(att({ blob, thumb: null }), { uploaded: true })
    expect(state).toEqual({ url: attachmentUrl('ov1', 'ova1', true), fallback: null, local: false })
    expect(made).toEqual([])
  })

  it('switches to the server’s thumbnail while open, when the upload lands', async () => {
    local.att = att({ blob, thumb: null })
    const { result, rerender } = renderHook(({ uploaded }) => usePhotoUrl('ov1', 'ova1', { uploaded }), { initialProps: { uploaded: false } })
    await waitFor(() => expect(result.current.local).toBe(true))
    expect(result.current.url).toBeNull()
    rerender({ uploaded: true })
    await waitFor(() => expect(result.current.url).toBe(attachmentUrl('ov1', 'ova1', true)))
  })

  it('keeps the device’s thumbnail when it has one, uploaded or not', async () => {
    const { state, made } = await tile(att({ blob, thumb }), { uploaded: true })
    expect(state).toEqual({ url: 'blob:1', fallback: null, local: true })
    expect(made).toEqual([thumb])
  })
})

// Sweep 03.12.2026 (block 16): the full sheet decoded the original even when its header names
// more pixels than lib/imagePrep decodes – the iPhone crash class #961 closed for the uploads.
describe('usePhotoUrl · the full sheet of a picture the device holds', () => {
  const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
  const png = (w: number, h: number) => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...u32(13), 0x49, 0x48, 0x44, 0x52, ...u32(w), ...u32(h), 8, 6, 0, 0, 0])], { type: 'image/png' })
  const huge = png(13_000, 13_000)

  it('never decodes a picture over the limit – a placeholder until the server has it', async () => {
    const { state, made } = await tile(att({ blob: huge, thumb: null }), { full: true })
    expect(state).toEqual({ url: null, fallback: null, local: true, tooLarge: true })
    expect(made).toEqual([])
  })

  it('shows the server’s thumbnail of a picture over the limit once it is uploaded – never the original', async () => {
    const { state, made } = await tile(att({ blob: huge, thumb: null }), { full: true, uploaded: true })
    expect(state).toEqual({ url: attachmentUrl('ov1', 'ova1', true), fallback: null, local: false, tooLarge: true })
    expect(made).toEqual([])
  })

  it('keeps the open picture when the upload is acknowledged after the original was released', async () => {
    const normal = png(4000, 3000)
    local.att = att({ blob: normal, thumb })
    URL.createObjectURL = vi.fn(() => 'blob:full')
    URL.revokeObjectURL = vi.fn()
    const { result, rerender } = renderHook(({ uploaded }) => usePhotoUrl('ov1', 'ova1', { full: true, uploaded }), { initialProps: { uploaded: false } })
    await waitFor(() => expect(result.current.url).toBe('blob:full'))
    local.att = att({ blob: null, thumb }) // outbox · releaseSettled
    rerender({ uploaded: true })
    await new Promise((r) => setTimeout(r, 20))
    expect(result.current).toEqual({ url: 'blob:full', fallback: null, local: true })
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  })

  it('opens a picture under the limit full size from the device, as before', async () => {
    const normal = png(4000, 3000)
    const { state, made } = await tile(att({ blob: normal, thumb: null }), { full: true, uploaded: true })
    expect(state).toEqual({ url: 'blob:1', fallback: null, local: true })
    expect(made).toEqual([normal])
  })
})

// Sweep 03.12.2026 (sign-off 10, block 9): a device without the photo opened the sheet from the
// server's ORIGINAL – a picture over the limit (or from before #961) could still crash an iPhone.
describe('usePhotoUrl · the full sheet from the server', () => {
  const view = '/api/object-visits/ov1/attachments/ova1/view'

  it('opens the server’s view, never the original, when the device holds nothing', async () => {
    const { state } = await tile(null, { full: true })
    expect(state).toEqual({ url: view, fallback: null, local: false })
  })

  it('opens the server’s view of a released photo, the device’s thumbnail as its fallback', async () => {
    const { state, made } = await tile(att({ blob: null, thumb }), { full: true })
    expect(state).toEqual({ url: view, fallback: 'blob:1', local: false })
    expect(made).toEqual([thumb])
  })
})
