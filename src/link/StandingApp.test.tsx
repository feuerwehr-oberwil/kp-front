// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appConfig } from '../config/appConfig'
import StandingApp from './StandingApp'
import { fetchMonitor, type MonitorData } from '../lib/monitor'
import { exchangeTerminalSession } from '../lib/standingLink'

/* The two standing surfaces share one state machine but not one waiting screen: the terminal has the
 * wall monitor's, the laminated Atemschutz card breathes. */

vi.mock('../lib/standingLink', async () => {
  const actual = await vi.importActual<typeof import('../lib/standingLink')>('../lib/standingLink')
  return {
    ...actual,
    exchangeStandingToken: vi.fn(async () => ({ ok: true, resolution: { status: 'idle' } })),
    exchangeTerminalSession: vi.fn(async () => ({ ok: true, resolution: { status: 'idle' } })),
  }
})
vi.mock('../lib/monitor', async () => ({ ...await vi.importActual<object>('../lib/monitor'), fetchMonitor: vi.fn() }))
vi.mock('../monitor/MonitorMap', () => ({ default: () => null }))
// the app behind an «ok» answer, kept cheap
vi.mock('../App', () => ({ default: () => <div data-testid="the-app" /> }))
// the session behind an «ok» answer: what its probe ended with is this file's to say
const auth = vi.hoisted(() => ({ state: { user: null as null | { id: string }, loading: false, probeUnreachable: false }, mounts: 0 }))
vi.mock('../lib/auth', async () => {
  const { useEffect } = await vi.importActual<typeof import('react')>('react')
  return {
    AuthProvider: ({ children }: { children: React.ReactNode }) => { useEffect(() => { auth.mounts++ }, []); return <>{children}</> },
    useAuth: () => auth.state,
  }
})

const waitingBuild = vi.hoisted(() => ({ apply: vi.fn(async () => {}) }))
vi.mock('../lib/swUpdate', () => ({
  applyUpdateNow: waitingBuild.apply,
  onUpdateAvailable: (cb: (available: boolean) => void) => { cb(true); return () => {} },
}))

const nothing: MonitorData = { alarms: [], positions: [], events: [], news: [], feed: null, alarm_path: null, ready: null, embed: null, weather: null, map_key: null }
beforeEach(() => { vi.mocked(fetchMonitor).mockResolvedValue(nothing) })
afterEach(cleanup)

const C = appConfig.copy.standingLink

describe('the standing waiting screen', () => {
  it('gives the enrolled terminal the wall monitor’s screen, its name and its own sentence', async () => {
    vi.mocked(fetchMonitor).mockResolvedValue({ ...nothing, events: [{ title: 'Übung Atemschutz', place: null, start: new Date().toISOString(), end: null, all_day: true }] })
    render(<StandingApp token={null} />)
    expect(await screen.findByText(new RegExp(C.terminalKicker))).toBeTruthy()
    expect(screen.queryByText(C.idleTitle)).toBeNull()
    expect(screen.getByText('Übung Atemschutz')).toBeTruthy()
    expect(screen.getByText(C.idleHintTerminal)).toBeTruthy()
    expect(document.querySelector('.sl-ring')).toBeNull()
  })

  it('warns on the terminal when alarms may not get through, and then promises nothing', async () => {
    vi.mocked(fetchMonitor).mockResolvedValue({ ...nothing, alarm_path: { state: 'down', reason: null } })
    render(<StandingApp token={null} />)
    expect((await screen.findByRole('alert')).textContent).toContain(appConfig.copy.monitor.pathDown)
    expect(screen.queryByText(C.idleHintTerminal)).toBeNull()
  })

  it('asks for the Einsatz at once when an alarm comes in, and shows the alarm until there is one', async () => {
    vi.mocked(fetchMonitor).mockResolvedValue({ ...nothing, alarms: [{
      id: 'a', title: 'Brand mittel', address: null, text: null, lat: null, lng: null, alarmed_at: new Date().toISOString(),
      is_exercise: false, coming: null, not_coming: null, categories: [], route: null, vehicles: [], hydrants: [],
    }] })
    vi.mocked(exchangeTerminalSession).mockClear()
    render(<StandingApp token={null} />)
    expect(await screen.findByRole('heading', { name: 'Brand mittel' })).toBeTruthy()
    await waitFor(() => expect(exchangeTerminalSession).toHaveBeenCalledTimes(2))
    expect(screen.queryByText(C.idleHintTerminal)).toBeNull()
  })

  it('gives the laminated Atemschutz code the breathing ring and its own sentence', async () => {
    render(<StandingApp token="s-secret" />)
    await waitFor(() => { expect(screen.getByText(C.idleTitle)).toBeTruthy() })
    expect(document.querySelector('.sl-ring')).toBeTruthy()
    // «Sobald ein Einsatz ODER EINE ÜBUNG läuft» — the QR is what gets drilled, and the
    // terminal's «geht ein Alarm ein» would be the wrong answer on the Überwachungstafel
    expect(screen.getByText(C.idleHintAs)).toBeTruthy()
  })
})

