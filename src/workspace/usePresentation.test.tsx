// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { checklistPick } from '../lib/checklistPick'
import { resetPresentationMarkers, setPresentationMarker } from '../lib/presentationMarker'

const api = vi.hoisted(() => ({
  pollPresentation: vi.fn(),
  startPresentation: vi.fn(),
  endPresentation: vi.fn(),
  sendPresentationSignal: vi.fn(async () => undefined),
}))
vi.mock('../lib/api/presentation', () => api)

import { usePresentation } from './usePresentation'

const running = {
  active: true, id: 'p1', seq: 1, started_at: '2026-11-06T08:00:00Z',
  presenter: { client: 'pc-other', name: 'Bastian', link: false }, participants: [], view: null, messages: [],
}

function mount(canPresent = false) {
  return renderHook(() => usePresentation({
    incidentId: 'inc-1', enabled: true, canPresent, isLink: false, mode: 'map', setMode: () => {},
    activePlanId: 'tafel', setActivePlanId: () => {}, mapRef: { current: null }, setPlanFocus: () => {},
  }))
}

describe('the presentation follow runs only while one is presented', () => {
  afterEach(() => { vi.useRealTimers(); resetPresentationMarkers(); vi.clearAllMocks() })

  it('asks nothing while the workspace follow says none runs – and an editor may still start one', async () => {
    vi.useFakeTimers()
    const h = mount(true)
    await act(() => vi.advanceTimersByTimeAsync(2500)) // past the loop's first spacing
    expect(api.pollPresentation).not.toHaveBeenCalled()
    expect(h.result.current.available).toBe(false)
    expect(h.result.current.canStart).toBe(true)
    h.unmount()
  })

  it('starts at once when the marker names one, and lets go when it is gone', async () => {
    vi.useFakeTimers() // every round of the loop is on this clock
    api.pollPresentation.mockImplementation(async () => running)
    const h = mount()
    act(() => setPresentationMarker('inc-1', 'p1'))
    await act(() => vi.advanceTimersByTimeAsync(0)) // «at once»: no spacing passes
    expect(h.result.current.follow).toEqual({ kind: 'invited', id: 'p1' })
    expect(h.result.current.available).toBe(true)

    act(() => setPresentationMarker('inc-1', null))
    expect(h.result.current.follow.kind).toBe('none')
    expect(h.result.current.available).toBe(false)
    const asked = api.pollPresentation.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(2500)) // past the restarted loop's first spacing
    expect(api.pollPresentation.mock.calls.length).toBe(asked)
    h.unmount()
  })
})

describe('a follower follows more than the map', () => {
  afterEach(() => { resetPresentationMarkers(); vi.clearAllMocks() })

  it('opens the presenter\'s Checkliste and Verlauf, and draws the presenter\'s line', async () => {
    const view = {
      mode: 'checklists', plan_id: null, page: null, map: null, plan: null, scroll: null, detail: null,
      checklist: { kind: 'tpl', id: 'fu' }, journal: true, journal_scroll: null,
    }
    const line = { id: 'st1', surface: 'map', plan_id: null, page: null, floor: null, anchor: null, points: [[7.5, 47.5], [7.51, 47.5]], done: false }
    let round = 0
    api.pollPresentation.mockImplementation(async () => {
      round += 1
      if (round === 1) return running
      await new Promise((r) => setTimeout(r, 50))
      return { ...running, seq: 2 + round, view, messages: [
        { seq: 2 + round, kind: 'view', view },
        { seq: 2 + round, kind: 'stroke', client: 'pc-other', name: 'Bastian', link: false, stroke: line },
      ] }
    })
    const setMode = vi.fn()
    const setJournalOpen = vi.fn()
    const h = renderHook(() => usePresentation({
      incidentId: 'inc-2', enabled: true, canPresent: false, isLink: false, mode: 'map', setMode,
      activePlanId: 'tafel', setActivePlanId: () => {}, mapRef: { current: null }, setPlanFocus: () => {},
      journalOpen: false, setJournalOpen,
    }))
    act(() => setPresentationMarker('inc-2', 'p1'))
    await waitFor(() => expect(h.result.current.follow.kind).toBe('invited'), { timeout: 1000 })
    act(() => h.result.current.followNow())
    await waitFor(() => expect(setMode).toHaveBeenCalledWith('checklists'), { timeout: 8000 })
    expect(checklistPick('inc-2')).toEqual({ kind: 'tpl', id: 'fu' })
    expect(setJournalOpen).toHaveBeenCalledWith(true)
    await waitFor(() => expect(h.result.current.mapStrokes.map((x) => x.line.points.length)).toEqual([2]))
    h.unmount()
  })
})

