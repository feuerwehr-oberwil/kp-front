// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useJournalWriters, type UseJournalWritersInputs } from './useJournalWriters'
import { createUndoTimeline } from '../lib/undoTimeline'

vi.mock('../lib/ui', () => ({ toast: vi.fn(), undoToast: vi.fn(), confirmDialog: vi.fn() }))
// jsdom decodes no image and reads no EXIF: the thumbnail and the position are ready at once
vi.mock('../lib/mediaUrl', async (load) => ({ ...await load<typeof import('../lib/mediaUrl')>(), mintLocalThumb: vi.fn(async () => {}) }))
vi.mock('../lib/photoGeo', async (load) => ({ ...await load<typeof import('../lib/photoGeo')>(), rememberPhotoGeo: vi.fn(async () => {}), photoGeoSettled: () => null }))

describe('«+ Seite › Foto aufnehmen / aus der Mediathek» (takeTafelPhoto)', () => {
  it('writes ONE one-photo Verlauf row, stamped at the tap, and resolves with that row’s id', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:tafel-1')
    const given = {
      pushEvent: vi.fn(), emit: vi.fn(), log: vi.fn(), mode: 'plans' as const, timeline: [], running: true,
      undoHist: createUndoTimeline(), composerOpenedAtRef: { current: null as string | null }, stepLabelRef: { current: null },
      incidentView: { center: [7.6, 47.5] }, doc: { entities: [], drawings: [] }, building: null, player: null,
      tacticalLocked: false, replayActive: false, activePlanId: 'tafel',
    } satisfies Partial<Omit<UseJournalWritersInputs, 'incidentView'>> & { incidentView: { center: [number, number] } }
    const deps = new Proxy(given, {
      get: (t, k) => (k in t ? t[k as keyof typeof t] : (k === 'then' ? undefined : vi.fn())),
    }) as unknown as UseJournalWritersInputs
    const { result } = renderHook(() => useJournalWriters(deps))
    const id = await result.current.takeTafelPhoto(new File(['x'], 'plan.jpg', { type: 'image/jpeg' }))
    expect(given.pushEvent).toHaveBeenCalledOnce()
    expect(given.pushEvent).toHaveBeenCalledWith(expect.objectContaining({ photoUrls: ['blob:tafel-1'] }), id)
    expect(given.composerOpenedAtRef.current).not.toBeNull()
  })
})
