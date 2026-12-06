// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useJournalWriters, type UseJournalWritersInputs } from './useJournalWriters'
import { createUndoTimeline } from '../lib/undoTimeline'

vi.mock('../lib/ui', () => ({ toast: vi.fn(), undoToast: vi.fn(), confirmDialog: vi.fn() }))
// jsdom decodes no image and reads no EXIF: the thumbnail and the position are ready at once
vi.mock('../lib/mediaUrl', async (load) => ({ ...await load<typeof import('../lib/mediaUrl')>(), mintLocalThumb: vi.fn(async () => {}) }))
vi.mock('../lib/photoGeo', async (load) => ({ ...await load<typeof import('../lib/photoGeo')>(), rememberPhotoGeo: vi.fn(async () => {}), photoGeoSettled: () => null }))

/** the writer over inert stubs, on the Tafel; `given` is what it reads (mutable, then rerender) */
function writers() {
  const given = {
    uploadPhotoForRow: vi.fn(), pushEvent: vi.fn(), emit: vi.fn(), log: vi.fn(), mode: 'plans' as const, timeline: [], running: true,
    undoHist: createUndoTimeline(), composerOpenedAtRef: { current: null as string | null }, stepLabelRef: { current: null },
    incidentView: { center: [7.6, 47.5] }, doc: { entities: [], drawings: [] }, building: null, player: null,
    tacticalLocked: false, replayActive: false as boolean, activePlanId: 'tafel', setComposerOpen: vi.fn(), setNoteOn: vi.fn(),
  } satisfies Partial<Omit<UseJournalWritersInputs, 'incidentView'>> & { incidentView: { center: [number, number] } }
  const deps = new Proxy(given, {
    get: (t, k) => (k in t ? t[k as keyof typeof t] : (k === 'then' ? undefined : vi.fn())),
  }) as unknown as UseJournalWritersInputs
  const hook = renderHook(() => useJournalWriters(deps))
  return { given, hook }
}

describe('«+ Seite › Foto aufnehmen / aus der Mediathek» (takeTafelPhoto)', () => {
  it('writes ONE one-photo Verlauf row, stamped at the tap, and resolves with that row’s id', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:tafel-1')
    const { given, hook: { result } } = writers()
    const before = new Date().toISOString()
    const taking = result.current.takeTafelPhoto(new File(['x'], 'plan.jpg', { type: 'image/jpeg' }))
    // a Meldung opened while the picture is being prepared
    given.composerOpenedAtRef.current = '2099-01-01T00:00:00.000Z'
    const id = await taking
    expect(given.pushEvent).toHaveBeenCalledOnce()
    expect(given.pushEvent).toHaveBeenCalledWith(expect.objectContaining({ photoUrls: ['blob:tafel-1'] }), id)
    // the row keeps the tap's time, and the Meldung its composer
    const at: unknown = given.pushEvent.mock.lastCall?.[0]?.at
    expect(typeof at === 'string' && at >= before && at < '2099').toBe(true)
    expect(given.setComposerOpen).not.toHaveBeenCalled()
    expect(given.setNoteOn).not.toHaveBeenCalled()
  })

  it('hands the picked file to the queue and waits for its bytes before creating the page', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:offline')
    const { given, hook: { result } } = writers()
    let stored!: () => void
    given.uploadPhotoForRow.mockReturnValue(new Promise<void>(resolve => { stored = resolve }))
    const photo = new File(['photo'], 'plan.png', { type: 'image/png' })
    const ready = vi.fn()
    const taking = result.current.takeTafelPhoto(photo).then(ready)
    await vi.waitFor(() => expect(given.uploadPhotoForRow).toHaveBeenCalled())
    expect(given.uploadPhotoForRow).toHaveBeenCalledWith(expect.any(String), 'blob:offline', 0, photo)
    expect(ready).not.toHaveBeenCalled()
    stored()
    await taking
    expect(ready).toHaveBeenCalledWith(given.pushEvent.mock.lastCall?.[1])
  })

  it('the quick photo hands over its file too, but closes the composer without waiting for the queue', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:quick')
    const { given, hook: { result } } = writers()
    given.uploadPhotoForRow.mockReturnValue(new Promise<void>(() => {}))
    const photo = new File(['photo'], 'quick.png', { type: 'image/png' })
    const input = { files: [photo], value: 'quick.png' }
    result.current.onQuickPhotoPicked({ target: input } as unknown as React.ChangeEvent<HTMLInputElement>)
    await vi.waitFor(() => expect(given.setComposerOpen).toHaveBeenCalledWith(false))
    expect(given.uploadPhotoForRow).toHaveBeenCalledWith(expect.any(String), 'blob:quick', 0, photo)
  })

  it('resolves `null` – no page – when the board locked while the picture was prepared', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:tafel-2')
    const { given, hook: { result, rerender } } = writers()
    const taking = result.current.takeTafelPhoto(new File(['x'], 'plan.jpg', { type: 'image/jpeg' }))
    // replay starts – the Plan may be gone by now; the workspace is not
    given.replayActive = true
    rerender()
    expect(await taking).toBeNull()
  })
})
