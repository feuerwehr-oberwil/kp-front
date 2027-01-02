// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appConfig } from '../config/appConfig'
import { ApiError } from '../lib/api'
import { fetchMonitor, type MonitorAlarm, type MonitorData, type MonitorVehicle } from '../lib/monitor'
import { MONITOR_STALE_MS } from '../lib/useMonitor'
import MonitorApp from './MonitorApp'

vi.mock('../lib/monitor', async () => ({ ...await vi.importActual<object>('../lib/monitor'), fetchMonitor: vi.fn() }))
vi.mock('./MonitorMap', () => ({ default: () => <div data-testid="map" />, PlacesMap: ({ places, live }: { places: { n: number }[]; live: { label: string; state: string | null }[] }) => <div data-testid="places">{[...places.map((p) => p.n), ...live.map((v) => `${v.label}:${v.state}`)].join(' ')}</div> }))

const C = appConfig.copy.monitor
const NOW = new Date('2026-12-28T03:14:00')
/** While nothing runs, the wall is dark at `NOW`. */
const DAY = new Date('2026-12-28T10:00:00')
const alarm = (over: Partial<MonitorAlarm> = {}): MonitorAlarm => ({
  id: 'a', title: 'Brand mittel', address: 'Lindenweg 14, Musterdorf', text: 'Meldung: Rauch\nAusrückeordnung: 1. TLF → 2. Hubretter',
  lat: 47.5, lng: 7.5, alarmed_at: new Date(NOW.getTime() - 120_000).toISOString(), is_exercise: false, coming: 9, not_coming: 2,
  categories: [], route: null, vehicles: [], hydrants: [], ...over,
})
const answer = (over: Partial<MonitorData> = {}): MonitorData => ({
  alarms: [], positions: [], events: [], news: [], feed: { source: 'System X', ok: true, last_success: NOW.toISOString() }, alarm_path: null, ready: null, embed: null, weather: null, map_key: null, ...over,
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
    await show(answer({ alarms: [alarm(), alarm({ id: 'b', title: 'Übung', is_exercise: true })] }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Lindenweg 14 Musterdorf')
    expect(screen.getByText('Brand mittel')).toBeTruthy()
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['1TLF', '2Hubretter'])
    expect(screen.getByText(C.coming).parentElement?.textContent).toBe(`9${C.coming}`)
    expect(screen.getByText(C.others)).toBeTruthy()
  })

  it('shows three open Einsätze as a list with a map: who is there, who goes, or that nobody is known', async () => {
    const at = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString()
    await show(answer({ alarms: [
      alarm({ id: 'c', alarmed_at: at(1), title: 'Wasser', address: 'Hallenrain 20, Musterdorf', text: null }),
      alarm({ id: 'b', alarmed_at: at(9), address: 'Dorfplatz 1, Musterdorf' }),
      alarm({ id: 'a', alarmed_at: at(20), vehicles: [{ label: 'Pio', state: 'on_scene', at: at(5) }], lat: null, lng: null }),
      alarm({ id: 'x', title: 'Probealarm', is_exercise: true }),
    ], positions: [{ label: 'Pio', lng: 7.5, lat: 47.5, at: at(0) }, { label: 'TraWa', lng: 7.51, lat: 47.5, at: at(0) }] }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('3 offene Einsätze')
    const rows = [...screen.getAllByRole('list')[0].children].map((li) => li.textContent)
    expect(rows).toEqual([
      '1Lindenweg 1402:54 · Brand mittel · RauchPio vor Ort',
      '2Dorfplatz 103:05 · Brand mittel · RauchAusrückenTLF, Hubretter',
      '3Hallenrain 2003:13 · Wasseroffen',
    ])
    expect(screen.getByTestId('places').textContent).toBe('2 3 Pio:on_scene TraWa:null')
    expect(screen.getByText('Probealarm')).toBeTruthy()
  })

  it('gives two alarms half of the screen each, and names the Übung', async () => {
    await show(answer({ alarms: [alarm(), alarm({ id: 'b', title: 'Ölspur', text: 'Fahrbahn rutschig', coming: 4, categories: [{ name: 'Führungsunterstützung', short: 'FU', count: 1 }] }), alarm({ id: 'c', title: 'Wasser', is_exercise: true })] }))
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Brand mittel', 'Ölspur'])
    expect(screen.getAllByText(C.coming).map((e) => e.parentElement?.textContent)).toEqual([`9${C.coming}`, `4${C.coming}`])
    expect(screen.getByText('Fahrbahn rutschig')).toBeTruthy()
    expect(screen.getByText('FU')).toBeTruthy()
    expect(screen.getByText('Wasser')).toBeTruthy()
  })

  it('counts the categories, a missing one too, and names the way', async () => {
    await show(answer({ alarms: [alarm({
      categories: [{ name: 'Atemschutz', short: 'AS', count: 4 }, { name: 'Maschinist', short: null, count: 0 }],
      route: { line: [[7.5, 47.5], [7.51, 47.51]] },
    })] }))
    expect(screen.getByText('Maschinist').parentElement?.textContent).toBe('0Maschinist')
    expect(screen.getByText(C.routeSource)).toBeTruthy()
  })

  it('is dark whatever the device prefers', async () => {
    document.documentElement.dataset.theme = 'day'
    await show(answer())
    expect(document.documentElement.dataset.theme).toBe('night')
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
    vi.setSystemTime(DAY)
    const event = (title: string) => ({ title, place: null, start: new Date('2026-12-30T19:30:00').toISOString(), end: null, all_day: false })
    await show(answer({
      news: [{ title: 'Strassensperrung', text: 'Hohlegasse zu', at: NOW.toISOString() }], events: [event('Übung 1'), event('Übung 2'), event('Übung 3')],
    }))
    expect(screen.getByText('Hohlegasse zu')).toBeTruthy()
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([C.news, C.events])
    expect(screen.queryByText('Übung 3')).toBeNull()
  })

  it('shows one Mitteilung at a time and goes on by itself', async () => {
    vi.setSystemTime(DAY)
    const news = ['Strassensperrung', 'Hubretter in Reparatur'].map((title) => ({ title, text: null, at: NOW.toISOString() }))
    await show(answer({ news }))
    const first = news.find((n) => screen.queryByText(n.title))
    expect(news.filter((n) => screen.queryByText(n.title))).toHaveLength(1)
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    expect(news.find((n) => screen.queryByText(n.title))).not.toBe(first)
    expect(news.filter((n) => screen.queryByText(n.title))).toHaveLength(1)
  })

  it('says where each vehicle is once the first one has left', async () => {
    const vehicle = (label: string, state: MonitorVehicle['state'], at: string | null = null): MonitorVehicle => ({ label, state, at })
    await show(answer({ alarms: [alarm({ vehicles: [vehicle('TLF', 'on_scene', '2026-12-28T03:13:00'), vehicle('Pio', 'station'), vehicle('TraWa', null)] })] }))
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['1TLFvor Ort 03:13', '2Hubretterkeine Angabe', 'Pioim Magazin', 'TraWakeine Angabe'])
  })

  it('shows no old number of people when the alerting system stops answering during an alarm', async () => {
    const feed = { source: 'System X', ok: false, last_success: new Date('2026-12-28T03:05:00').toISOString() }
    for (const alarms of [[alarm()], [alarm(), alarm({ id: 'b' })]]) {
      await show(answer({ alarms, feed }))
      expect(screen.getByRole('alert').textContent).toBe(`Antworten seit 03:05 nicht aktuell${'Keine Verbindung zu System X'} · ${C.pathDownHint}`)
      expect(screen.queryByText(C.coming)).toBeNull()
      expect(screen.getAllByText(C.answersUnknown)).toHaveLength(alarms.length)
      cleanup()
    }
  })

  it('is dark at night with the ready numbers, and full again for a warning', async () => {
    const ready = { ready: 46, total: 78, groups: [{ label: 'Rot', color: null, ready: 11, total: 29 }] }
    const events = [{ title: 'Übung', place: null, start: new Date('2026-12-30T19:30:00').toISOString(), end: null, all_day: false }]
    await show(answer({ ready, events }))
    expect(screen.queryByText('Übung')).toBeNull()
    expect(screen.getByText('Rot')).toBeTruthy()
    cleanup()
    await show(answer({ ready, events, alarm_path: { state: 'down', reason: null } }))
    expect(screen.getByText('Übung')).toBeTruthy()
  })

  it('warns when alarms may not get through, and is silent when they do', async () => {
    await show(answer({ alarm_path: { state: 'down', reason: 'Kein Modem empfängt.' } }))
    expect(screen.getByRole('alert').textContent).toBe(`${C.pathDown}Kein Modem empfängt. · ${C.pathDownHint}`)
    cleanup()
    await show(answer({ alarm_path: { state: 'unknown', reason: null } }))
    expect(screen.getByRole('alert').textContent).toBe(C.pathUnknown)
    cleanup()
    await show(answer({ alarm_path: { state: 'ok', reason: null } }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows the page of the station while nothing runs, and gives its place to a warning', async () => {
    vi.setSystemTime(DAY)
    const frame = () => document.querySelector('iframe')?.getAttribute('src')
    const embed = 'https://weather.example/'
    await show(answer({ embed }))
    expect(frame()).toBe(embed)
    cleanup()
    await show(answer({ embed, alarm_path: { state: 'degraded', reason: null } }))
    expect(frame()).toBeUndefined()
    cleanup()
    await show(answer({ embed, alarms: [alarm()] }))
    expect(frame()).toBeUndefined()
  })

  it('shows the weather, marks strong gusts, and leaves out a rain of nothing', async () => {
    vi.setSystemTime(DAY)
    const hour = { at: new Date('2026-12-28T06:00:00').toISOString(), temp: -0.3, rain: 0, gust: 48.6, wind_dir: 250, code: 3, is_day: false }
    await show(answer({ weather: {
      now: { temp: 6.2, wind: 2.7, gust: 7.2, wind_dir: 203, code: 3, is_day: false }, hours: [hour],
      days: [{ day: '2026-12-29', high: 9.3, low: 1.9, rain: 10.8, gust: 32.4, code: 61 }], gusts: [],
    } }))
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Mo 060°–49', 'Di9°2°11 mmBöen 32'])
    expect(screen.getByText('49').className).toContain('strong')
    expect(screen.getByText('11 mm').className).toContain('wet')
  })

  it('counts who is ready while nothing runs, and shows no old numbers', async () => {
    const ready = { ready: 46, total: 78, groups: [{ label: 'Rot (2)', color: 'red' as const, ready: 11, total: 29 }, { label: 'TgP (9)', color: null, ready: 0, total: 0 }] }
    await show(answer({ ready }))
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Rot (2)11/29', 'TgP (9)0/0'])
    expect(screen.getByText('46').parentElement?.textContent).toBe('46 von 78 einsatzbereit')
    cleanup()
    await show(answer({ ready, feed: { source: 'System X', ok: false, last_success: null } }))
    expect(screen.queryByText('Rot (2)')).toBeNull()
    cleanup()
    await show(answer({ ready, alarms: [alarm()] }))
    expect(screen.queryByText('Rot (2)')).toBeNull()
  })

  it('gives the wall back 12 hours after an alarm nobody closed, and names it', async () => {
    const old = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString()
    await show(answer({ alarms: [alarm({ title: 'Vergessen', alarmed_at: old(13) })] }))
    expect(screen.getByRole('status').textContent).toBe('Noch offen in KP Front: Vergessen')
    cleanup()
    await show(answer({ alarms: [alarm({ title: 'Läuft', alarmed_at: old(11) }), alarm({ id: 'b', title: 'Vergessen', alarmed_at: old(300) })] }))
    expect(screen.getByText('Läuft')).toBeTruthy()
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
    expect(screen.queryByText(C.notEnrolledHint)).toBeNull()
    expect(screen.getByText('03:14')).toBeTruthy()
  })
})
