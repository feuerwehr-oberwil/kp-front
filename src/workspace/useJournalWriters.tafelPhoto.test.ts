// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useJournalWriters, type UseJournalWritersInputs } from './useJournalWriters'
import { mintLocalThumb } from '../lib/mediaUrl'
import { capturesQueued } from '../lib/tabLock'
import { createUndoTimeline } from '../lib/undoTimeline'
import { noteServerTime, resetServerClock } from '../lib/serverClock'
import { FakeLocks } from '../lib/webLocks.test-utils'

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
    tacticalLocked: false, replayActive: false as boolean, activePlanId: 'tafel', incidentMeta: { id: 'inc' } as UseJournalWritersInputs['incidentMeta'],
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
    expect(given.composerOpenedAtRef.current).toBe('2099-01-01T00:00:00.000Z')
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

  // «Original als Beilage sichern» reads the queue of an Einsatz that was left (lib/api/offlineAttachment)
  it('is under way from the pick on, until its bytes are queued', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:slow')
    vi.stubGlobal('navigator', { ...navigator, locks: new FakeLocks() })
    const { given, hook: { result } } = writers()
    let decoded = () => {}, stored = () => {}
    vi.mocked(mintLocalThumb).mockReturnValueOnce(new Promise<void>((done) => { decoded = done }))
    given.uploadPhotoForRow.mockReturnValue(new Promise<void>((done) => { stored = done }))
    const taking = result.current.takeTafelPhoto(new File(['x'], 'plan.jpg', { type: 'image/jpeg' }))
    const settled = vi.fn()
    const queued = capturesQueued('inc').then(settled)
    decoded()
    await vi.waitFor(() => expect(given.uploadPhotoForRow).toHaveBeenCalled())
    expect(settled).not.toHaveBeenCalled()
    stored()
    await Promise.all([taking, queued])
    expect(settled).toHaveBeenCalledWith(true)
  })

  it('the quick photo queues the original file without closing an open Meldung', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:quick')
    const { given, hook: { result } } = writers()
    given.composerOpenedAtRef.current = '2026-12-05T10:01:00.000Z'
    given.uploadPhotoForRow.mockReturnValue(new Promise<void>(() => {}))
    const photo = new File(['photo'], 'quick.png', { type: 'image/png' })
    const input = document.createElement('input')
    Object.defineProperty(input, 'files', { value: [photo] })
    result.current.onQuickPhotoPicked({ target: input })
    await vi.waitFor(() => expect(given.uploadPhotoForRow).toHaveBeenCalledWith(expect.any(String), 'blob:quick', 0, photo))
    expect(given.composerOpenedAtRef.current).toBe('2026-12-05T10:01:00.000Z')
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

// sweep 03.12.2026: the quick photo stamped its gesture INTO the composer's open time, and its
// row closed the composer – a Meldung being typed lost its time and its text. Its stamp is its own.
describe('«Eintrag» hold › Foto (the quick photo)', () => {
  /** gesture at 10:01:00, the shot picked half a minute later; a composer open since
   *  `composerOpenedAt` – or, `openedMeanwhile`, opened at 10:01:10 while the camera was up.
   *  Resolves with the row written. */
  async function quickPhoto(composerOpenedAt: string | null, openedMeanwhile = false) {
    URL.createObjectURL = vi.fn(() => 'blob:quick-1')
    const { given, hook: { result } } = writers()
    if (!openedMeanwhile) given.composerOpenedAtRef.current = composerOpenedAt
    vi.setSystemTime(Date.parse('2026-12-05T10:01:00.000Z'))
    result.current.startQuickPhoto()
    if (openedMeanwhile) given.composerOpenedAtRef.current = composerOpenedAt
    vi.setSystemTime(Date.parse('2026-12-05T10:01:30.000Z'))
    const input = document.createElement('input')
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'shot.jpg', { type: 'image/jpeg' })] })
    result.current.onQuickPhotoPicked({ target: input })
    await vi.waitFor(() => expect(given.pushEvent).toHaveBeenCalledOnce())
    return { given, row: given.pushEvent.mock.lastCall?.[0] }
  }
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('with no composer open: one photo row at the gesture’s time, as before', async () => {
    const { row } = await quickPhoto(null)
    expect(row).toEqual(expect.objectContaining({ photoUrls: ['blob:quick-1'], at: '2026-12-05T10:01:00.000Z' }))
  })

  it('a device with a wrong clock: the gesture’s time by the server', async () => {
    noteServerTime('2026-12-05T08:01:00.000Z', Date.parse('2026-12-05T10:01:00.000Z'))
    try {
      const { row } = await quickPhoto(null)
      expect(row).toEqual(expect.objectContaining({ at: '2026-12-05T08:01:00.000Z' }))
    } finally { resetServerClock() }
  })

  it.each([
    ['open before the gesture', '2026-12-05T10:00:00.000Z', false],
    ['opened while the camera was up', '2026-12-05T10:01:10.000Z', true],
  ])('with a Meldung being typed, %s: the row keeps the gesture’s time, the Meldung its composer and time', async (_case, openedAt, meanwhile) => {
    const { given, row } = await quickPhoto(openedAt, meanwhile)
    expect(row).toEqual(expect.objectContaining({ photoUrls: ['blob:quick-1'], at: '2026-12-05T10:01:00.000Z' }))
    expect(given.composerOpenedAtRef.current).toBe(openedAt)
  })
})
