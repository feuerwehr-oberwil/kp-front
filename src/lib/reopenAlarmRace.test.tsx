// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { forwardRef, useImperativeHandle, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { AtemschutzAlarmHost } from './useAtemschutzAlarm'
import { useTruppActions } from './useTruppActions'
import { clocksAfterReopen, latestLifecycle } from './reopenClocks'
import { useReopenClocks } from './useReopenClocks'
import { objectsFromLegacy } from './tacticalObjects'
import type { TimelineEvent, Trupp } from '../types'

// THREE TABLETS, ONE CREW OVERDUE AT THE CLOSE, «WIEDER ÖFFNEN» ON ONE OF THEM (staging r6, F1).
//
// Every tablet had the Atemschutz-Alarm open when the Einsatz was closed. After the reopen each
// one ends it, under the SAME derived row id (`azcl-<Trupp>-<turnus>`) — and the server keeps the
// first copy it gets. So the reason in that row must come out the same on every tablet, whatever
// order it hears the reopen in: the reopening tablet (row + restart at once), a tablet that hears
// the lifecycle header before the reopen ROW, and one that gets the reopening tablet's restarted
// Trupps before the row. On staging the listening tablets sent «– Kontakt wiederhergestellt»
// 0.4 s after the reopen, because the alarm host (a child) ended the alarm off the Tafel WITH the
// restart laid over it while the row's text was read off the parent's state WITHOUT it — the
// parent's restart effect runs after the child's.
//
// Each Device below is IncidentWorkspace's wiring, cut down to what this is about: the Trupps in
// state, the Verlauf rows, the real clocks and restart write (useReopenClocks) in the PARENT, so the
// write runs after the alarm's effect, and the real alarm engine as a CHILD with the real
// `logTruppAlarmCleared`.

vi.mock('./alarm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./alarm')>()),
  notify: vi.fn(async () => {}),
}))

const T0 = Date.parse('2026-07-06T10:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
const CLOSED_AT = iso(T0 + 10 * 60_000)
const REOPEN_AT = iso(T0 + 30 * 60_000)
const closeRow: TimelineEvent = { id: 'sys-close', t: '10:10', at: CLOSED_AT, icon: 'lock', text: 'Einsatz abgeschlossen', lifecycle: 'closed' }
const reopenRow: TimelineEvent = { id: 'sys-reopen', t: '10:30', at: REOPEN_AT, icon: 'unlock', text: 'Einsatz wiedereröffnet', lifecycle: 'reopened' }
const crew = (): Trupp => ({
  id: 'T1', name: 'Fabich Mischa', entryPressureBar: 300, entryTime: iso(T0), lastContactTime: iso(T0), status: 'aktiv',
  readings: [{ t: iso(T0), bar: 300, kind: 'contact' }],
})

/** the server's rule for a derived id: the first copy stays */
const server = { kept: new Map<string, string>(), posts: [] as { device: string; id: string; text: string }[], opened: [] as string[], restarts: [] as { device: string; id: string }[] }

interface DeviceHandle { merge: (ts: Trupp[]) => void }
interface DeviceProps { name: string; running: boolean; rows: TimelineEvent[]; onPeak?: (peak: number) => void }

const Device = forwardRef<DeviceHandle, DeviceProps>(function Device({ name, running, rows, onPeak }, ref) {
  const [trupps, setTrupps] = useState<Trupp[]>(() => [crew()])
  useImperativeHandle(ref, () => ({ merge: (ts) => setTrupps(ts) }), [])
  const boundary = useMemo(() => latestLifecycle(rows), [rows])
  const { alarmTrupps, ownClock } = useReopenClocks({
    running, boundary, trupps, canWrite: true, allTrupps: trupps, setTrupps, rows,
    logRestart: (_t, rowId) => { server.restarts.push({ device: name, id: rowId }) },
  })
  const noop = () => {}
  const actions = useTruppActions({
    trupps, drawings: [], entities: [], objects: objectsFromLegacy([], [], {}),
    setTrupps: setTrupps as Dispatch<SetStateAction<Trupp[]>>,
    board: {}, setBoard: noop, setDocRaw: noop, building: null,
    log: (_icon: string, text: string, _k?: unknown, _a?: unknown, _e?: unknown, opts?: { rowId?: string }) => {
      if (opts?.rowId?.startsWith('azal-')) server.opened.push(opts.rowId)
      if (!opts?.rowId?.startsWith('azcl-')) return
      server.posts.push({ device: name, id: opts.rowId, text })
      if (!server.kept.has(opts.rowId)) server.kept.set(opts.rowId, text)
    },
    logPlan: noop, emit: noop, setMode: noop, setActivePlanId: noop, setPanel: noop, setPlanFocus: noop,
    mapCenter: () => [7.53, 47.41], focusMapEntity: noop, focusMapDrawing: noop,
  })
  return (
    <AtemschutzAlarmHost trupps={alarmTrupps} muted active={running}
      {...(ownClock ? { logHeld: true } : { logAlarm: actions.logTruppAlarm, logAlarmCleared: actions.logTruppAlarmCleared })}
      intervalMin={5} graceSec={60} onState={(s) => onPeak?.(s.peak)} />
  )
})

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(T0)
  server.kept.clear(); server.posts.length = 0; server.opened.length = 0; server.restarts.length = 0
})
afterEach(() => { cleanup(); vi.useRealTimers() })