describe('a follower on the «Gebäude»', () => {
  afterEach(() => { resetPresentationMarkers(); vi.clearAllMocks() })

  // 24.12.2026: opened by hand before, it goes to the storeys by itself – ahead of a presenter whose
  // storeys are still coming, that read as a move away and ended the follow
  it('is put on the presenter\'s sheet also when that one is on screen already', async () => {
    const view = { mode: 'plans', plan_id: 'osm', page: null, map: null, plan: null, scroll: null, detail: null, checklist: null, journal: false, journal_scroll: null }
    api.pollPresentation.mockImplementation(async () => ({ ...running, view }))
    const setActivePlanId = vi.fn()
    const h = renderHook(() => usePresentation({
      incidentId: 'inc-3', enabled: true, canPresent: false, isLink: false, mode: 'plans', setMode: () => {},
      activePlanId: 'osm', setActivePlanId, mapRef: { current: null }, setPlanFocus: () => {},
    }))
    act(() => setPresentationMarker('inc-3', 'p1'))
    await waitFor(() => expect(h.result.current.follow.kind).toBe('invited'), { timeout: 1000 })
    act(() => h.result.current.followNow())
    await waitFor(() => expect(setActivePlanId).toHaveBeenCalledWith('osm'), { timeout: 4000 })
    h.unmount()
  })
})

describe('a plan the follower does not have yet', () => {
  afterEach(() => { resetPresentationMarkers(); vi.clearAllMocks() })

  it('is opened when it comes, without another view from the presenter', async () => {
    const view = { mode: 'plans', plan_id: 'gebaeude', page: null, map: null, plan: null, scroll: null, detail: null, checklist: null, journal: false, journal_scroll: null }
    api.pollPresentation.mockImplementation(async () => ({ ...running, view }))
    const setActivePlanId = vi.fn()
    const h = renderHook(({ here }: { here: string[] }) => usePresentation({
      incidentId: 'inc-4', enabled: true, canPresent: false, isLink: false, mode: 'plans', setMode: () => {},
      activePlanId: 'osm', setActivePlanId, hasPlan: (id) => here.includes(id), mapRef: { current: null }, setPlanFocus: () => {},
    }), { initialProps: { here: ['osm'] } })
    act(() => setPresentationMarker('inc-4', 'p1'))
    await waitFor(() => expect(h.result.current.follow.kind).toBe('invited'), { timeout: 1000 })
    act(() => h.result.current.followNow())
    expect(setActivePlanId).not.toHaveBeenCalled()
    h.rerender({ here: ['osm', 'gebaeude'] })
    expect(setActivePlanId).toHaveBeenCalledWith('gebaeude')
    h.unmount()
  })
})

describe('presenting the Karte', () => {
  afterEach(() => { vi.useRealTimers(); resetPresentationMarkers(); vi.clearAllMocks() })

  // perf sweep 2 (29.11.2026, block 17f): a map move fires every frame and the send throttle lets
  // one view through per 150 ms – the view (two layout reads) was built on every frame and dropped
  it('builds the view only for what it sends: a burst of moves reads the layout twice', async () => {
    vi.useFakeTimers()
    api.startPresentation.mockImplementation(async () => ({ ...running, presenter: { client: 'me', name: 'Ich', link: false } }))
    api.pollPresentation.mockImplementation(async () => running)
    let reads = 0
    const container = document.createElement('div')
    container.getBoundingClientRect = () => { reads++; return { left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800 } as DOMRect }
    const handlers: (() => void)[] = []
    const map = {
      on: (_: string, f: () => void) => handlers.push(f), off: () => {},
      getContainer: () => container, getCanvasContainer: () => container, unproject: () => ({ lng: 7.5, lat: 47.5 }), getZoom: () => 16, getBearing: () => 0,
    }
    const mapRef = { current: { getMap: () => map } } as unknown as Parameters<typeof usePresentation>[0]['mapRef']
    const h = renderHook(() => usePresentation({
      incidentId: 'inc-1', enabled: true, canPresent: true, isLink: false, mode: 'map', setMode: () => {},
      activePlanId: 'tafel', setActivePlanId: () => {}, mapRef, setPlanFocus: () => {},
    }))
    await act(async () => { await h.result.current.start() })
    await act(() => vi.advanceTimersByTimeAsync(400)) // the start's own view has gone
    expect(handlers.length).toBeGreaterThan(0)
    reads = 0
    const sent = api.sendPresentationSignal.mock.calls.length
    act(() => { for (let i = 0; i < 10; i++) handlers.forEach((f) => f()) })
    await act(() => vi.advanceTimersByTimeAsync(400))
    // the leading view and the trailing one (where the map came to rest) – each built once
    expect(api.sendPresentationSignal.mock.calls.length - sent).toBe(2)
    expect(reads).toBe(2)
    h.unmount()
  })
})
