// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appConfig } from '../config/appConfig'
import { ApiError } from '../lib/api'
import { fetchMonitor, type MonitorAlarm, type MonitorData } from '../lib/monitor'
import { MONITOR_STALE_MS } from '../lib/useMonitor'
import MonitorApp from './MonitorApp'

vi.mock('../lib/monitor', async () => ({ ...await vi.importActual<object>('../lib/monitor'), fetchMonitor: vi.fn() }))
vi.mock('./MonitorMap', () => ({ default: () => <div data-testid="map" /> }))

const C = appConfig.copy.monitor
const NOW = new Date('2026-12-28T03:14:00')
const alarm = (over: Partial<MonitorAlarm> = {}): MonitorAlarm => ({
  id: 'a', title: 'Brand mittel', address: 'Lindenweg 14, Musterdorf', text: 'Meldung: Rauch\nAusrückeordnung: 1. TLF → 2. Hubretter',
  lat: 47.5, lng: 7.5, alarmed_at: new Date(NOW.getTime() - 120_000).toISOString(), is_exercise: false, coming: 9, not_coming: 2,
  categories: [], route: null, ...over,
})
const answer = (over: Partial<MonitorData> = {}): MonitorData => ({
  alarms: [], events: [], news: [], feed: { source: 'System X', ok: true, last_success: NOW.toISOString() }, map_key: null, ...over,
})
const show = async (data: MonitorData) => {
  vi.mocked(fetchMonitor).mockResolvedValue(data)
  render(<MonitorApp />)
  await act(() => vi.advanceTimersByTimeAsync(0))
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.mocked(fetchMonitor).mockReset() })

describe('the wall monitor', () => {
  it('shows the alarm, the marching order and how many are coming', async () => {
    await show(answer({ alarms: [alarm(), alarm({ id: 'b', title: 'Ölspur', address: null })] }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Brand mittel')
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['1TLF', '2Hubretter'])
    expect(screen.getByText(C.coming).parentElement?.textContent).toBe(`9${C.coming}`)
    expect(screen.getByText('Ölspur')).toBeTruthy()
  })

  it('counts the categories, a missing one too, and names the way', async () => {
    await show(answer({ alarms: [alarm({
      categories: [{ name: 'Atemschutz', count: 4 }, { name: 'Maschinist', count: 0 }],
      route: { line: [[7.5, 47.5], [7.51, 47.51]] },
    })] }))
    expect(screen.getByText('Maschinist').parentElement?.textContent).toBe('Maschinist0')
    expect(screen.getByText(C.routeSource)).toBeTruthy()
  })

  it('says «no answers yet» instead of a zero', async () => {
    await show(answer({ alarms: [alarm({ coming: null, not_coming: null })] }))
    expect(screen.getByText(C.noAnswers)).toBeTruthy()
    expect(screen.queryByText(C.coming)).toBeNull()
  })

  it('waits with the clock and the Termine, and says when the alerting system is gone', async () => {
    const start = new Date('2026-12-29T19:30:00').toISOString()
    await show(answer({ events: [{ title: 'Übung Atemschutz', place: 'Magazin', start, end: null, all_day: false }], feed: { source: 'System X', ok: false, last_success: null } }))
    expect(screen.getByText('Übung Atemschutz').parentElement?.textContent).toContain(`${C.tomorrow}, 19:30 · Magazin`)
    expect(screen.getByRole('status').textContent).toBe('Keine Verbindung zu System X')
  })

  it('shows the Mitteilungen above two Termine', async () => {
    const event = (title: string) => ({ title, place: null, start: new Date('2026-12-30T19:30:00').toISOString(), end: null, all_day: false })
    await show(answer({
      news: [{ title: 'Strassensperrung', text: 'Hohlegasse zu', at: NOW.toISOString() }], events: [event('Übung 1'), event('Übung 2'), event('Übung 3')],
    }))
    expect(screen.getByText('Hohlegasse zu')).toBeTruthy()
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([C.news, C.events])
    expect(screen.queryByText('Übung 3')).toBeNull()
  })

  it('gives the wall back 12 hours after an alarm nobody closed, and names it', async () => {
    const old = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString()
    await show(answer({ alarms: [alarm({ title: 'Vergessen', alarmed_at: old(13) })] }))
    expect(screen.getByRole('status').textContent).toBe('Noch offen in KP Front: Vergessen')
    cleanup()
    await show(answer({ alarms: [alarm({ title: 'Läuft', alarmed_at: old(11) }), alarm({ id: 'b', title: 'Vergessen', alarmed_at: old(300) })] }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Läuft')
    expect(screen.queryByText('Vergessen')).toBeNull()
  })

  it('keeps the alarm up when the server is gone, and says the screen is not current', async () => {
    await show(answer({ alarms: [alarm()] }))
    vi.mocked(fetchMonitor).mockRejectedValue(new ApiError(0, 'offline'))
    await act(() => vi.advanceTimersByTimeAsync(MONITOR_STALE_MS + 2_000))
    expect(screen.getByRole('alert').textContent).toContain('03:14')
    expect(screen.getByText('Brand mittel')).toBeTruthy()
  })

  it('tells a device that is not set up what to do, and recovers by itself', async () => {
    vi.mocked(fetchMonitor).mockRejectedValueOnce(new ApiError(401, 'nein')).mockResolvedValue(answer())
    render(<MonitorApp />)
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByText(C.notEnrolledHint)).toBeTruthy()
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    expect(screen.getByRole('status').textContent).toBe(C.idle)
  })
})