// F1
describe('the alarm a reopen ends reads the same on every tablet, in any order', () => {
  it('three tablets, the listeners racing the reopen row, write one reason: the restart', () => {
    const names = ['A', 'B', 'C'] as const
    const handles: Record<string, DeviceHandle | null> = {}
    const tree = (state: Record<string, { running: boolean; rows: TimelineEvent[] }>) => (
      <>{names.map((n) => <Device key={n} ref={(h) => { handles[n] = h }} name={n} {...state[n]} />)}</>
    )
    const all = (running: boolean, rows: TimelineEvent[]) => Object.fromEntries(names.map((n) => [n, { running, rows }]))
    const view = render(tree(all(true, [])))
    // the crew goes overdue on all three (5 min + 60 s), and the Einsatz is closed at 10:10
    act(() => { vi.advanceTimersByTime(8 * 60_000) })
    act(() => { vi.advanceTimersByTime(2 * 60_000) })
    view.rerender(tree(all(false, [closeRow])))
    act(() => { vi.advanceTimersByTime(20 * 60_000) })
    expect(server.posts).toEqual([])

    // 10:30 — A reopens (row and meta at once). B hears the lifecycle header FIRST (running, the
    // Verlauf still ends at the close), C gets A's restarted Trupps FIRST
    const restarted = clocksAfterReopen([crew()], latestLifecycle([closeRow, reopenRow]))
    view.rerender(tree({ A: { running: true, rows: [closeRow, reopenRow] }, B: { running: true, rows: [closeRow] }, C: { running: false, rows: [closeRow] } }))
    act(() => { handles.C!.merge(restarted) })
    act(() => { vi.advanceTimersByTime(400) })
    view.rerender(tree(all(true, [closeRow, reopenRow])))
    act(() => { vi.advanceTimersByTime(2_000) })

    const want = 'Atemschutz-Alarm beendet: Trupp Fabich Mischa – Kontaktuhr neu gestartet (wieder geöffnet)'
    expect(server.posts.map((p) => p.device).sort()).toEqual(['A', 'B', 'C'])
    expect(new Set(server.posts.map((p) => p.id))).toEqual(new Set([`azcl-T1-${iso(T0)}`]))
    for (const p of server.posts) expect(p.text).toBe(want)
    expect([...server.kept.values()]).toEqual([want])
    // …and the restart is one row under one id: C, which got A's restarted Trupps, writes none
    expect(server.restarts).toEqual([{ device: 'A', id: 'azro-sys-reopen-T1' }, { device: 'B', id: 'azro-sys-reopen-T1' }])
  })

  it('a tablet that gets the reopen ROW before its Trupps carry the restart still names the restart', () => {
    let handle: DeviceHandle | null = null
    const view = render(<Device ref={(h) => { handle = h }} name="B" running rows={[]} />)
    act(() => { vi.advanceTimersByTime(10 * 60_000) })
    view.rerender(<Device ref={(h) => { handle = h }} name="B" running={false} rows={[closeRow]} />)
    act(() => { vi.advanceTimersByTime(20 * 60_000) })
    // the row and the meta in one render, the Trupps still the pre-restart ones in state
    view.rerender(<Device ref={(h) => { handle = h }} name="B" running rows={[closeRow, reopenRow]} />)
    act(() => { vi.advanceTimersByTime(1_000) })
    expect(handle).not.toBeNull()
    expect(server.posts.map((p) => p.text)).toEqual(['Atemschutz-Alarm beendet: Trupp Fabich Mischa – Kontaktuhr neu gestartet (wieder geöffnet)'])
  })

  // State-machine survey, 22.12.2026: offline, the reopen row never comes, and the alarm waited for
  // it without an end – every alarm, a Notfall too
  it('a tablet that never gets the reopen row counts from the reopen it saw, and takes over the row when it comes', () => {
    const peak = vi.fn()
    const view = render(<Device name="B" running={false} rows={[closeRow]} onPeak={peak} />)
    act(() => { vi.advanceTimersByTime(30 * 60_000) })
    view.rerender(<Device name="B" running rows={[closeRow]} onPeak={peak} />)
    act(() => { vi.advanceTimersByTime(5 * 60_000) }) // the contact interval, from the reopen on
    expect(peak).not.toHaveBeenCalledWith(2)
    act(() => { vi.advanceTimersByTime(62_000) }) // … and its grace
    expect(peak).toHaveBeenLastCalledWith(2)
    expect(server.opened).toEqual([]) // it rings, and writes no row off its own clock
    // the row came late, and it says the Einsatz runs since two minutes
    view.rerender(<Device name="B" running rows={[closeRow, { ...reopenRow, at: iso(T0 + 34 * 60_000) }]} onPeak={peak} />)
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(peak).toHaveBeenLastCalledWith(0)
  })

  it('…and still overdue when the row comes, it writes the line under the clock of the row, once', () => {
    const view = render(<Device name="B" running={false} rows={[closeRow]} />)
    act(() => { vi.advanceTimersByTime(30 * 60_000) })
    view.rerender(<Device name="B" running rows={[closeRow]} />)
    act(() => { vi.advanceTimersByTime(7 * 60_000) })
    expect(server.opened).toEqual([])
    const at = iso(T0 + 30 * 60_000 - 3_000)
    view.rerender(<Device name="B" running rows={[closeRow, { ...reopenRow, at }]} />)
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(server.opened).toEqual([`azal-T1-${at}`])
  })

  it('a Notfall rings at once after the reopen, before the row is there', () => {
    let handle: DeviceHandle | null = null
    const peak = vi.fn()
    const view = render(<Device ref={(h) => { handle = h }} name="B" running={false} rows={[closeRow]} onPeak={peak} />)
    act(() => { vi.advanceTimersByTime(30 * 60_000) })
    view.rerender(<Device ref={(h) => { handle = h }} name="B" running rows={[closeRow]} onPeak={peak} />)
    act(() => { handle!.merge([{ ...crew(), notfallAt: iso(Date.now()) }]) })
    act(() => { vi.advanceTimersByTime(1_000) })
    expect(peak).toHaveBeenLastCalledWith(2)
  })
})
