// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'

vi.mock('./ui', () => ({ toast: vi.fn(), undoToast: vi.fn() }))
vi.mock('./mediaUrl', () => ({ forgetLocalThumb: vi.fn(), mintLocalThumb: async () => {} }))
vi.mock('./imagePrep', () => ({ prepareUploadImage: async (blob: Blob) => blob }))
const queued = vi.hoisted(() => ({ items: [] as unknown[] }))
vi.mock('./mediaQueue', async (load) => ({ ...await load<typeof import('./mediaQueue')>(), listMediaQueue: async () => queued.items }))
import { undoToast } from './ui'
import { useRowMediaUpload } from './useRowMediaUpload'
import type { ReportAttachment, TimelineEvent } from '../types'

// The Rapport-Beilagen half of the row-media hook (moved out of IncidentWorkspace 23.09.2026). What
// matters across the move: the one-shot pusher is read through the REF OBJECT at call time (the
// workspace assigns it after the hook ran), and a typed Bildlegende is ONE step.
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals() })

function setup(rows: ReportAttachment[]) {
  const pushed: { label: string; restore: () => void; reapply: () => void; drop: ReturnType<typeof vi.fn> }[] = []
  const rememberOneShotRef = { current: (() => () => {}) as (d: never, l: string, r: () => void, a: () => void) => () => void }
  const lastCaptionStepRef = { current: null }
  const emit = vi.fn()
  const media = { enqueue: vi.fn().mockResolvedValue(true), flush: vi.fn().mockResolvedValue(undefined), enqueueFiles: vi.fn().mockResolvedValue(true) }
  const swapPhoto = vi.fn()
  const hook = renderHook(() => {
    const [attachments, setAttachments] = useState(rows)
    const api = useRowMediaUpload({
      incidentId: 'inc', canWriteRecord: true, media: media as never, swapPhoto, attachments, setAttachments, emit,
      rememberOneShotRef: rememberOneShotRef as never, lastCaptionStepRef,
    })
    return { attachments, ...api }
  })
  // assigned AFTER the hook ran, exactly as the workspace does
  rememberOneShotRef.current = (_d, label, restore, reapply) => {
    const drop = vi.fn(); pushed.push({ label, restore, reapply, drop }); return drop
  }
  return { hook, pushed, emit, media, swapPhoto }
}

describe('useRowMediaUpload · Beilagen', () => {
  const row: ReportAttachment = { id: 'a1', url: 'https://x/1.jpg', at: '2026-09-23T10:00:00Z' }

  it('persists attachment bytes in the media outbox before asking it to upload', async () => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:attachment', revokeObjectURL: vi.fn() })
    const { hook, media } = setup([])
    const file = new File(['damage photo'], 'damage.jpg', { type: 'image/jpeg' })
    await act(async () => { hook.result.current.addAttachments([file]) })
    const attachment = hook.result.current.attachments[0]
    expect(attachment.url).toBe('blob:attachment')
    expect(media.enqueue).toHaveBeenCalledWith(attachment.id, 'photo', file, 'damage.jpg', attachment.at, 'blob:attachment', 'attachment')
    expect(media.flush).toHaveBeenCalledOnce()
    expect(media.enqueue.mock.invocationCallOrder[0]).toBeLessThan(media.flush.mock.invocationCallOrder[0])
  })

  it('upload completion keeps the current caption and an undo restores its server URL', async () => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:attachment', revokeObjectURL: vi.fn() })
    const { hook, pushed } = setup([])
    await act(async () => { hook.result.current.addAttachments([new File(['photo'], 'photo.jpg')]) })
    const id = hook.result.current.attachments[0].id
    act(() => hook.result.current.captionAttachment(id, 'Damage to kitchen'))
    act(() => pushed[0].restore()) // undo the add before the upload finishes
    act(() => hook.result.current.swapAttachmentMedia(id, '/api/media/attachment'))
    expect(hook.result.current.attachments).toEqual([]) // never resurrect a removed attachment
    act(() => pushed[0].reapply())
    expect(hook.result.current.attachments[0]).toMatchObject({ url: '/api/media/attachment', caption: 'Damage to kitchen' })
  })

  it('a pending attachment restored after reload replaces only its URL', () => {
    const { hook } = setup([{ ...row, url: 'blob:dead-session', caption: 'Kitchen' }])
    act(() => hook.result.current.swapAttachmentMedia('a1', 'blob:restored'))
    expect(hook.result.current.attachments[0]).toMatchObject({ url: 'blob:restored', caption: 'Kitchen' })
    act(() => hook.result.current.swapAttachmentMedia('a1', '/api/media/attachment'))
    expect(hook.result.current.attachments[0]).toMatchObject({ url: '/api/media/attachment', caption: 'Kitchen' })
    act(() => hook.result.current.swapAttachmentMedia('removed', '/api/media/unused'))
    expect(hook.result.current.attachments).toHaveLength(1)
  })

  it('removing a pending attachment still undoes to its uploaded URL', () => {
    const { hook, pushed } = setup([{ ...row, url: 'blob:pending', caption: 'Kitchen' }])
    act(() => hook.result.current.removeAttachment('a1'))
    act(() => hook.result.current.swapAttachmentMedia('a1', '/api/media/uploaded'))
    expect(hook.result.current.attachments).toEqual([])
    act(() => pushed[0].restore())
    expect(hook.result.current.attachments[0]).toMatchObject({ url: '/api/media/uploaded', caption: 'Kitchen' })
  })

  it('a typed Bildlegende folds into ONE step that restores the caption it started from', () => {
    const { hook, pushed } = setup([{ ...row, caption: 'Alt' }])
    act(() => hook.result.current.captionAttachment('a1', 'N'))
    act(() => hook.result.current.captionAttachment('a1', 'Ne'))
    act(() => hook.result.current.captionAttachment('a1', 'Neu'))
    expect(hook.result.current.attachments[0].caption).toBe('Neu')
    // every keystroke drops the standing step and lays a wider one: one live step at the end
    expect(pushed.filter((p) => p.drop.mock.calls.length === 0)).toHaveLength(1)
    act(() => pushed[pushed.length - 1].restore())
    expect(hook.result.current.attachments[0].caption).toBe('Alt')
  })

  // owner pick 28 (17.11.2026): the removal is one ↶ step, and no toast doubles it
  it('remove is one ↶ step that restores at the same index, with no toast', () => {
    const { hook, pushed } = setup([row, { ...row, id: 'a2' }, { ...row, id: 'a3' }])
    act(() => hook.result.current.removeAttachment('a2'))
    expect(hook.result.current.attachments.map((a) => a.id)).toEqual(['a1', 'a3'])
    expect(pushed).toHaveLength(1)
    expect(undoToast).not.toHaveBeenCalled()
    act(() => pushed[0].restore())
    expect(hook.result.current.attachments.map((a) => a.id)).toEqual(['a1', 'a2', 'a3'])
  })
})

