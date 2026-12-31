// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { AtemschutzAlarmHost } from './useAtemschutzAlarm'
import { alarmRowId, openAlarmLines } from './atemschutzAlarmRows'
import { notify } from './alarm'
import * as deploymentConfig from './deploymentConfig'
import type { AtemschutzAlarmState } from './atemschutz'
import type { TimelineEvent, Trupp } from '../types'

// Only `notify` is faked — the tone side (Alarm, chime) is real and inert in jsdom, where there
// is no Web Audio at all.
vi.mock('./alarm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./alarm')>()),
  notify: vi.fn(async () => {}),
}))

// The host exists so the 1 Hz contact-clock tick re-renders only itself — App must hear
// about the alarm ONLY on real transitions (tier / Trupp), never on plain clock ticks
// (a per-second whole-app re-render was a measured phone battery drain).

const T0 = Date.parse('2026-06-21T10:00:00Z')
const trupp = (over: Partial<Trupp> = {}): Trupp => ({
  id: 't1',
  name: 'Müller',
  entryPressureBar: 300,
  entryTime: new Date(T0).toISOString(),
  lastContactTime: new Date(T0).toISOString(),
  status: 'aktiv',
  ...over,
})

const host = (trupps: Trupp[], onState: (s: AtemschutzAlarmState) => void) => (
  <AtemschutzAlarmHost trupps={trupps} muted active logAlarm={() => {}} logAlarmCleared={() => {}}
    intervalMin={5} graceSec={60} onState={onState} />
)

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); vi.mocked(notify).mockClear() })
afterEach(() => { cleanup(); vi.useRealTimers() })
/** second by second, as the app looks (one long advance is one look) */
const look = (sec: number) => { for (let i = 0; i < sec; i++) act(() => { vi.advanceTimersByTime(1000) }) }

// ⚠️ THE BELL COVERS BOTH CHANNELS. Until 2026-08-22 `muted` only reached the tone, so the one
// button labelled «Alarmton aus» left the OS tray posting «Atemschutz überfällig» every 30 s —
// with the system's own sound and vibration. A control that silences half of what it claims to
// silence is worse than none, because it is believed.
describe('the mute reaches the OS notification, not only the tone', () => {
  it('posts the überfällig notification while the alarm is on', () => {
    render(
      <AtemschutzAlarmHost trupps={[trupp()]} muted={false} active logAlarm={() => {}} logAlarmCleared={() => {}}
        intervalMin={5} graceSec={60} incidentId="inc-1" onState={() => {}} />,
    )
    act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) })
    // …and it names its Einsatz: it replaces the server's push, which has the same tag
    expect(notify).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ incidentId: 'inc-1' }))
  })

  it('stays silent on the same crossing while muted', () => {
    render(
      <AtemschutzAlarmHost trupps={[trupp()]} muted active logAlarm={() => {}} logAlarmCleared={() => {}}
        intervalMin={5} graceSec={60} onState={() => {}} />,
    )
    act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) })
    expect(notify).not.toHaveBeenCalled()
    // …and it keeps quiet through the 30 s re-notify cadence, not just at the crossing
    act(() => { vi.advanceTimersByTime(5 * 60_000) })
    expect(notify).not.toHaveBeenCalled()
  })
})

// A device whose clock runs ahead starts offline; the server's time then sets it back by the hour
it('the 30 s cadence goes on after the clock was set back', () => {
  const overdue = trupp({ lastContactTime: new Date(T0 - 10 * 60_000).toISOString() })
  vi.setSystemTime(T0 + 60 * 60_000)
  render(
    <AtemschutzAlarmHost trupps={[overdue]} muted={false} active logAlarm={() => {}} logAlarmCleared={() => {}}
      intervalMin={5} graceSec={60} onState={() => {}} />,
  )
  expect(notify).toHaveBeenCalledTimes(1)
  vi.setSystemTime(T0)
  act(() => { vi.advanceTimersByTime(35_000) })
  expect(vi.mocked(notify).mock.calls.length).toBeGreaterThan(1)
})

// ⚠️ TWO emergencies reach tier 2, and until 23.08. the tray was told only one of them: a Trupp
// at its Alarmdruck was announced as «überfällig – Kontakt herstellen». That is the one
// instruction that does not help, because air does not come back on the radio.
describe('the notification names the emergency it is about', () => {
  it('does not call a Trupp at its Alarmdruck «überfällig»', () => {
    render(
      <AtemschutzAlarmHost trupps={[trupp({ lastPressureBar: 90 })]} muted={false} active logAlarm={() => {}} logAlarmCleared={() => {}}
        intervalMin={5} graceSec={60} onState={() => {}} />,
    )
    act(() => { vi.advanceTimersByTime(1000) })
    const [title, opts] = vi.mocked(notify).mock.calls[0]
    expect(`${title} ${opts?.body ?? ''}`).not.toMatch(/überfällig/i)
    expect(title).toMatch(/Alarmdruck/)
    expect(opts?.body).toContain('90 bar')
  })

  it('posts pressure immediately when an already-overdue Trupp crosses the Alarmdruck', () => {
    const overdue = trupp({ lastContactTime: new Date(T0 - 10 * 60_000).toISOString() })
    const { rerender } = render(
      <AtemschutzAlarmHost trupps={[overdue]} muted={false} active logAlarm={() => {}} logAlarmCleared={() => {}}
        intervalMin={5} graceSec={60} onState={() => {}} />,
    )
    act(() => { vi.advanceTimersByTime(1000) })
    expect(vi.mocked(notify).mock.calls[0][0]).toMatch(/überfällig/i)
    vi.mocked(notify).mockClear()

    rerender(
      <AtemschutzAlarmHost trupps={[{ ...overdue, lastPressureBar: 90, lastPressureTime: new Date(T0 + 1000).toISOString() }]}
        muted={false} active logAlarm={() => {}} logAlarmCleared={() => {}} intervalMin={5} graceSec={60} onState={() => {}} />,
    )
    expect(notify).toHaveBeenCalledTimes(1)
    const [title, opts] = vi.mocked(notify).mock.calls[0]
    expect(title).toMatch(/Alarmdruck/)
    expect(opts?.body).toContain('90 bar')
  })
})

describe('AtemschutzAlarmHost', () => {
  it('reports transitions only — clock ticks alone never reach onState', () => {
    const onState = vi.fn()
    render(host([trupp()], onState))
    expect(onState).not.toHaveBeenCalled() // silent initial state === App's initial state

    // 3 minutes of ticking well below the 5-min interval: still silent, still zero calls
    act(() => { vi.advanceTimersByTime(3 * 60_000) })
    expect(onState).not.toHaveBeenCalled()

    // crossing the interval mark (5:00) → ONE transition to tier 1
    act(() => { vi.advanceTimersByTime(2 * 60_000 + 1000) })
    expect(onState).toHaveBeenCalledTimes(1)
    const s: AtemschutzAlarmState = onState.mock.calls[0][0]
    expect(s.peak).toBe(1)
    expect(s.urgent).toMatchObject({ id: 't1', severity: 1, contactAt: T0 })

    // 30 more seconds inside tier 1: the clock advances, but no new report
    act(() => { vi.advanceTimersByTime(30_000) })
    expect(onState).toHaveBeenCalledTimes(1)
  })

  it('reports the tier-2 crossing as a second transition', () => {
    const onState = vi.fn()
    render(host([trupp()], onState))
    // straight past interval (5 min) + Nachfrist (60 s): tier 1 then tier 2, two reports
    act(() => { vi.advanceTimersByTime(5 * 60_000 + 1000) })
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(onState).toHaveBeenCalledTimes(2)
    expect(onState.mock.lastCall![0].peak).toBe(2)
  })

  it('updates the app-wide chip when tier 2 changes from contact to pressure', () => {
    const overdue = trupp({ lastContactTime: new Date(T0 - 10 * 60_000).toISOString() })
    const onState = vi.fn()
    const { rerender } = render(host([overdue], onState))
    expect(onState.mock.lastCall![0].urgent).toMatchObject({ reason: 'contact' })
    onState.mockClear()

    rerender(host([{ ...overdue, lastPressureBar: 90, lastPressureTime: new Date(T0 + 1000).toISOString() }], onState))
    expect(onState).toHaveBeenCalledTimes(1)
    expect(onState.mock.lastCall![0].urgent).toMatchObject({ reason: 'pressure', bar: 90 })
  })
})

