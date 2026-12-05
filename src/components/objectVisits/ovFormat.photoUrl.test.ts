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

  it('keeps the device’s thumbnail when it has one, uploaded or not', async () => {
    const { state, made } = await tile(att({ blob, thumb }), { uploaded: true })
    expect(state).toEqual({ url: 'blob:1', fallback: null, local: true })
    expect(made).toEqual([thumb])
  })
})
