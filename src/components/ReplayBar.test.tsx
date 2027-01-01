// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

// Mock the replay data layer so the component never hits the network. loadReplay drives
// what renders below the banner; the banner + "Zurück zu Live" exit render regardless.
const { loadReplay, stateAt, vehiclesAt } = vi.hoisted(() => ({
  loadReplay: vi.fn(),
  stateAt: vi.fn(async (): Promise<ReplayState | null | undefined> => null),
  vehiclesAt: vi.fn(() => []),
}))
// Only the IO-shaped exports are stubbed. The gap/step helpers are pure, so the real ones are
// kept via importOriginal — stubbing them would let the component drift away from the logic
// that actually ships, which is the whole thing this test is meant to catch.
vi.mock('../lib/replay', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/replay')>()),
  loadReplay,
  stateAt,
  vehiclesAt,
}))

import { appConfig } from '../config/appConfig'
import { formatTime } from '../lib/format'
import { ReplayBar } from './ReplayBar'
import { GeorefDock } from './GeorefMode'
import { resetLayers } from '../lib/overlays/layer'
import type { ReplayState } from '../lib/replay'

const bundle = {
  startMs: 1_000_000,
  endMs: 1_060_000,
  events: [],
  samples: [],
}

afterEach(() => { cleanup(); resetLayers() })
beforeEach(() => {
  loadReplay.mockReset().mockResolvedValue(bundle)
  stateAt.mockReset().mockResolvedValue(null)
  vehiclesAt.mockReset().mockReturnValue([])
})

function setup(over: Partial<React.ComponentProps<typeof ReplayBar>> = {}) {
  const props: React.ComponentProps<typeof ReplayBar> = {
    incidentId: 'inc-1',
    startedAt: new Date(1_000_000).toISOString(),
    onState: vi.fn(),
    onVehicles: vi.fn(),
    onExit: vi.fn(),
    ...over,
  }
  render(<ReplayBar {...props} />)
  return props
}