// ⚠️ The Verlauf must not fill with the same alarm. Every mount starts with an empty severity
// map, so a Trupp who was ALREADY überfällig looked like a fresh 0 → 2 crossing and wrote another
// «Atemschutz-Alarm: … Überfällig» line — on every reload, resume-from-kill and HMR update.
describe('AtemschutzAlarmHost · the überfällig line is written once per real crossing', () => {
  const overdueTrupp = () => trupp({
    // last contact 10 minutes ago: past 5 min + 60 s, i.e. already tier 2 when the app starts
    lastContactTime: new Date(T0 - 10 * 60_000).toISOString(),
  })

  // The only tablet was off when the deadline passed: the record must still get its line. Not at once
  // – a device that just started may hold an old copy – and none where the record has one. The Trupps
  // land after the first evaluation, which is the normal case.
  it('a Trupp found overdue gets its line after a minute, unless the record has one', () => {
    const logAlarm = vi.fn()
    const el = (trupps: Trupp[], journal: TimelineEvent[] = []) => (
      <AtemschutzAlarmHost trupps={trupps} muted active logAlarm={logAlarm} logAlarmCleared={() => {}} journal={journal}
        intervalMin={5} graceSec={60} onState={() => {}} />
    )
    const turnus = overdueTrupp().lastContactTime
    const { rerender } = render(el([]))
    rerender(el([overdueTrupp()]))
    look(58)
    expect(logAlarm).not.toHaveBeenCalled()
    look(60)
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', turnus]])

    // an hour asleep is no look: it wakes on the same old copy and waits on
    cleanup()
    logAlarm.mockClear()
    render(el([overdueTrupp()]))
    look(3)
    vi.setSystemTime(Date.now() + 60 * 60_000)
    look(30)
    expect(logAlarm).not.toHaveBeenCalled()

    // open, ended (this device's copy of the Trupp is older than the Verlauf), or the Notfall's
    for (const ids of [['azal'], ['azal', 'azcl']]) {
      for (const nf of ['', '-nf']) {
        cleanup()
        logAlarm.mockClear()
        render(el([overdueTrupp()], ids.map((k) => ({ id: `${k}-t1-${turnus}${nf}`, t: '', at: new Date(T0).toISOString(), icon: 'warn', text: '', kind: 'team', subjectId: 't1' }))))
        look(90)
        expect(logAlarm).not.toHaveBeenCalled()
      }
    }
  })

  // ↶ of what ended the alarm: the deadline is overdue again and the record must not go on saying
  // it ended. The second run has rows of its own, the same on every device.
  it.each([
    ['a Funkkontakt', { lastContactTime: new Date(T0 + 7 * 60_000).toISOString() }],
    ['an Austritt', { status: 'raus', exitTime: new Date(T0 + 7 * 60_000).toISOString() }],
  ] as [string, Partial<Trupp>][])('an alarm whose end – %s – is taken back runs again as a line of its own', (_, end) => {
    const calls: unknown[][] = []
    const el = (t: Trupp) => (
      <AtemschutzAlarmHost trupps={[t]} muted active logAlarm={(...a) => { calls.push(['open', ...a]) }}
        logAlarmCleared={(id, turnus, _seen, _nf, _end, run) => { calls.push(['end', id, turnus, run]) }}
        intervalMin={5} graceSec={60} onState={() => {}} />
    )
    const turnus = new Date(T0).toISOString()
    const { rerender } = render(el(trupp()))
    const show = (t: Trupp) => { rerender(el(t)); act(() => { vi.advanceTimersByTime(1000) }) }
    act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) })
    show(trupp(end))
    show(trupp())
    show(trupp({ lastContactTime: new Date(Date.now()).toISOString() }))
    expect(calls).toEqual([
      ['open', 't1', 'ueberfaellig', turnus], ['end', 't1', turnus, undefined],
      ['open', 't1', 'ueberfaellig', turnus, false, 2], ['end', 't1', turnus, 2],
    ])
  })

  // The engine's `now` rests while nobody is inside: to a `now` from before the entry, a crew that
  // just went in is stamped in the future
  it.each([
    ['the first entry', trupp({ status: 'angemeldet', entryTime: '', lastContactTime: '' })],
    ['a re-entry', trupp({ status: 'raus', exitTime: new Date(T0).toISOString() })],
  ])('%s after a quiet stretch raises no alarm', (_, before) => {
    const wrote = vi.fn()
    const peaks: number[] = []
    const el = (t: Trupp) => (
      <AtemschutzAlarmHost trupps={[t]} muted={false} active logAlarm={wrote} logAlarmCleared={wrote}
        intervalMin={5} graceSec={60} onState={(s) => peaks.push(s.peak)} />
    )
    const { rerender } = render(el(before))
    look(10 * 60)
    const at = new Date(Date.now()).toISOString()
    rerender(el(trupp({ entryTime: at, lastContactTime: at })))
    look(3)
    expect(peaks).toEqual([])
    expect(wrote).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })

  // …and it rests while the Einsatz is closed
  it('«Wieder öffnen» does not raise the old alarm again', () => {
    const peaks: number[] = []
    const el = (t: Trupp, active: boolean) => (
      <AtemschutzAlarmHost trupps={[t]} muted active={active} logAlarm={() => {}} logAlarmCleared={() => {}}
        intervalMin={5} graceSec={60} onState={(s) => peaks.push(s.peak)} />
    )
    const { rerender } = render(el(trupp(), true))
    look(7 * 60)
    rerender(el(trupp(), false))
    look(10 * 60)
    peaks.length = 0
    const at = new Date(Date.now()).toISOString()
    rerender(el(trupp({ lastContactTime: at, contactRestartedAt: at, contactBeforeRestart: new Date(T0).toISOString() }), true))
    look(3)
    expect(peaks).toEqual([])
  })

  /** devices and the server's Verlauf, which keeps the first row of an id. A row reaches every device
   *  within a second; the board of a device changes only when the test says so. */
  const station = () => {
    let server: TimelineEvent[] = []
    const devices: (() => void)[] = []
    const device = (first: Trupp) => {
      let board = first, mine = server
      const add = (kind: 'open' | 'end', turnus: string, nf = false, run = 1) => {
        const id = alarmRowId(kind, 't1', turnus, nf, run)
        const row: TimelineEvent = { id, t: '', at: new Date(Date.now()).toISOString(), icon: 'warn', text: '', kind: 'team', subjectId: 't1' }
        if (!mine.some((r) => r.id === id)) mine = [...mine, row]
        if (!server.some((r) => r.id === id)) server = [...server, row]
      }
      const el = () => (
        <AtemschutzAlarmHost trupps={[board]} muted active journal={mine} intervalMin={5} graceSec={60} onState={() => {}}
          logAlarm={(_i, _s, turnus, nf, run) => add('open', turnus, nf, run)} logAlarmCleared={(_i, turnus, _t, nf, _e, run) => add('end', turnus, nf, run)} />
      )
      let r = render(el())
      devices.push(() => { mine = server; r.rerender(el()) })
      return {
        show: (t: Trupp) => { board = t; r.rerender(el()) },
        /** a fresh start, on the board as it is then */
        reload: (t = board) => { r.unmount(); board = t; mine = server; r = render(el()) },
      }
    }
    return {
      device,
      run: (sec: number) => { for (let i = 0; i < sec; i++) { look(1); devices.forEach((pull) => pull()) } },
      ids: () => server.map((x) => x.id.replace('-t1-', ' ').replace(new Date(T0).toISOString(), 'A')),
      open: () => [...openAlarmLines(server).values()].flat().map((l) => l.id.replace('-t1-', ' ').replace(new Date(T0).toISOString(), 'A')),
    }
  }
  const nowIso = () => new Date(Date.now()).toISOString()
  const contact = () => { const t = nowIso(); return trupp({ lastContactTime: t, readings: [{ t, bar: 300, kind: 'contact' }] }) }
  const gone = () => { const t = nowIso(); return trupp({ status: 'raus', exitTime: t, readings: [{ t, bar: 200, kind: 'exit' }] }) }

  // A Verlauf row travels faster than the board: the other tablet hears that the alarm runs again
  // while its board still shows the report that was taken back
  it.each([['a Funkkontakt', contact], ['an Austritt', gone]])('two devices, ↶ of %s: the second line gets no end before its board arrives', (_, end) => {
    const s = station()
    const one = s.device(trupp()), two = s.device(trupp())
    s.run(370)
    const ended = end()
    one.show(ended); two.show(ended)
    s.run(20)
    one.show(trupp())
    s.run(10)
    two.show(trupp())
    s.run(10)
    expect(s.ids()).toEqual(['azal A', 'azcl A', 'azal A~2'])
    const real = end()
    one.show(real); two.show(real)
    s.run(3)
    expect(s.ids()).toEqual(['azal A', 'azcl A', 'azal A~2', 'azcl A~2'])
  })

  it('…the same for «Raus» under a Notfall', () => {
    const s = station()
    const one = s.device(trupp()), two = s.device(trupp())
    s.run(370)
    const at = nowIso()
    const notfall = trupp({ notfallAt: at, readings: [{ t: at, bar: 250, kind: 'notfall' }] })
    one.show(notfall); two.show(notfall)
    s.run(5)
    const t = nowIso()
    const out = trupp({ status: 'raus', exitTime: t, readings: [...notfall.readings!, { t, bar: 200, kind: 'exit' }, { t, bar: 200, kind: 'notfallEnde' }] })
    one.show(out); two.show(out)
    s.run(20)
    one.show(notfall)
    s.run(10)
    two.show(notfall)
    s.run(10)
    expect(s.ids()).toEqual(['azal A', 'azcl A', 'azal A~2'])
  })

  // …and a report that really came late ends the line of a device that is gone, after that minute
  it.each([['a Funkkontakt', contact], ['an Austritt', gone]])('%s delivered late ends the line another device opened', (_, end) => {
    const s = station()
    const one = s.device(trupp())
    s.run(4 * 60)
    const late = end()
    s.run(3 * 60) // the line opens on the old copy
    one.reload(late)
    s.run(30)
    expect(s.open()).not.toEqual([])
    s.run(40)
    expect(s.open()).toEqual([])
  })

  it('«Raus» under a Notfall taken back: the alarm from before the Notfall runs again', () => {
    const s = station()
    const d = s.device(trupp())
    s.run(370)
    const notfall = trupp({ notfallAt: nowIso() })
    d.show(notfall)
    s.run(5)
    d.show(gone())
    s.run(5)
    d.show(notfall)
    s.run(5)
    expect(s.open()).toEqual(['azal A~2'])
  })

  it('a line without any contact to count from ends with a report, not when the time reaches its stamp', () => {
    const waiting = trupp({ status: 'angemeldet', entryTime: '', lastContactTime: '' })
    const ahead = new Date(T0 + 20 * 60_000).toISOString()
    const lost = trupp({ entryTime: ahead, lastContactTime: ahead })
    const s = station()
    const d = s.device(waiting)
    d.show(lost)
    s.run(3)
    expect(s.ids()).toEqual([`azal ${ahead}`])
    d.reload()
    s.run(20 * 60) // the stamp is reached: nobody reached the crew
    expect(s.ids()).toEqual([`azal ${ahead}`])
    d.show({ ...contact(), entryTime: ahead })
    s.run(3)
    expect(s.open()).toEqual([])
  })

  it('…also on a device that starts only after the crew was reached, or was reached and is overdue again', () => {
    const ahead = new Date(T0 + 60 * 60_000).toISOString()
    const lost = trupp({ entryTime: ahead, lastContactTime: ahead })
    const s = station()
    const d = s.device(trupp({ status: 'angemeldet', entryTime: '', lastContactTime: '' }))
    d.show(lost)
    s.run(3)
    d.show({ ...contact(), entryTime: ahead })
    d.reload()
    s.run(3)
    expect(s.open()).toEqual([])
    cleanup()
    const r = station()
    const e = r.device(trupp({ status: 'angemeldet', entryTime: '', lastContactTime: '' }))
    e.show(lost)
    r.run(3)
    const reached = { ...contact(), entryTime: ahead }
    r.run(8 * 60)
    e.show(reached) // both in one sync
    r.run(90)
    expect(r.open()).toEqual([`azal ${reached.lastContactTime}`])
  })

  it('↶ of a contact whose own alarm is open leaves that one line running, and the Austritt ends it, also after a reload', () => {
    for (const reload of [false, true]) {
      cleanup()
      vi.setSystemTime(T0)
      const s = station()
      const d = s.device(trupp())
      s.run(4 * 60)
      const b = contact()
      d.show(b)
      s.run(7 * 60)
      d.show(trupp())
      s.run(90)
      expect(s.ids()).toEqual([`azal ${b.lastContactTime}`])
      if (reload) { d.reload(); s.run(5) }
      d.show(gone())
      s.run(3)
      expect(s.open()).toEqual([])
    }
  })

  it('…the same for its Notfall line', () => {
    const s = station()
    const notfallAt = new Date(T0 + 7 * 60_000).toISOString()
    const d = s.device(trupp({ lastContactTime: new Date(T0 - 60_000).toISOString() }))
    s.run(4 * 60)
    const b = contact()
    d.show(b)
    s.run(3 * 60)
    d.show({ ...b, notfallAt })
    s.run(5 * 60)
    const line = `azal ${b.lastContactTime}-nf`
    expect(s.ids()).toEqual([line])
    d.show(trupp({ lastContactTime: new Date(T0 - 60_000).toISOString(), notfallAt }))
    s.run(90)
    expect(s.ids()).toEqual([line])
  })

  it('an Austritt taken back after a reload runs the alarm again as its second line', () => {
    const s = station()
    const d = s.device(trupp())
    s.run(7 * 60)
    d.show(gone())
    s.run(3)
    d.reload()
    s.run(3)
    d.show(trupp())
    s.run(3)
    expect(s.open()).toEqual(['azal A~2'])
  })

  // The end row can arrive before the report behind it: this device reaches the deadline on its old
  // copy, and nothing was taken back
  it('a deadline that passes while the record already holds the end is no second line', () => {
    const logAlarm = vi.fn()
    const turnus = new Date(T0).toISOString()
    const journal = ['azal', 'azcl'].map((k): TimelineEvent => ({ id: `${k}-t1-${turnus}`, t: '', at: turnus, icon: 'warn', text: '', kind: 'team', subjectId: 't1' }))
    render(
      <AtemschutzAlarmHost trupps={[trupp()]} muted active logAlarm={logAlarm} logAlarmCleared={() => {}} journal={journal}
        intervalMin={5} graceSec={60} onState={() => {}} />,
    )
    look(8 * 60)
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', turnus]]) // the row the record has: the server drops it
  })

  // …also on a device that never held the line itself: it knew the later contact, and the record the end
  it('a device that saw only the ↶ writes the same second line', () => {
    const logAlarm = vi.fn()
    const turnus = new Date(T0 - 10 * 60_000).toISOString()
    const journal = ['azal', 'azcl'].map((k): TimelineEvent => ({ id: `${k}-t1-${turnus}`, t: '', at: turnus, icon: 'warn', text: '', kind: 'team', subjectId: 't1' }))
    const el = (t: Trupp) => (
      <AtemschutzAlarmHost trupps={[t]} muted active logAlarm={logAlarm} logAlarmCleared={() => {}} journal={journal}
        intervalMin={5} graceSec={60} onState={() => {}} />
    )
    const { rerender } = render(el(trupp()))
    rerender(el(overdueTrupp()))
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', turnus, false, 2]])
  })

  // 30 bar typed for 300: the Alarmdruck hid the deadline that passed under it
  it('a deadline that passed under a mistyped Druck gets its line once the Druck is taken back', () => {
    const logAlarm = vi.fn()
    const el = (t: Trupp) => (
      <AtemschutzAlarmHost trupps={[t]} muted active logAlarm={logAlarm} logAlarmCleared={() => {}}
        intervalMin={5} graceSec={60} onState={() => {}} />
    )
    const { rerender } = render(el(trupp()))
    act(() => { vi.advanceTimersByTime(4 * 60_000) })
    const at = new Date(Date.now()).toISOString()
    rerender(el(trupp({ lastPressureBar: 30, lastPressureTime: at, lastContactTime: at })))
    act(() => { vi.advanceTimersByTime(3 * 60_000) })
    expect(logAlarm).not.toHaveBeenCalled()
    rerender(el(trupp()))
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', new Date(T0).toISOString()]])
  })

  it('a session that may not write ends no line it did not open once it may', () => {
    const logAlarm = vi.fn()
    const logAlarmCleared = vi.fn()
    const el = (t: Trupp, writes: boolean) => (
      <AtemschutzAlarmHost trupps={[t]} muted active logAlarm={writes ? logAlarm : undefined}
        logAlarmCleared={writes ? logAlarmCleared : undefined} intervalMin={5} graceSec={60} onState={() => {}} />
    )
    const { rerender } = render(el(trupp(), false))
    act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) })
    rerender(el(trupp(), true))
    act(() => { vi.advanceTimersByTime(1000) })
    rerender(el(trupp({ lastContactTime: new Date(Date.now()).toISOString() }), true))
    act(() => { vi.advanceTimersByTime(1000) })
    expect(logAlarmCleared).not.toHaveBeenCalled()
    expect(logAlarm).not.toHaveBeenCalled()
  })

  // A device that never reached the server and whose clock runs an hour ahead stamps a Funkkontakt an
  // hour into the future: the clock runs on from the report before it (lib/atemschutz · contactStamp)
  it('a contact stamped in the future does not silence the alarm, and the record names the one before it', () => {
    const seen: number[] = []
    const logAlarm = vi.fn()
    render(
      <AtemschutzAlarmHost trupps={[trupp({ lastContactTime: new Date(T0 + 60 * 60_000).toISOString() })]} muted active logAlarm={logAlarm}
        logAlarmCleared={() => {}} intervalMin={5} graceSec={60} onState={(s) => seen.push(s.peak)} />,
    )
    act(() => { vi.advanceTimersByTime(6 * 60_000 - 1000) })
    expect(seen).not.toContain(2)
    act(() => { vi.advanceTimersByTime(3000) })
    expect(seen).toContain(2)
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', new Date(T0).toISOString()]])
  })

  it('DOES log a crossing this session watched happen', () => {
    const logAlarm = vi.fn()
    const logAlarmCleared = vi.fn()
    render(
      <AtemschutzAlarmHost trupps={[trupp()]} muted active logAlarm={logAlarm} logAlarmCleared={logAlarmCleared}
        intervalMin={5} graceSec={60} onState={() => {}} />,
    )
    expect(logAlarm).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) }) // past interval + grace
    expect(logAlarm).toHaveBeenCalledTimes(1)
    expect(logAlarm.mock.calls[0][1]).toBe('ueberfaellig')
    // …and staying overdue writes nothing more
    act(() => { vi.advanceTimersByTime(10 * 60_000) })
    expect(logAlarm).toHaveBeenCalledTimes(1)
  })

  // A replay of a running Einsatz keeps the alarm on but writes nothing (the device has no Trupp
  // writer while it replays): the crossing it watched is still owed to the record once it is back.
  it('a crossing watched while the writer is held is logged once the writer comes back, same turnus', () => {
    const logAlarm = vi.fn()
    const el = (log?: typeof logAlarm) => (
      <AtemschutzAlarmHost trupps={[trupp()]} muted active logAlarm={log} logHeld={!log}
        intervalMin={5} graceSec={60} onState={() => {}} />
    )
    const { rerender } = render(el())
    act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) }) // crosses into überfällig, unwritten
    rerender(el(logAlarm))
    act(() => { vi.advanceTimersByTime(1000) })
    expect(logAlarm).toHaveBeenCalledTimes(1)
    expect(logAlarm.mock.calls[0]).toEqual(['t1', 'ueberfaellig', new Date(T0).toISOString()])
    act(() => { vi.advanceTimersByTime(5 * 60_000) })
    expect(logAlarm).toHaveBeenCalledTimes(1)
  })

  // …and the END of an alarm that a Funkkontakt from another device brings in during the replay
  // is owed the same way: written once the writer is back, never dropped
  it('an alarm ended while the writer is held is closed once the writer comes back', () => {
    const logAlarm = vi.fn()
    const logAlarmCleared = vi.fn()
    const el = (t: Trupp, writer: boolean) => (
      <AtemschutzAlarmHost trupps={[t]} muted active logAlarm={writer ? logAlarm : undefined}
        logAlarmCleared={writer ? logAlarmCleared : undefined} logHeld={!writer} intervalMin={5} graceSec={60} onState={() => {}} />
    )
    const { rerender } = render(el(trupp(), true))
    act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) })
    expect(logAlarm).toHaveBeenCalledTimes(1)
    const reached = trupp({ lastContactTime: new Date(Date.now()).toISOString() })
    rerender(el(reached, false))
    act(() => { vi.advanceTimersByTime(1000) })
    expect(logAlarmCleared).not.toHaveBeenCalled()
    rerender(el(reached, true))
    act(() => { vi.advanceTimersByTime(1000) })
    expect(logAlarmCleared).toHaveBeenCalledTimes(1)
    expect(logAlarmCleared.mock.calls[0][1]).toBe(new Date(T0).toISOString())
  })

  // A tablet without network while the crew was reached (min 8, on another device) and ran overdue
  // again: both reach it in one sync, so the tier never leaves 2 and only the turnus says it
  it('a later contact that is overdue again when it arrives ends the old line and opens its own', () => {
    const calls: unknown[][] = []
    const el = (t: Trupp, writer = true) => (
      <AtemschutzAlarmHost trupps={[t]} muted active logAlarm={writer ? (...a) => { calls.push(['open', ...a]) } : undefined}
        logAlarmCleared={writer ? (...a) => { calls.push(['end', ...a]) } : undefined} logHeld={!writer}
        intervalMin={5} graceSec={60} onState={() => {}} />
    )
    const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
    const again = trupp({ lastContactTime: iso(8), readings: [{ t: iso(8), bar: 250, kind: 'contact' }] })
    const { rerender } = render(el(trupp()))
    act(() => { vi.advanceTimersByTime(6 * 60_000) })
    act(() => { vi.advanceTimersByTime(9 * 60_000) })
    rerender(el(again))
    act(() => { vi.advanceTimersByTime(1000) })
    const both = [['open', 't1', 'ueberfaellig', iso(0)], ['end', 't1', iso(0), again], ['open', 't1', 'ueberfaellig', iso(8)]]
    expect(calls).toEqual(both)
    // ↶ of that contact goes back to an older turnus: no crossing
    rerender(el(trupp()))
    act(() => { vi.advanceTimersByTime(1000) })
    expect(calls).toEqual(both)

    // …and the same when the writer was held in between (a replay)
    cleanup()
    calls.length = 0
    vi.setSystemTime(T0)
    const r = render(el(trupp()))
    act(() => { vi.advanceTimersByTime(7 * 60_000) })
    r.rerender(el(trupp(), false))
    act(() => { vi.advanceTimersByTime(8 * 60_000) })
    r.rerender(el(again, false))
    act(() => { vi.advanceTimersByTime(1000) })
    r.rerender(el(again))
    act(() => { vi.advanceTimersByTime(1000) })
    expect(calls).toEqual(both)
  })

  // ⚠️ 03.09.: Fabich's 06:50 alarm stands twice in the record, four seconds apart, because two
  // tablets each wrote their own copy. The row is minted under an id built from the Trupp and
  // the Funkkontakt-Turnus, which is the same on every device (useTruppActions · logTruppAlarm).
  it('⚠️ hands the alarm its Funkkontakt-Turnus, so every device mints the same row', () => {
    const logAlarm = vi.fn()
    const logAlarmCleared = vi.fn()
    render(
      <AtemschutzAlarmHost trupps={[trupp()]} muted active logAlarm={logAlarm} logAlarmCleared={logAlarmCleared}
        intervalMin={5} graceSec={60} onState={() => {}} />,
    )
    act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) })
    expect(logAlarm.mock.calls[0][2]).toBe(new Date(T0).toISOString())
  })

  // ⚠️ 03.09.: seven «Überfällig» lines, not one ending. On paper a reader could not tell a crew
  // that had been reached from one that walked out from one nobody ever answered for.
  it('⚠️ closes the alarm when its cause goes away, under the SAME turnus', () => {
    const logAlarm = vi.fn()
    const logAlarmCleared = vi.fn()
    const { rerender } = render(
      <AtemschutzAlarmHost trupps={[trupp()]} muted active logAlarm={logAlarm} logAlarmCleared={logAlarmCleared}
        intervalMin={5} graceSec={60} onState={() => {}} />,
    )
    act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) })
    expect(logAlarm).toHaveBeenCalledTimes(1)
    expect(logAlarmCleared).not.toHaveBeenCalled()
    // the Funkkontakt that ends it
    const reached = trupp({ lastContactTime: new Date(T0 + 7 * 60_000).toISOString() })
    rerender(
      <AtemschutzAlarmHost trupps={[reached]} muted active logAlarm={logAlarm} logAlarmCleared={logAlarmCleared}
        intervalMin={5} graceSec={60} onState={() => {}} />,
    )
    act(() => { vi.advanceTimersByTime(1000) })
    expect(logAlarmCleared).toHaveBeenCalledTimes(1)
    expect(logAlarmCleared.mock.calls[0].slice(0, 2)).toEqual(['t1', new Date(T0).toISOString()])
  })

  it('⚠️ an Austritt closes it too — that is the case the record used to swallow', () => {
    const logAlarm = vi.fn()
    const logAlarmCleared = vi.fn()
    const { rerender } = render(
      <AtemschutzAlarmHost trupps={[trupp()]} muted active logAlarm={logAlarm} logAlarmCleared={logAlarmCleared}
        intervalMin={5} graceSec={60} onState={() => {}} />,
    )
    act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) })
    const out = trupp({ status: 'raus', exitTime: new Date(T0 + 7 * 60_000).toISOString() })
    rerender(
      <AtemschutzAlarmHost trupps={[out]} muted active logAlarm={logAlarm} logAlarmCleared={logAlarmCleared}
        intervalMin={5} graceSec={60} onState={() => {}} />,
    )
    act(() => { vi.advanceTimersByTime(1000) })
    expect(logAlarmCleared).toHaveBeenCalledTimes(1)
    // …and only once: the Trupp stays raus for the rest of the Einsatz
    act(() => { vi.advanceTimersByTime(10 * 60_000) })
    expect(logAlarmCleared).toHaveBeenCalledTimes(1)
  })

  // a longer Funkkontakt-Intervall moves the deadline past the clock: nobody reached the crew, and
  // the end row must not name a report (useTruppActions · logTruppAlarmCleared · `setting`)
  it('an alarm a longer interval ends is ended by the setting, not by a report', () => {
    const logAlarm = vi.fn()
    const logAlarmCleared = vi.fn()
    const el = (intervalMin: number) => (
      <AtemschutzAlarmHost trupps={[trupp()]} muted active logAlarm={logAlarm} logAlarmCleared={logAlarmCleared}
        intervalMin={intervalMin} graceSec={60} onState={() => {}} />
    )
    const { rerender } = render(el(5))
    act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) })
    expect(logAlarm).toHaveBeenCalledTimes(1)
    rerender(el(10))
    act(() => { vi.advanceTimersByTime(1000) })
    expect(logAlarmCleared.mock.calls).toEqual([['t1', new Date(T0).toISOString(), trupp(), false, 'setting']])
  })

  // hunt 11.12.2026, kp-front-2: this device crossed the deadline on a STALE copy — the Funkkontakt
  // was made before the alarm on another device and reaches this one only now. The end row says so.
  describe('a report made before the alarm was raised ends it as LATE', () => {
    const contact = (ms: number) => ({ t: new Date(ms).toISOString(), bar: 280, kind: 'contact' as const })
    // the opening row as the record holds it, written when this device crossed (minute 6)
    const opened: TimelineEvent = { id: `azal-t1-${new Date(T0).toISOString()}`, t: '', at: new Date(T0 + 6 * 60_000).toISOString(), icon: 'warn', text: '', kind: 'team', subjectId: 't1' }
    /** crosses at minute 6, then shows each Trupp in turn with the record `journal` */
    const run = (journal: TimelineEvent[], ...shown: Trupp[]) => {
      const logAlarmCleared = vi.fn()
      const el = (t: Trupp, rows: TimelineEvent[]) => (
        <AtemschutzAlarmHost trupps={[t]} muted active logAlarm={() => {}} logAlarmCleared={logAlarmCleared}
          journal={rows} intervalMin={5} graceSec={60} onState={() => {}} />
      )
      const { rerender } = render(el(trupp(), []))
      act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) })
      for (const t of shown) {
        rerender(el(t, journal))
        act(() => { vi.advanceTimersByTime(1000) })
      }
      return logAlarmCleared
    }

    it('⚠️ the contact at minute 4, delivered with a later one, ends the alarm as late', () => {
      const late = trupp({ lastContactTime: new Date(T0 + 5 * 60_000).toISOString(), readings: [contact(T0 + 4 * 60_000), contact(T0 + 5 * 60_000)] })
      expect(run([opened], late).mock.calls).toEqual([['t1', new Date(T0).toISOString(), late, false, contact(T0 + 4 * 60_000)]])
    })

    it('a contact made after the opening row ends it as before', () => {
      const fresh = trupp({ lastContactTime: new Date(T0 + 6 * 60_000 + 3000).toISOString(), readings: [contact(T0 + 6 * 60_000 + 3000)] })
      expect(run([opened], fresh).mock.calls).toEqual([['t1', new Date(T0).toISOString(), fresh]])
    })

    // Sol r3 S2: a Druckmeldung at the Alarmdruck keeps tier 2, so it never ended the line
    it('an Alarmdruck reading from minute 4 keeps the line open, and the Austritt after the opening ends it as before', () => {
      const p = new Date(T0 + 4 * 60_000).toISOString()
      const low = trupp({ lastContactTime: p, lastPressureTime: p, lastPressureBar: 50, readings: [{ t: p, bar: 50, kind: 'alarm' }] })
      const exit = new Date(T0 + 7 * 60_000).toISOString()
      const out = { ...low, status: 'raus' as const, exitTime: exit, readings: [...low.readings ?? [], { t: exit, bar: 40, kind: 'exit' as const }] }
      expect(run([opened], low, out).mock.calls).toEqual([['t1', new Date(T0).toISOString(), out]])
    })

    it('a line this session opened is judged by its own crossing, before its row reaches the record', () => {
      const late = trupp({ lastContactTime: new Date(T0 + 4 * 60_000).toISOString(), readings: [contact(T0 + 4 * 60_000)] })
      expect(run([], late).mock.calls).toEqual([['t1', new Date(T0).toISOString(), late, false, contact(T0 + 4 * 60_000)]])
    })

    // Sol r4 S1: the report that ENDED the line is judged and named – here the Funkkontakt, not the
    // later Druckmeldung that came in with it; live and after a reload alike
    const batch = trupp({ lastContactTime: new Date(T0 + 7 * 60_000).toISOString(),
      readings: [contact(T0 + 4 * 60_000), { t: new Date(T0 + 7 * 60_000).toISOString(), bar: 250, kind: 'pressure' }] })
    it('a Funkkontakt from minute 4 and a Druckmeldung from minute 7 synced in together: the Funkkontakt, late', () => {
      expect(run([opened], batch).mock.calls).toEqual([['t1', new Date(T0).toISOString(), batch, false, contact(T0 + 4 * 60_000)]])
    })

    // Sol r5 S1: an 80-bar Druck stood at the Alarmdruck (100) until the Rückzug lowered the line (50)
    it('a Druck at the Alarmdruck, then a Rückzug, both before the alarm: the Rückzug ended it', () => {
      const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
      const rz = { t: at(5), bar: 80, kind: 'rueckzug' as const }
      const t = trupp({ status: 'rueckzug', lastContactTime: at(5), lastPressureTime: at(4), lastPressureBar: 80,
        readings: [{ t: at(4), bar: 80, kind: 'alarm' }, rz] })
      expect(run([opened], t).mock.calls).toEqual([['t1', new Date(T0).toISOString(), t, false, rz]])
    })

    // CodeRabbit on #984: the cylinder read at the PA upgrade is the bar the later reports stand on
    it('a Trupp upgraded to Atemschutz before its contact: the contact at minute 4 ends it, late', () => {
      const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
      const t = trupp({ lastContactTime: at(4), readings: [{ t: at(0), bar: 0, kind: 'entry' }, { t: at(1), bar: 300, kind: 'paOn' }, contact(T0 + 4 * 60_000)] })
      expect(run([opened], t).mock.calls).toEqual([['t1', new Date(T0).toISOString(), t, false, contact(T0 + 4 * 60_000)]])
    })

    // CodeRabbit on #984: a Rückzug of the LAST deployment does not lower this one's line
    it('a Rückzug before a re-entry: an 80-bar Druck in this run still stands at the Alarmdruck', () => {
      const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
      const low = trupp({ lastContactTime: at(4), lastPressureTime: at(4), lastPressureBar: 80,
        readings: [{ t: at(-20), bar: 300, kind: 'entry' }, { t: at(-12), bar: 120, kind: 'rueckzug' }, { t: at(-10), bar: 110, kind: 'exit' },
          { t: at(0), bar: 300, kind: 'entry' }, { t: at(4), bar: 80, kind: 'pressure' }] })
      const out = { ...low, status: 'raus' as const, exitTime: at(7), readings: [...low.readings ?? [], { t: at(7), bar: 70, kind: 'exit' as const }] }
      expect(run([opened], low, out).mock.calls).toEqual([['t1', new Date(T0).toISOString(), out]])
    })

    // CodeRabbit on #984: a Notfall holds the plain line at tier 2 – no report under it ended it
    it('a contact made under a Notfall does not end the plain line as late', () => {
      const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
      const t = trupp({ status: 'raus', exitTime: at(7), lastContactTime: at(4),
        readings: [{ t: at(3), bar: 200, kind: 'notfall' }, contact(T0 + 4 * 60_000), { t: at(7), bar: 180, kind: 'exit' }, { t: at(8), bar: 180, kind: 'notfallEnde' }] })
      expect(run([opened], t).mock.calls).toEqual([['t1', new Date(T0).toISOString(), t]])
    })

    it('…and the same when the line is recovered from the record after a reload', () => {
      vi.setSystemTime(T0 + 8 * 60_000)
      const logAlarmCleared = vi.fn()
      render(<AtemschutzAlarmHost trupps={[batch]} muted active logAlarm={() => {}} logAlarmCleared={logAlarmCleared}
        journal={[opened]} intervalMin={5} graceSec={60} onState={() => {}} />)
      look(65) // it waits: the report could have been taken back on the device that opened the line
      expect(logAlarmCleared).toHaveBeenCalledTimes(1)
      expect(logAlarmCleared.mock.calls[0][4]).toEqual(contact(T0 + 4 * 60_000))
    })
  })

  it('closes nothing it never opened — a Trupp that simply comes out writes no alarm row', () => {
    const logAlarm = vi.fn()
    const logAlarmCleared = vi.fn()
    const { rerender } = render(
      <AtemschutzAlarmHost trupps={[trupp()]} muted active logAlarm={logAlarm} logAlarmCleared={logAlarmCleared}
        intervalMin={5} graceSec={60} onState={() => {}} />,
    )
    act(() => { vi.advanceTimersByTime(60_000) })
    const out = trupp({ status: 'raus', exitTime: new Date(T0 + 60_000).toISOString() })
    rerender(
      <AtemschutzAlarmHost trupps={[out]} muted active logAlarm={logAlarm} logAlarmCleared={logAlarmCleared}
        intervalMin={5} graceSec={60} onState={() => {}} />,
    )
    act(() => { vi.advanceTimersByTime(1000) })
    expect(logAlarm).not.toHaveBeenCalled()
    expect(logAlarmCleared).not.toHaveBeenCalled()
  })

  it('does not write passive visitors alarm crossings into the shared demo journal', () => {
    const demo = vi.spyOn(deploymentConfig, 'isDemoMode').mockReturnValue(true)
    const logAlarm = vi.fn()
    const logAlarmCleared = vi.fn()
    render(
      <AtemschutzAlarmHost trupps={[trupp()]} muted active logAlarm={logAlarm} logAlarmCleared={logAlarmCleared}
        intervalMin={5} graceSec={60} onState={() => {}} />,
    )
    act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) })
    expect(logAlarm).not.toHaveBeenCalled()
    demo.mockRestore()
  })
})