// offline-sync F2 (hunt 24.11.2026): a Verlauf capture is stored BEFORE its upload is asked for —
// the bytes used to reach the queue only once the upload had failed, so a tab killed during a slow
// upload kept the row without its picture or voice memo.
describe('useRowMediaUpload · Verlauf captures', () => {
  it('queues the picked file offline even when its preview URL cannot be fetched', async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError('offline'))
    vi.stubGlobal('fetch', fetch)
    const { hook, media } = setup([])
    const file = new File(['PNG'], 'plan.png', { type: 'image/png' })
    await hook.result.current.uploadPhotoForRow('r1', 'blob:shot', 0, file)
    expect(fetch).not.toHaveBeenCalled()
    expect(media.enqueue).toHaveBeenCalledWith('r1', 'photo', expect.objectContaining({ size: file.size, type: file.type }),
      'photo-r1', expect.any(String), 'blob:shot', undefined, 'r1-0', 0)
  })

  it('records a failed capture when the draft URL is unreadable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('unreadable')))
    const { hook, media } = setup([])
    await hook.result.current.uploadPhotoForRow('r1', 'blob:gone', 0)
    expect(media.enqueue).toHaveBeenCalledWith('r1', 'photo', null, 'photo-r1', expect.any(String), 'blob:gone', undefined, 'r1-0', 0)
  })

  it.each([
    ['photo', (api: ReturnType<typeof useRowMediaUpload>) => api.uploadPhotoForRow('r1', 'blob:shot', 1), ['r1', 'photo', expect.any(Blob), 'photo-r1', expect.any(String), 'blob:shot', undefined, 'r1-1', 1]],
    ['voice memo', (api: ReturnType<typeof useRowMediaUpload>) => api.uploadAudioForRow('r1', 'blob:memo'), ['r1', 'audio', expect.any(Blob), 'audio-r1', expect.any(String), undefined, undefined, undefined, undefined]],
  ] as const)('a %s is queued durably first, then sent through the queue', async (_kind, capture, args) => {
    vi.stubGlobal('fetch', async () => ({ blob: async () => new Blob(['bytes']) }))
    const { hook, media } = setup([])
    // the store answers only when we say so: the upload must not be asked for before it has
    let stored!: (ok: boolean) => void
    media.enqueue.mockImplementationOnce(() => new Promise<boolean>((res) => { stored = res }))
    let done!: Promise<unknown>
    await act(async () => { done = Promise.resolve(capture(hook.result.current)) })
    expect(media.enqueue).toHaveBeenCalledWith(...args)
    expect(media.flush).not.toHaveBeenCalled()
    await act(async () => { stored(true); await done })
    expect(media.flush).toHaveBeenCalled()
  })
})