describe('a session whose probe ended without a user', () => {
  it('offers the retry and starts the exchange again — the provider probes once per mount', async () => {
    vi.mocked(exchangeTerminalSession).mockResolvedValue({ ok: true, resolution: { status: 'ok', incidentId: 'inc-1' } })
    auth.state = { user: null, loading: false, probeUnreachable: true } // /me or the config read failed
    auth.mounts = 0
    render(<StandingApp token={null} />)
    const retry = await screen.findByRole('button', { name: appConfig.copy.incidentLink.retry })
    // the count is the provider's effect, which React runs after the commit that showed the
    // button – findByRole can answer between the two
    await waitFor(() => { expect(auth.mounts).toBe(1) })
    fireEvent.click(retry)
    await waitFor(() => { expect(auth.mounts).toBe(2) }) // a new mount is a new probe
  })
})

describe('a terminal nobody operates', () => {
  const requestLock = vi.fn(async () => Object.assign(new EventTarget(), { released: false, release: async () => {} }))
  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
    waitingBuild.apply.mockClear()
    requestLock.mockClear()
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { wakeLock: { request: requestLock } }))
    vi.mocked(exchangeTerminalSession).mockResolvedValue({ ok: true, resolution: { status: 'idle' } })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('takes a waiting build and keeps the screen lit while no Einsatz runs', async () => {
    render(<StandingApp token={null} />)
    await screen.findByText(C.idleHintTerminal)
    await waitFor(() => expect(waitingBuild.apply).toHaveBeenCalledTimes(1))
    expect(requestLock).toHaveBeenCalled()
  })

  it('applies no build while it shows an Einsatz', async () => {
    vi.mocked(exchangeTerminalSession).mockResolvedValue({ ok: true, resolution: { status: 'ok', incidentId: 'inc-1' } })
    auth.state = { user: { id: 'link' }, loading: false, probeUnreachable: false }
    render(<StandingApp token={null} />)
    await screen.findByTestId('the-app')
    expect(waitingBuild.apply).not.toHaveBeenCalled()
  })

  it('leaves the phone with the Atemschutz code alone', async () => {
    render(<StandingApp token="s-secret" />)
    await screen.findByText(C.idleTitle)
    expect(waitingBuild.apply).not.toHaveBeenCalled()
    expect(requestLock).not.toHaveBeenCalled()
  })
})

it('the chosen Einsatz shows that it is opening', async () => {
  const cand = (id: string, title: string) => ({ id, title, address: null, started_at: null, is_exercise: false })
  vi.mocked(exchangeTerminalSession).mockResolvedValueOnce({ ok: true, resolution: { status: 'choose', candidates: [cand('a', 'Zimmerbrand'), cand('b', 'Ölspur')] } } as never)
    .mockReturnValueOnce(new Promise(() => {}))
  render(<StandingApp token={null} />)
  const row = await screen.findByRole('button', { name: /Ölspur/ })
  fireEvent.click(row)
  expect(row.getAttribute('aria-busy')).toBe('true')
})