// ⚠️ A Notfall holds the tier at 2, so the contact deadline passing under it was never a crossing,
// and no device wrote its «Überfällig» line (full sweep 05.12.2026). The engine now follows the
// contact clock beneath the Notfall and writes that line as an alarm of its OWN (`notfall` = true →
// the `-nf` row ids, useTruppActions · logTruppAlarm), so it never touches the lines above.
describe('AtemschutzAlarmHost · the contact deadline under a Notfall writes its own line', () => {
  const iso = (ms: number) => new Date(ms).toISOString()
  /** `log`: this session writes, is held (a replay), or has no writer at all (a viewer) */
  type Show = { log?: 'write' | 'held' | 'none'; intervalMin?: number; active?: boolean }
  const setup = (first: Trupp, opts: Show = {}) => {
    const logAlarm = vi.fn()
    const logAlarmCleared = vi.fn()
    const el = (t: Trupp, { log = 'write', intervalMin = 5, active = true }: Show) => (
      <AtemschutzAlarmHost trupps={[t]} muted active={active} logAlarm={log === 'write' ? logAlarm : undefined}
        logAlarmCleared={log === 'write' ? logAlarmCleared : undefined} logHeld={log === 'held'}
        intervalMin={intervalMin} graceSec={60} onState={() => {}} />
    )
    const r = render(el(first, opts))
    const show = (t: Trupp, o: Show = {}) => { r.rerender(el(t, o)); act(() => { vi.advanceTimersByTime(1000) }) }
    const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
    return { logAlarm, logAlarmCleared, show, wait }
  }
  const PAST = 6 * 60_000 + 2000 // interval + grace, and a little
  const held = { log: 'held' } as const

  it('opens once when the deadline passes during the Notfall, and ends with the Funkkontakt', () => {
    const notfallAt = iso(T0 + 60_000)
    const { logAlarm, logAlarmCleared, show, wait } = setup(trupp({ notfallAt }))
    wait(2 * 60_000)
    expect(logAlarm).not.toHaveBeenCalled()
    wait(5 * 60_000)
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', iso(T0), true]])
    // «Notfall beendet» with the contact still overdue: the same alarm runs on, nothing written
    show(trupp())
    wait(5 * 60_000)
    expect(logAlarm).toHaveBeenCalledTimes(1)
    expect(logAlarmCleared).not.toHaveBeenCalled()
    const reached = trupp({ lastContactTime: iso(Date.now()) })
    show(reached)
    expect(logAlarmCleared.mock.calls).toEqual([['t1', iso(T0), reached, true]])
  })

  it('an Austritt ends it', () => {
    const notfallAt = iso(T0 + 60_000)
    const { logAlarm, logAlarmCleared, show, wait } = setup(trupp({ notfallAt }))
    wait(PAST)
    expect(logAlarm).toHaveBeenCalledTimes(1)
    // «Raus» ends the Notfall in the same act (setTruppStatus · endsNotfall)
    show(trupp({ status: 'raus', exitTime: iso(Date.now()) }))
    expect(logAlarmCleared).toHaveBeenCalledTimes(1)
    expect(logAlarmCleared.mock.calls[0][1]).toBe(iso(T0))
    expect(logAlarmCleared.mock.calls[0][3]).toBe(true)
    wait(10 * 60_000)
    expect(logAlarmCleared).toHaveBeenCalledTimes(1)
  })

  it('leaves the alarm open before the Notfall exactly as it is, beside its own line', () => {
    const { logAlarm, logAlarmCleared, show, wait } = setup(trupp())
    wait(PAST) // main's alarm A
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', iso(T0)]])
    const notfallAt = iso(Date.now())
    show(trupp({ notfallAt }))
    const b = iso(Date.now())
    show(trupp({ notfallAt, lastContactTime: b })) // Funkkontakt B: A stays open under the Notfall, as on main
    expect(logAlarmCleared).not.toHaveBeenCalled()
    wait(PAST) // B passes under the Notfall
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', iso(T0)], ['t1', 'ueberfaellig', b, true]])
    show(trupp({ lastContactTime: b })) // «Notfall beendet», B still overdue
    expect(logAlarmCleared).not.toHaveBeenCalled()
    const reached = trupp({ lastContactTime: iso(Date.now()) })
    show(reached)
    expect(logAlarmCleared.mock.calls).toEqual([['t1', iso(T0), reached], ['t1', b, reached, true]])
  })

  it('a deadline that passed BEFORE the Notfall is not its line, also on a device that slept through it', () => {
    const { logAlarm, show } = setup(trupp())
    show(trupp(), { active: false }) // the tab sleeps: no evaluation at the deadline (T0 + 6:00)
    act(() => { vi.advanceTimersByTime(7 * 60_000) })
    show(trupp({ notfallAt: iso(T0 + 6 * 60_000 + 30_000) })) // it wakes with a Notfall raised after it
    expect(logAlarm).not.toHaveBeenCalled()
  })

  it('a crossing seen during a replay is written once the writer is back, while still overdue', () => {
    const notfallAt = iso(T0 + 60_000)
    const { logAlarm, show, wait } = setup(trupp({ notfallAt }), held)
    wait(PAST)
    expect(logAlarm).not.toHaveBeenCalled()
    show(trupp({ notfallAt }))
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', iso(T0), true]])
  })

  it('a plain crossing owed by a replay is written under a Notfall raised meanwhile, as outside a replay', () => {
    const { logAlarm, show, wait } = setup(trupp(), held)
    wait(PAST)
    const notfallAt = iso(Date.now())
    show(trupp({ notfallAt }), held)
    show(trupp({ notfallAt }))
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', iso(T0)]])
    wait(60_000)
    expect(logAlarm).toHaveBeenCalledTimes(1)
  })

  it('a later contact that is overdue again when it arrives under the Notfall opens a line of its own', () => {
    const notfallAt = iso(T0 + 60_000)
    const { logAlarm, logAlarmCleared, show, wait } = setup(trupp({ notfallAt }))
    wait(15 * 60_000)
    const c = iso(T0 + 8 * 60_000)
    show(trupp({ notfallAt, lastContactTime: c }))
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', iso(T0), true], ['t1', 'ueberfaellig', c, true]])
    expect(logAlarmCleared.mock.calls.map((a) => a[1])).toEqual([iso(T0)])
  })

  it('…and owes nothing once a Funkkontakt came in during the replay', () => {
    const notfallAt = iso(T0 + 60_000)
    const { logAlarm, logAlarmCleared, show, wait } = setup(trupp({ notfallAt }), held)
    wait(PAST)
    show(trupp({ notfallAt, lastContactTime: iso(Date.now()) }), held)
    show(trupp({ notfallAt, lastContactTime: iso(Date.now() - 1000) }))
    expect(logAlarm).not.toHaveBeenCalled()
    expect(logAlarmCleared).not.toHaveBeenCalled()
  })

  it('a session without a writer opens nothing, so it never ends a line nobody wrote', () => {
    const notfallAt = iso(T0 + 60_000)
    const { logAlarm, logAlarmCleared, show, wait } = setup(trupp({ notfallAt }), { log: 'none' })
    wait(PAST)
    show(trupp({ notfallAt })) // it takes the writer over
    show(trupp({ notfallAt, lastContactTime: iso(Date.now()) }))
    expect(logAlarm).not.toHaveBeenCalled()
    expect(logAlarmCleared).not.toHaveBeenCalled()
  })

  it('an end held by a replay is credited to what ended it, not to a later report', () => {
    const notfallAt = iso(T0 + 60_000)
    const { logAlarm, logAlarmCleared, show, wait } = setup(trupp({ notfallAt }))
    wait(PAST) // the line for T0
    const c = iso(Date.now())
    const contact = { t: c, bar: 250, kind: 'contact' as const }
    const reached = trupp({ notfallAt, lastContactTime: c, readings: [contact] })
    show(reached, held) // the replay: Funkkontakt C ends it, held
    wait(60_000)
    const p = iso(Date.now()) // …and a Druckmeldung after it, still in the replay
    show(trupp({ notfallAt, lastContactTime: p, lastPressureTime: p, lastPressureBar: 200, readings: [contact, { t: p, bar: 200, kind: 'pressure' }] }), held)
    expect(logAlarmCleared).not.toHaveBeenCalled()
    show(trupp({ notfallAt, lastContactTime: p, lastPressureTime: p, lastPressureBar: 200, readings: [contact, { t: p, bar: 200, kind: 'pressure' }] }))
    expect(logAlarmCleared.mock.calls).toEqual([['t1', iso(T0), reached, true]])
    expect(logAlarm).toHaveBeenCalledTimes(1)
  })

  it('an end held by a replay is written before the next line, when the new turnus is overdue again', () => {
    const notfallAt = iso(T0 + 60_000)
    const { logAlarm, logAlarmCleared, show, wait } = setup(trupp({ notfallAt }))
    wait(PAST) // the line for T0
    const c = iso(Date.now())
    show(trupp({ notfallAt, lastContactTime: c }), held) // Funkkontakt C ends it, held
    wait(PAST) // C passes under the Notfall, still in the replay
    show(trupp({ notfallAt, lastContactTime: c }))
    expect(logAlarmCleared.mock.calls.map((c) => c[1])).toEqual([iso(T0)])
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', iso(T0), true], ['t1', 'ueberfaellig', c, true]])
    expect(logAlarmCleared.mock.invocationCallOrder[0]).toBeLessThan(logAlarm.mock.invocationCallOrder[1])
  })

  it('↶ of a Funkkontakt (an older turnus) keeps it open', () => {
    const notfallAt = iso(T0 + 60_000)
    const { logAlarm, logAlarmCleared, show, wait } = setup(trupp({ notfallAt }))
    const b = iso(Date.now())
    show(trupp({ notfallAt, lastContactTime: b }))
    wait(PAST) // the line for B
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', b, true]])
    show(trupp({ notfallAt })) // ↶ takes B back: the turnus is T0 again, overdue all along
    expect(logAlarmCleared).not.toHaveBeenCalled()
    expect(logAlarm).toHaveBeenCalledTimes(1)
    const reached = trupp({ notfallAt, lastContactTime: iso(Date.now()) })
    show(reached)
    expect(logAlarmCleared.mock.calls).toEqual([['t1', b, reached, true]])
  })

  it('a Druckmeldung at the Alarmdruck ends it, also on a Trupp whose contact stamp is a legacy empty one', () => {
    const notfallAt = iso(T0 + 60_000)
    const { logAlarm, logAlarmCleared, show, wait } = setup(trupp({ notfallAt, lastContactTime: '' }))
    wait(PAST) // the clock counts from the entry
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', '', true]])
    const p = iso(Date.now())
    const low = trupp({ notfallAt, lastContactTime: p, lastPressureTime: p, lastPressureBar: 90 }) // tier 2 stays: pressure
    show(low)
    expect(logAlarmCleared.mock.calls).toEqual([['t1', '', low, true]])
  })

  it('a longer interval that ends it is named as the setting, not as a report', () => {
    const notfallAt = iso(T0 + 60_000)
    const { logAlarm, logAlarmCleared, show, wait } = setup(trupp({ notfallAt }))
    wait(PAST)
    expect(logAlarm).toHaveBeenCalledTimes(1)
    show(trupp({ notfallAt }), { intervalMin: 10 })
    expect(logAlarmCleared.mock.calls).toEqual([['t1', iso(T0), trupp({ notfallAt }), true, 'setting']])
  })

  it('an Alarmdruck still hides «Überfällig» (owner, 05.12.2026)', () => {
    const { logAlarm, wait } = setup(trupp({ notfallAt: iso(T0 + 60_000), lastPressureBar: 90 }))
    wait(PAST)
    expect(logAlarm).not.toHaveBeenCalled()
  })

  it('a deadline that had already passed when this session met the Trupp is the plain line\'s if it passed before the Notfall', () => {
    const contact = iso(T0 - 10 * 60_000)
    const before = setup(trupp({ notfallAt: iso(T0), lastContactTime: contact }))
    look(90)
    expect(before.logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', contact]])
    cleanup()
    const under = setup(trupp({ notfallAt: iso(T0 - 9 * 60_000), lastContactTime: contact }))
    look(90)
    expect(under.logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', contact, true]])
  })

  it('writes nothing when the alarm open before the Notfall is the same turnus', () => {
    const { logAlarm, show, wait } = setup(trupp())
    wait(PAST) // main's alarm for T0
    const notfallAt = iso(Date.now())
    show(trupp({ notfallAt }), { intervalMin: 10 }) // a longer interval: the clock drops below its deadline…
    wait(5 * 60_000) // …and the later deadline passes under the Notfall, same turnus
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', iso(T0)]])
  })

  // Sol r3: joined overdue, Notfall, Funkkontakt B, ↶ B — the turnus is A again, whose deadline
  // passed BEFORE the Notfall: not its line
  it('↶ back to a deadline that passed before the Notfall writes nothing', () => {
    const { logAlarm, show } = setup(trupp({ lastContactTime: iso(T0 - 10 * 60_000) }))
    const notfallAt = iso(Date.now())
    show(trupp({ lastContactTime: iso(T0 - 10 * 60_000), notfallAt }))
    show(trupp({ lastContactTime: iso(Date.now()), notfallAt }))
    show(trupp({ lastContactTime: iso(T0 - 10 * 60_000), notfallAt }))
    expect(logAlarm).not.toHaveBeenCalled()
  })
})

// ⚠️ After a reload or a remount the engine had forgotten which lines it opened, and their end was
// never written (#960 review S4/S6). The record knows them: an opening row without its end row.
describe('AtemschutzAlarmHost · the open lines are recovered from the Verlauf', () => {
  const iso = (ms: number) => new Date(ms).toISOString()
  const row = (id: string): TimelineEvent => ({ id, t: '', at: iso(T0), icon: 'warn', text: '', kind: 'team', subjectId: 't1' })
  type Show = { log?: 'write' | 'held'; intervalMin?: number }
  const setup = (first: Trupp, journal: TimelineEvent[], opts: Show = {}) => {
    const logAlarm = vi.fn()
    const logAlarmCleared = vi.fn()
    const el = (t: Trupp, rows: TimelineEvent[], { log = 'write', intervalMin = 5 }: Show) => (
      <AtemschutzAlarmHost trupps={[t]} muted active logAlarm={log === 'write' ? logAlarm : undefined}
        logAlarmCleared={log === 'write' ? logAlarmCleared : undefined} logHeld={log === 'held'} journal={rows}
        intervalMin={intervalMin} graceSec={60} onState={() => {}} />
    )
    const r = render(el(first, journal, opts))
    act(() => { vi.advanceTimersByTime(1000) })
    const show = (t: Trupp, rows = journal, o: Show = {}) => { r.rerender(el(t, rows, o)); act(() => { vi.advanceTimersByTime(1000) }) }
    return { logAlarm, logAlarmCleared, show }
  }
  // the Trupp ran overdue on contact T0 before the reload
  const overdue = (over: Partial<Trupp> = {}) => trupp({ lastContactTime: iso(T0 - 10 * 60_000), ...over })
  const turnus = iso(T0 - 10 * 60_000)

  it('ends the line the record holds open for the turnus the clock still runs from', () => {
    const { logAlarm, logAlarmCleared, show } = setup(overdue(), [row(`azal-t1-${turnus}`)])
    expect(logAlarm).not.toHaveBeenCalled()
    expect(logAlarmCleared).not.toHaveBeenCalled()
    const reached = trupp({ lastContactTime: iso(Date.now()) })
    show(reached)
    expect(logAlarmCleared.mock.calls).toEqual([['t1', turnus, reached]])
    // …once: the end row is still on its way into the Verlauf
    show(reached)
    expect(logAlarmCleared).toHaveBeenCalledTimes(1)
  })

  it('ends a line of an EARLIER turnus at once — a later report reset the clock while nobody watched', () => {
    const reached = trupp()
    const { logAlarmCleared } = setup(reached, [row(`azal-t1-${turnus}`), row(`azal-t1-${turnus}-nf`)])
    expect(logAlarmCleared.mock.calls).toEqual([['t1', turnus, reached], ['t1', turnus, reached, true]])
  })

  it('the Notfall line too, by its own rules', () => {
    const notfallAt = iso(T0 - 5 * 60_000)
    const { logAlarmCleared, show } = setup(overdue({ notfallAt }), [row(`azal-t1-${turnus}-nf`)])
    expect(logAlarmCleared).not.toHaveBeenCalled()
    show(overdue({ notfallAt, status: 'raus', exitTime: iso(Date.now()) }))
    expect(logAlarmCleared.mock.calls.map((c) => [c[1], c[3]])).toEqual([[turnus, true]])
  })

  it('leaves alone a line that has its end, one of a turnus this device has not heard of yet, and waits out a replay', () => {
    const later = iso(T0 + 60_000)
    const { logAlarmCleared, show } = setup(trupp(), [row(`azal-t1-${turnus}`), row(`azcl-t1-${turnus}`), row(`azal-t1-${later}`)])
    expect(logAlarmCleared).not.toHaveBeenCalled()
    const held = setup(trupp(), [row(`azal-t1-${turnus}`)], { log: 'held' })
    expect(held.logAlarmCleared).not.toHaveBeenCalled()
    held.show(trupp())
    expect(held.logAlarmCleared.mock.calls).toEqual([['t1', turnus, trupp()]])
    show(trupp())
    expect(logAlarmCleared).not.toHaveBeenCalled()
  })

  // Sol r1 S1: another device's clock ran a second ahead and its row arrived before this device's
  // own tick reached the deadline — taken over then, it would end at once as «Einstellung geändert».
  // Wiring Sol r1 S1: the same for a row written under a SHORTER interval this device has not heard
  // of yet — its own longer one would end a running alarm.
  it('takes over a line of the current turnus only once the deadline passed here too', () => {
    const at = (ms: number) => ({ ...row(`azal-t1-${iso(T0)}`), at: iso(ms) })
    const early = setup(trupp(), [at(T0 + 6 * 60_000)])
    early.show(trupp(), [at(T0 + 6 * 60_000)], { log: 'write' })
    expect(early.logAlarmCleared).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(6 * 60_000) }) // the deadline passes here: the alarm runs on
    expect(early.logAlarmCleared).not.toHaveBeenCalled()
    const reached = trupp({ lastContactTime: iso(Date.now()) })
    early.show(reached, [at(T0 + 6 * 60_000)])
    expect(early.logAlarmCleared.mock.calls).toEqual([['t1', iso(T0), reached]])
    // …and a row written minutes before the deadline as it stands HERE (device A went to 5 min,
    // this device still counts 10): the alarm still runs, nothing ends it
    cleanup()
    vi.setSystemTime(T0 + 7 * 60_000)
    const stale = setup(trupp(), [at(T0 + 6 * 60_000)], { intervalMin: 10 })
    stale.show(trupp(), [at(T0 + 6 * 60_000)], { intervalMin: 10 })
    expect(stale.logAlarmCleared).not.toHaveBeenCalled()
    stale.show(trupp(), [at(T0 + 6 * 60_000)]) // the 5 min arrive: the same alarm, still running
    expect(stale.logAlarmCleared).not.toHaveBeenCalled()
  })

  // Sol r1 S5: a Funkkontakt ended it, a Druckmeldung came after, then the reload
  it('credits a line of an earlier turnus to the first report after it, not the latest one', () => {
    const contact = { t: iso(T0 - 2 * 60_000), bar: 250, kind: 'contact' as const }
    const pressure = { t: iso(T0), bar: 200, kind: 'pressure' as const }
    // the line opened at its deadline, before the contact (one made before it would end it as late)
    const opened = { ...row(`azal-t1-${turnus}`), at: iso(T0 - 4 * 60_000) }
    const { logAlarmCleared } = setup(trupp({ readings: [contact, pressure] }), [opened])
    expect(logAlarmCleared.mock.calls).toEqual([['t1', turnus, trupp({ readings: [contact] })]])
  })

  // Sol r1 S7: the end row of a line taken over here arrives from another device
  it('lets a taken-over line go once another device wrote its end', () => {
    const open = row(`azal-t1-${turnus}`)
    const { logAlarmCleared, show } = setup(overdue(), [open])
    show(overdue(), [open, row(`azcl-t1-${turnus}`)])
    show(trupp({ lastContactTime: iso(Date.now()) }), [open, row(`azcl-t1-${turnus}`)])
    expect(logAlarmCleared).not.toHaveBeenCalled()
  })

  // Sol r2 S5: the reopen restarted the clock of that very turnus, a Funkkontakt came after, then the
  // reload — the restart ended it
  it('credits a line of an earlier turnus to the reopen that replaced it', () => {
    const r = iso(T0 - 60_000)
    const t = trupp({ contactRestartedAt: r, contactBeforeRestart: turnus })
    const { logAlarmCleared } = setup(t, [row(`azal-t1-${turnus}`)])
    expect(logAlarmCleared.mock.calls).toEqual([['t1', turnus, { ...t, lastContactTime: r }]])
  })

  // Sol r2 S2: a line taken over from another device never stops the Notfall line this device saw
  // cross (and owes after its replay)
  it('a taken-over plain line does not stop the Notfall line this device owes', () => {
    const notfallAt = iso(T0 + 60_000)
    const { logAlarm, show } = setup(trupp({ notfallAt }), [], { log: 'held' })
    act(() => { vi.advanceTimersByTime(6 * 60_000) }) // the deadline passes under the Notfall, held
    show(trupp({ notfallAt }), [row(`azal-t1-${iso(T0)}`)], { log: 'held' }) // another device's plain row
    show(trupp({ notfallAt }), [row(`azal-t1-${iso(T0)}`)])
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', iso(T0), true]])
  })

  // Sol r3 S2: another device's opening row arrives on the tick this device crosses itself — the
  // line is this session's own then, and it still stops a Notfall line of the same turnus
  it('a line this device opens on the tick it takes it over is its own', () => {
    const open = { ...row(`azal-t1-${iso(T0)}`), at: iso(T0 + 6 * 60_000) }
    const { logAlarm, show } = setup(trupp(), [])
    act(() => { vi.advanceTimersByTime(6 * 60_000 - 2000) }) // a second before the deadline
    show(trupp(), [open]) // the row arrives, and the next tick reaches the deadline here too
    act(() => { vi.advanceTimersByTime(2000) })
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', iso(T0)]])
    const notfallAt = iso(Date.now())
    show(trupp({ notfallAt }), [open], { intervalMin: 10 }) // a longer interval under the Notfall…
    act(() => { vi.advanceTimersByTime(5 * 60_000) }) // …and its later deadline passes, same turnus
    expect(logAlarm.mock.calls).toEqual([['t1', 'ueberfaellig', iso(T0)]])
  })

  // wiring Sol r2 S1: this device still counts 10 min, another device wrote the 5 min alarm; a
  // Notfall comes, then a Funkkontakt. Main keeps the plain alarm open under the Notfall — so does
  // the recovered line, until the tier leaves 2.
  it('holds a line of an earlier turnus while the Trupp is still in alarm, and ends it by main\'s rules', () => {
    vi.setSystemTime(T0 + 7 * 60_000)
    const open = [row(`azal-t1-${iso(T0)}`)]
    const { logAlarm, logAlarmCleared, show } = setup(trupp(), open, { intervalMin: 10 })
    const notfallAt = iso(Date.now())
    show(trupp({ notfallAt }), open, { intervalMin: 10 })
    const reached = iso(Date.now())
    show(trupp({ notfallAt, lastContactTime: reached }), open, { intervalMin: 10 })
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(logAlarmCleared).not.toHaveBeenCalled()
    const over = trupp({ lastContactTime: reached, readings: [{ t: iso(Date.now()), bar: 300, kind: 'notfallEnde' }] })
    show(over, open, { intervalMin: 10 })
    show(over, open, { intervalMin: 10 })
    expect(logAlarmCleared.mock.calls).toEqual([['t1', iso(T0), over]])
    expect(logAlarm).not.toHaveBeenCalled()
  })

  // Sol r3 S1: the same during a replay – the Funkkontakt and the end of the Notfall both come
  // before the writer is back; the end is main's own, off the Trupp as it stands then
  it('holds it during a replay too, and the owed end is credited as main credits its own', () => {
    vi.setSystemTime(T0 + 7 * 60_000)
    const open = [row(`azal-t1-${iso(T0)}`)]
    const held: Show = { log: 'held', intervalMin: 10 }
    const { logAlarmCleared, show } = setup(trupp(), open, held)
    const notfallAt = iso(Date.now())
    show(trupp({ notfallAt }), open, held)
    const contact = { t: iso(Date.now()), bar: 250, kind: 'contact' as const }
    show(trupp({ notfallAt, lastContactTime: contact.t, readings: [contact] }), open, held)
    const over = trupp({ lastContactTime: contact.t, readings: [contact, { t: iso(Date.now()), bar: 250, kind: 'notfallEnde' }] })
    show(over, open, held)
    show(over, open, { intervalMin: 10 })
    expect(logAlarmCleared.mock.calls).toEqual([['t1', iso(T0), over]])
  })

  // …but a plain line of a LATER turnus is a crossing since: the tier left 2 in between, and the
  // earlier line is over even though the Trupp is overdue again — whether that row came with the
  // reload or after the earlier line was held (Sol r1 S1)
  it('ends a line of an earlier turnus at once when the record holds a later plain line', () => {
    const t = overdue()
    const earlier = iso(T0 - 20 * 60_000)
    const both = [row(`azal-t1-${earlier}`), row(`azal-t1-${turnus}`)]
    const { logAlarmCleared } = setup(t, both)
    expect(logAlarmCleared.mock.calls).toEqual([['t1', earlier, t]])
    cleanup()
    const late = setup(t, [row(`azal-t1-${earlier}`)])
    expect(late.logAlarmCleared).not.toHaveBeenCalled()
    late.show(t, both)
    expect(late.logAlarmCleared.mock.calls).toEqual([['t1', earlier, t]])
    // …and the later line is the session's alarm then, ended by its Funkkontakt
    late.show(t, both)
    const reached = trupp({ lastContactTime: iso(Date.now()) })
    late.show(reached, both)
    expect(late.logAlarmCleared.mock.calls).toEqual([['t1', earlier, t], ['t1', turnus, reached]])
  })

  // Sol r2 S1: the held line is A; B's row arrives late and stands BEFORE A in the Verlauf; the
  // Trupp is still in its Notfall on contact C. A is over (B crossed since), B is held.
  it('a later earlier-turnus line that arrives first in the Verlauf is held, the superseded one ends', () => {
    const a = iso(T0 - 20 * 60_000)
    const t = trupp({ notfallAt: iso(T0 - 5 * 60_000) })
    const { logAlarmCleared, show } = setup(t, [row(`azal-t1-${a}`)])
    expect(logAlarmCleared).not.toHaveBeenCalled()
    const both = [row(`azal-t1-${turnus}`), row(`azal-t1-${a}`)]
    show(t, both)
    show(t, both)
    expect(logAlarmCleared.mock.calls).toEqual([['t1', a, t]])
    const over = trupp({ readings: [{ t: iso(Date.now()), bar: 300, kind: 'notfallEnde' }] })
    show(over, both)
    expect(logAlarmCleared.mock.calls).toEqual([['t1', a, t], ['t1', turnus, over]])
  })
})