// The phone app can end after a shared entry's row is stored and before its files are queued.
describe('useRowMediaUpload · completeRow', () => {
  const row: TimelineEvent = { id: 'es1-j', t: '01:00', at: '2026-12-23T00:00:00Z', icon: 'photo', text: '' }
  const photos = ['a', 'b'].map((n) => new File([n], `${n}.jpg`, { type: 'image/jpeg' }))
  const plan = new File(['pdf'], 'plan.pdf', { type: 'application/pdf' })
  const slots = (media: ReturnType<typeof setup>['media']) => media.enqueue.mock.calls.map((c) => c[8])

  it.each<[string, Partial<TimelineEvent>, unknown[], boolean, number[], number]>([
    ['nothing arrived: every file', {}, [], false, [0, 1], 1],
    ['one picture is queued: the other one, and the document', {}, [{ rowId: row.id, kind: 'photo', slot: 0, status: 'pending', blob: new Blob(['a']) }], false, [1], 1],
    ['one is linked, its receipt still queued: the other one', { photoUrls: ['/m/a'], files: [{ name: 'plan.pdf', url: '/m/p' }] },
      [{ rowId: row.id, kind: 'photo', slot: 0, status: 'uploaded', url: '/m/a' }], false, [1], 0],
    ['all are linked: none', { photoUrls: ['/m/a', '/m/b'], files: [{ name: 'plan.pdf', url: '/m/p' }] }, [], false, [], 0],
    ['a person finished the entry with one picture: none', { photoUrls: ['/m/a'] }, [], true, [], 0],
  ])('%s', async (_case, over, items, edited, wanted, documents) => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:new', revokeObjectURL: vi.fn() })
    queued.items = items
    const { hook, media, swapPhoto } = setup([])
    expect(await hook.result.current.completeRow({ ...row, ...over }, photos, [plan], edited)).toBe(true)
    expect(slots(media)).toEqual(wanted)
    expect(swapPhoto.mock.calls.map((c) => c[3].slot)).toEqual(over.photoUrls ? wanted.slice(0, items.length ? undefined : 0) : wanted)
    expect(media.enqueueFiles).toHaveBeenCalledTimes(documents)
  })

  it('files the second picture of a finished entry that was written with both, and keeps the share when it cannot know which one is missing', async () => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:new', revokeObjectURL: vi.fn() })
    queued.items = [{ rowId: row.id, kind: 'photo', slot: 0, status: 'pending', blob: new Blob(['a']) }]
    const { hook, media } = setup([])
    expect(await hook.result.current.completeRow({ ...row, shared: { photos: 2, files: 0 } }, photos, [], true)).toBe(true)
    expect(slots(media)).toEqual([1])
    const more = [...photos, new File(['c'], 'c.jpg', { type: 'image/jpeg' })]
    // one of the three was taken out, and one of the two is there
    expect(await hook.result.current.completeRow({ ...row, shared: { photos: 2, files: 0 } }, more, [], true)).toBe(false)
    // …and one of one is all of it
    expect(await hook.result.current.completeRow({ ...row, shared: { photos: 1, files: 0 } }, more, [], true)).toBe(true)
    expect(slots(media)).toEqual([1])
  })

  it('never files a picture the person took out, also when none was queued before the app ended', async () => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:new', revokeObjectURL: vi.fn() })
    queued.items = []
    const { hook, media } = setup([])
    expect(await hook.result.current.completeRow({ ...row, shared: { photos: 1, files: 0 } }, photos, [plan], true)).toBe(false)
    expect(await hook.result.current.completeRow({ ...row, shared: { photos: 0, files: 0 } }, photos, [plan], true)).toBe(true)
    expect(slots(media)).toEqual([])
    expect(media.enqueueFiles).not.toHaveBeenCalled()
  })

  it.each(['the pictures', 'the document', 'a picture queued without its bytes'])('says when the phone does not hold everything: %s', async (what) => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:new', revokeObjectURL: vi.fn() })
    queued.items = what.endsWith('bytes') ? [{ rowId: row.id, kind: 'photo', slot: 0, status: 'failed', blob: null }] : []
    const { hook, media } = setup([])
    if (what === 'the pictures') media.enqueue.mockResolvedValue(false)
    if (what === 'the document') media.enqueueFiles.mockResolvedValue(false)
    expect(await hook.result.current.completeRow(row, photos, [plan], false)).toBe(false)
  })
})