describe('ReplayBar', () => {
  it('renders the read-only replay banner', () => {
    setup()
    expect(screen.getByText('VERLAUF · WIEDERGABE')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Verlauf-Wiedergabe' })).toBeTruthy()
  })

  it('renders the "Zurück zu Live" exit and calls onExit when clicked', () => {
    const p = setup()
    const exit = screen.getByRole('button', { name: /Zurück zu Live/ })
    fireEvent.click(exit)
    expect(p.onExit).toHaveBeenCalledTimes(1)
  })

  it('takes no second tap while it asks again', async () => {
    loadReplay.mockRejectedValueOnce(new Error('offline'))
    setup()
    await screen.findByText(appConfig.copy.replay.loadFailed)
    const retry = () => screen.getByRole<HTMLButtonElement>('button', { name: appConfig.copy.capture.retry })
    await waitFor(() => expect(retry().disabled).toBe(false))
    let fail: (e: Error) => void = () => {}
    loadReplay.mockReturnValueOnce(new Promise((_, no) => { fail = no }))
    fireEvent.click(retry())
    expect(retry().disabled).toBe(true)
    await act(async () => fail(new Error('offline')))
    expect(retry().disabled).toBe(false)
  })

  it('keeps waiting for the retry when the playhead moves over the old bundle', async () => {
    loadReplay.mockResolvedValueOnce({ ...bundle, samplesFailed: true })
    const seekRef: { current: ((ms: number) => void) | null } = { current: null }
    setup({ seekRef })
    await screen.findByText(appConfig.copy.replay.vehiclesFailed)
    const retry = () => screen.getByRole<HTMLButtonElement>('button', { name: appConfig.copy.capture.retry })
    loadReplay.mockReturnValueOnce(new Promise(() => {}))
    fireEvent.click(retry())
    await act(async () => seekRef.current?.(1_030_000))
    expect(stateAt).toHaveBeenLastCalledWith(expect.anything(), 1_030_000)
    expect(retry().disabled).toBe(true)
  })

  it('asks again for what it could not read, and leaves the playhead where it is', async () => {
    /** the button once it is open: every read of the try before has its answer then */
    const ready = () => waitFor(() => {
      const button = screen.getByRole<HTMLButtonElement>('button', { name: appConfig.copy.capture.retry })
      expect(button.disabled).toBe(false)
      return button
    })
    // each read is a bundle of its own
    loadReplay.mockImplementation(async () => ({ ...bundle }))
    loadReplay.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce({ ...bundle, samplesFailed: true })
    setup()
    expect(await screen.findByText(appConfig.copy.replay.loadFailed)).toBeTruthy()
    fireEvent.click(await ready())
    expect(await screen.findByText(appConfig.copy.replay.vehiclesFailed)).toBeTruthy()
    const second = await ready()
    stateAt.mockRejectedValueOnce(new Error('down'))
    fireEvent.click(second)
    expect(await screen.findByText(appConfig.copy.replay.stateFailed)).toBeTruthy()
    fireEvent.click(await ready())
    await waitFor(() => expect(screen.queryByText(appConfig.copy.replay.stateFailed)).toBeNull())
    expect(loadReplay).toHaveBeenCalledTimes(4)
  })

  // UX pattern sweep 29.11.2026 (modes.8): Esc leaves the Wiedergabe like its «Zurück zu Live» –
  // a mode on the surface, so a field keeps its own Esc
  it('Esc goes back to live; Esc in a field is the field\'s', () => {
    const p = setup()
    const field = document.body.appendChild(document.createElement('input'))
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(p.onExit).not.toHaveBeenCalled()
    field.remove()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(p.onExit).toHaveBeenCalledTimes(1)
  })

  // Sol r2: the Passung dock over a replayed Plan – its Esc (the Plan's ladder) goes first
  it('Esc waits while a layer is open: the dock first, then back to live', () => {
    const p = setup()
    const dock = render(<GeorefDock label="Plan" onClose={vi.fn()}><p>Passung</p></GeorefDock>)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(p.onExit).not.toHaveBeenCalled()
    dock.unmount()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(p.onExit).toHaveBeenCalledTimes(1)
  })

  it('renders the transport controls once the bundle loads', async () => {
    setup()
    await waitFor(() => expect(screen.getByRole('group', { name: 'Wiedergabe' })).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Abspielen' })).toBeTruthy()
    expect(screen.getByRole('slider', { name: 'Zeitpunkt' })).toBeTruthy()
  })

  // ⚠️ The Verlauf is handed in, not reconstructed. It used to be read from the past blob,
  // which returns only the frozen legacy echo since the journal moved to its own store — empty
  // on every incident created since, so the lane and the caption silently never appeared.
  const rows = [
    { id: 'r1', at: new Date(1_010_000).toISOString(), text: 'Erkundung Nordseite läuft', icon: 'type', kind: 'journal' },
    { id: 'r2', at: new Date(1_040_000).toISOString(), text: 'Feuer aus', icon: 'type', kind: 'journal' },
  ] as React.ComponentProps<typeof ReplayBar>['journal']

  it('runs the Verlauf line under the bar and moves it with the playhead', async () => {
    setup({ journal: rows })
    // the playhead parks at the incident start — before the first row nothing was written yet,
    // but the line is THERE from the first frame: it must not appear out of nowhere later and
    // shove the controls up on a bottom-anchored bar
    await waitFor(() => expect(screen.getByRole('slider', { name: 'Zeitpunkt' })).toBeTruthy())
    expect(screen.getByText('Kein Eintrag zu diesem Zeitpunkt')).toBeTruthy()
    expect(screen.queryByText('Erkundung Nordseite läuft')).toBeNull()

    // …stepping to the next thing that happened lands on the first row, and the caption says it
    fireEvent.click(screen.getByRole('button', { name: 'Nächstes Ereignis' }))
    await waitFor(() => expect(screen.getByText('Erkundung Nordseite läuft')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Nächstes Ereignis' }))
    await waitFor(() => expect(screen.getByText('Feuer aus')).toBeTruthy())
  })

  it('opens the Verlauf on the row the caption is showing', async () => {
    const onShowEntry = vi.fn()
    setup({ journal: rows, onShowEntry })
    await waitFor(() => expect(screen.getByRole('slider', { name: 'Zeitpunkt' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Nächstes Ereignis' }))
    await waitFor(() => expect(screen.getByText('im Verlauf')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'im Verlauf' }))
    expect(onShowEntry).toHaveBeenCalledWith('r1')
  })

  it('⚠️ reports the playhead only when it crosses a row, not per frame', async () => {
    const onPlayhead = vi.fn()
    setup({ journal: rows, onPlayhead })
    await waitFor(() => expect(screen.getByRole('slider', { name: 'Zeitpunkt' })).toBeTruthy())
    const before = onPlayhead.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Nächstes Ereignis' }))
    await waitFor(() => expect(onPlayhead.mock.calls.length).toBe(before + 1))
    // the same row again is not a crossing — App must not re-render for it
    fireEvent.click(screen.getByRole('button', { name: 'Vorheriges Ereignis' }))
    fireEvent.click(screen.getByRole('button', { name: 'Nächstes Ereignis' }))
    await waitFor(() => expect(screen.getByText('Erkundung Nordseite läuft')).toBeTruthy())
    expect(onPlayhead.mock.calls.length).toBeLessThanOrEqual(before + 3)
  })

  // owner call C4 (17.11.2026): in a running Einsatz the replay opens on the live picture, so a
  // stray ▶ changes nothing visible; ▶ «Abspielen» from there starts at the beginning
  // The slider shows on the commit; the frame is folded (stateAt) in the effect after it, which
  // React may run a task later – so wait for both, not for the slider alone.
  it('opens a running Einsatz at «Jetzt», and plays it from the beginning', async () => {
    setup({ journal: rows, running: true })
    await waitFor(() => {
      expect(screen.getByRole('slider', { name: 'Zeitpunkt' }).getAttribute('aria-valuenow')).toBe('100')
      expect(stateAt).toHaveBeenLastCalledWith(bundle, bundle.endMs)
    })
    expect(screen.getByText('Feuer aus')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Abspielen' }))
    await waitFor(() => expect(stateAt).toHaveBeenCalledWith(bundle, bundle.startMs))
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy()
  })

  describe('«40 s», the whole Einsatz as a film', () => {
    // ten minutes of work, ten hours of silence, ten minutes of work
    const MIN = 60_000
    const startMs = Date.parse('2026-12-31T20:00:00Z')
    const endMs = startMs + 620 * MIN
    const journal = [...Array(11).keys()].flatMap((i) => [i, i + 610])
      .map((m) => ({ id: `r${m}`, at: new Date(startMs + m * MIN).toISOString(), t: '', text: `Minute ${m}`, icon: 'note' }))
    const open = async (running: boolean) => {
      loadReplay.mockResolvedValue({ ...bundle, startMs, endMs })
      const p = setup({ journal, running, startedAt: new Date(startMs).toISOString() })
      await act(async () => {})
      return vi.mocked(p.onState)
    }
    const film = () => fireEvent.click(screen.getByRole('button', { name: appConfig.copy.replay.film }))
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

    it('plays from the first picture to the last in 40 seconds, the clock in view', async () => {
      vi.useFakeTimers()
      const onState = await open(true)
      await act(async () => film())
      expect(onState).toHaveBeenLastCalledWith(null, startMs)
      await act(async () => vi.advanceTimersByTime(20_000))
      const middle = onState.mock.lastCall?.[1] ?? 0
      expect(middle).toBe(startMs + 610 * MIN) // the ten silent hours take a moment, not the film
      expect(screen.getAllByText(formatTime(new Date(middle), true))).toHaveLength(2) // the clock, and its entry
      expect(screen.getByRole('button', { name: appConfig.copy.replay.pause })).toBeTruthy()
      await act(async () => vi.advanceTimersByTime(19_500))
      expect(onState.mock.lastCall?.[1]).toBeLessThan(endMs)
      await act(async () => vi.advanceTimersByTime(500))
      expect(onState).toHaveBeenLastCalledWith(null, endMs)
      expect(screen.getByRole('button', { name: appConfig.copy.play })).toBeTruthy()
    })

    it('goes on where it was paused, also inside a break', async () => {
      vi.useFakeTimers()
      const onState = await open(false)
      const slider = () => Number(screen.getByRole('slider').getAttribute('aria-valuenow'))
      await act(async () => film())
      await act(async () => vi.advanceTimersByTime(20_000))
      fireEvent.click(screen.getByRole('button', { name: appConfig.copy.replay.pause }))
      await act(async () => vi.advanceTimersByTime(60_000))
      expect(slider()).toBe(50)
      fireEvent.click(screen.getByRole('button', { name: appConfig.copy.play }))
      await act(async () => vi.advanceTimersByTime(20_000))
      expect(onState).toHaveBeenLastCalledWith(null, endMs)
    })

    it('goes on in a silence at the very end, and does not start over', async () => {
      vi.useFakeTimers()
      loadReplay.mockResolvedValue({ ...bundle, startMs, endMs })
      const p = setup({ journal: journal.filter((r) => Date.parse(r.at) < startMs + 20 * MIN), startedAt: new Date(startMs).toISOString() })
      await act(async () => {})
      await act(async () => film())
      await act(async () => vi.advanceTimersByTime(38_500)) // in the break that ends the record
      expect(vi.mocked(p.onState)).toHaveBeenLastCalledWith(null, endMs)
      expect(screen.getByText(/^übersprungen/)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: appConfig.copy.replay.pause }))
      fireEvent.click(screen.getByRole('button', { name: appConfig.copy.play }))
      await act(async () => vi.advanceTimersByTime(250))
      expect(Number(screen.getByRole('slider').getAttribute('aria-valuenow'))).toBeGreaterThan(95)
      // …and a hand that goes to the end in that silence stands at the end, not in the break
      fireEvent.click(screen.getByRole('button', { name: appConfig.copy.replay.skipFwd }))
      expect(screen.getByRole('slider').getAttribute('aria-valuenow')).toBe('100')
    })

    it('draws the pictures of a slow link too, each one later than the last', async () => {
      vi.useFakeTimers()
      stateAt.mockImplementation(() => new Promise((ok) => { setTimeout(() => ok(null), 900) }))
      const onState = await open(false)
      await act(async () => film())
      for (let i = 0; i < 20; i++) await act(async () => vi.advanceTimersByTimeAsync(250))
      const drawn = onState.mock.calls.map(([, at]) => at)
      expect(drawn.length).toBeGreaterThan(10)
      expect(drawn).toEqual([...drawn].sort((a, b) => a - b))
    })

    it('draws nothing for a picture that was overtaken, and none after the exit', async () => {
      vi.useFakeTimers()
      let answer = (_: null) => {}
      const late = new Promise<null>((ok) => { answer = ok })
      stateAt.mockResolvedValueOnce(undefined).mockReturnValueOnce(late)
      const onState = await open(false)
      expect(onState).not.toHaveBeenCalled()
      await act(async () => film())
      await act(async () => vi.advanceTimersByTime(250))
      onState.mockClear()
      cleanup()
      await act(async () => answer(null))
      expect(onState).not.toHaveBeenCalled()
    })

    it('a hand that seeks gets its own picture, not one the film still asked for', async () => {
      vi.useFakeTimers()
      stateAt.mockImplementation(() => new Promise((ok) => { setTimeout(() => ok(null), 900) }))
      const onState = await open(false)
      await act(async () => film())
      for (let i = 0; i < 8; i++) await act(async () => vi.advanceTimersByTimeAsync(250))
      onState.mockClear()
      fireEvent.click(screen.getByRole('button', { name: appConfig.copy.replay.skipFwd }))
      const target = stateAt.mock.lastCall
      await act(async () => vi.advanceTimersByTimeAsync(1000))
      expect(onState.mock.calls).toEqual([[null, (target as unknown[])[1]]])
    })

    it('a seek to where the clock stands keeps the picture on its way there', async () => {
      vi.useFakeTimers()
      stateAt.mockImplementation(() => new Promise((ok) => { setTimeout(() => ok(null), 900) }))
      const onState = await open(true)
      fireEvent.click(screen.getByRole('button', { name: appConfig.copy.replay.skipFwd })) // at the end already
      await act(async () => vi.advanceTimersByTimeAsync(1000))
      expect(onState.mock.calls).toEqual([[null, endMs]])
    })

    it('a film that starts where the clock stands keeps its first picture', async () => {
      vi.useFakeTimers()
      stateAt.mockImplementation(() => new Promise((ok) => { setTimeout(() => ok(null), 900) }))
      const onState = await open(false)
      await act(async () => film())
      for (let i = 0; i < 4; i++) await act(async () => vi.advanceTimersByTimeAsync(250))
      expect(onState.mock.calls[0]).toEqual([null, startMs])
    })

    it('a tap on a Verlauf tick gets its own picture too', async () => {
      vi.useFakeTimers()
      stateAt.mockImplementation(() => new Promise((ok) => { setTimeout(() => ok(null), 900) }))
      const onState = await open(false)
      await act(async () => film())
      for (let i = 0; i < 8; i++) await act(async () => vi.advanceTimersByTimeAsync(250))
      onState.mockClear()
      fireEvent.click(screen.getByRole('button', { name: /Minute 615$/ }))
      await act(async () => vi.advanceTimersByTimeAsync(1000))
      expect(onState.mock.calls).toEqual([[null, startMs + 615 * MIN]])
    })

    it('Play at the end starts over without the end picture that was still on its way', async () => {
      vi.useFakeTimers()
      stateAt.mockImplementation(() => new Promise((ok) => { setTimeout(() => ok(null), 900) }))
      const onState = await open(true)
      fireEvent.click(screen.getByRole('button', { name: appConfig.copy.play }))
      for (let i = 0; i < 8; i++) await act(async () => vi.advanceTimersByTimeAsync(250))
      expect(onState.mock.calls[0]).toEqual([null, startMs])
      expect(onState.mock.calls.map(([, at]) => at)).not.toContain(endMs)
    })

    it('shows the last picture at once on a device with reduced movement', async () => {
      vi.stubGlobal('matchMedia', () => ({ matches: true }))
      const onState = await open(false)
      await act(async () => film())
      expect(onState).toHaveBeenLastCalledWith(null, endMs)
      expect(screen.getByRole('button', { name: appConfig.copy.play })).toBeTruthy()
    })
  })

  it('opens a closed Einsatz at the beginning', async () => {
    setup({ journal: rows })
    await waitFor(() => {
      expect(screen.getByRole('slider', { name: 'Zeitpunkt' }).getAttribute('aria-valuenow')).toBe('0')
      expect(stateAt).toHaveBeenLastCalledWith(bundle, bundle.startMs)
    })
  })

  // the replayed Trupps board counts its clocks against this instant (AtemschutzView · replayAt)
  it('hands each folded state up with the instant it was folded for', async () => {
    const ws = { entities: [], drawings: [], recent: [], layerState: [], timeline: [] }
    stateAt.mockResolvedValue(ws)
    const seekRef: { current: ((ms: number) => void) | null } = { current: null }
    const p = setup({ seekRef })
    await waitFor(() => expect(p.onState).toHaveBeenLastCalledWith(ws, bundle.startMs))
    act(() => seekRef.current!(bundle.startMs + 30_000))
    await waitFor(() => expect(p.onState).toHaveBeenLastCalledWith(ws, bundle.startMs + 30_000))
  })

  it('shows the error state when the bundle fails to load', async () => {
    loadReplay.mockReset().mockRejectedValue(new Error('boom'))
    setup()
    await waitFor(() => expect(screen.getByText(appConfig.copy.replay.loadFailed)).toBeTruthy())
    // the banner + exit still render in the error state
    expect(screen.getByRole('button', { name: /Zurück zu Live/ })).toBeTruthy()
  })
})