// Sol r1 S6: a longer interval ended the alarm during a replay, and a Funkkontakt came before the
// writer was back — the deferred end still names the setting
it('an alarm a setting ended during a replay keeps that cause until its end is written', () => {
  const logAlarmCleared = vi.fn()
  const el = (t: Trupp, intervalMin: number, writer: boolean) => (
    <AtemschutzAlarmHost trupps={[t]} muted active logAlarm={() => {}} logAlarmCleared={writer ? logAlarmCleared : undefined}
      logHeld={!writer} intervalMin={intervalMin} graceSec={60} onState={() => {}} />
  )
  const { rerender } = render(el(trupp(), 5, true))
  act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) })
  rerender(el(trupp(), 10, false))
  act(() => { vi.advanceTimersByTime(1000) })
  const reached = trupp({ lastContactTime: new Date(Date.now()).toISOString() })
  rerender(el(reached, 10, true))
  act(() => { vi.advanceTimersByTime(1000) })
  expect(logAlarmCleared.mock.calls).toEqual([['t1', new Date(T0).toISOString(), reached, false, 'setting']])
})

// Sol r2 S6: a Notfall raised during the replay lifts the tier, not the contact deadline
it('a setting end held by a replay survives a Notfall raised meanwhile', () => {
  const logAlarmCleared = vi.fn()
  const el = (t: Trupp, intervalMin: number, writer: boolean) => (
    <AtemschutzAlarmHost trupps={[t]} muted active logAlarm={() => {}} logAlarmCleared={writer ? logAlarmCleared : undefined}
      logHeld={!writer} intervalMin={intervalMin} graceSec={60} onState={() => {}} />
  )
  const { rerender } = render(el(trupp(), 5, true))
  act(() => { vi.advanceTimersByTime(6 * 60_000 + 2000) })
  rerender(el(trupp(), 10, false))
  act(() => { vi.advanceTimersByTime(1000) })
  const notfallAt = new Date(Date.now()).toISOString()
  rerender(el(trupp({ notfallAt }), 10, false))
  act(() => { vi.advanceTimersByTime(1000) })
  const reached = trupp({ lastContactTime: new Date(Date.now()).toISOString() })
  rerender(el(reached, 10, true))
  act(() => { vi.advanceTimersByTime(1000) })
  expect(logAlarmCleared.mock.calls).toEqual([['t1', new Date(T0).toISOString(), reached, false, 'setting']])
})
