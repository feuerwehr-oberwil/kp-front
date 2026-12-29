import { describe, expect, it } from 'vitest'
import { newsPages, readAlarmText, openPlaces, routeBounds, vehicleLines, waitingCard, type MonitorAlarm, type MonitorData, type MonitorVehicle } from './monitor'

it('frames the way together with the place', () => {
  expect(routeBounds([[7.5, 47.5], [7.6, 47.4]], [7.7, 47.6])).toEqual([7.5, 47.4, 7.7, 47.6])
})

it('puts a long Mitteilung on several pages and loses no word', () => {
  const long = Array.from({ length: 200 }, (_, i) => `Wort${i}`).join(' ')
  const pages = newsPages([{ title: 'A', text: 'Kurz', at: '' }, { title: 'B', text: long, at: '' }, { title: 'C', text: null, at: '' }])
  expect(pages.map((p) => p.item)).toEqual([0, 1, 1, 1, 1, 2])
  expect(pages.filter((p) => p.item === 1).map((p) => p.text).join(' ')).toBe(long)
  expect(newsPages([{ title: 'A', text: Array(30).fill('Zeile').join('\n'), at: '' }]).length).toBeGreaterThan(1)
})

describe('readAlarmText', () => {
  it('takes the marching order apart from the message', () => {
    expect(readAlarmText('Meldung: Rauch aus Dachstock\nAusrückeordnung: 1. TLF → 2. Hubretter → 3. PIO'))
      .toEqual({ lines: ['Meldung: Rauch aus Dachstock'], order: ['TLF', 'Hubretter', 'PIO'] })
  })
  it('reads an order of one vehicle only behind its own word', () => {
    expect(readAlarmText('Ausrückeordnung: 1. PIO')).toEqual({ lines: [], order: ['PIO'] })
  })
  it('leaves every other text as it is and drops an empty message', () => {
    expect(readAlarmText('Meldung: -\nZufahrt A → B\n\nSeite 1. OG')).toEqual({ lines: ['Zufahrt A → B', 'Seite 1. OG'], order: [] })
    expect(readAlarmText(null)).toEqual({ lines: [], order: [] })
  })
})

describe('vehicleLines', () => {
  const v = (label: string, state: MonitorVehicle['state'] = null): MonitorVehicle => ({ label, state, at: null })
  const shown = (order: string[], vehicles: MonitorVehicle[]) => vehicleLines(order, vehicles).lines.map((l) => [l.place, l.label, l.vehicle?.state])

  it('shows the order alone until the first vehicle has left', () => {
    expect(shown(['TLF', 'PIO'], [v('Pio', 'station'), v('TLF'), v('MoWa', 'station')])).toEqual([[1, 'TLF', null], [2, 'Pio', 'station']])
  })
  it('then adds the others below, and the order keeps its places', () => {
    expect(shown(['TLF', 'Hubretter'], [v('Pio', 'left'), v('TLF')])).toEqual([[1, 'TLF', null], [2, 'Hubretter', undefined], [null, 'Pio', 'left']])
  })
})

describe('openPlaces', () => {
  const T = Date.parse('2026-12-29T18:00:00Z')
  const at = (min: number) => new Date(T + min * 60_000).toISOString()
  const alarm = (id: number, vehicles: MonitorVehicle[] = [], is_exercise = false) =>
    ({ id: String(id), alarmed_at: at(id), is_exercise, vehicles, text: 'Ausrückeordnung: 1. PIO → 2. TLF', lat: 47.5, lng: 7.5 }) as MonitorAlarm

  it('is a list from three Einsätze of one kind on, the oldest first', () => {
    expect(openPlaces([alarm(2), alarm(1), alarm(9, [], true)])).toBeNull()
    expect(openPlaces([alarm(3), alarm(2), alarm(1), alarm(9, [], true)])?.places.map((p) => [p.n, p.alarm.id])).toEqual([[1, '1'], [2, '2'], [3, '3']])
  })
  it('puts a vehicle where it was reported last, and only there', () => {
    const pio = (state: MonitorVehicle['state'], min: number): MonitorVehicle => ({ label: 'Pio', state, at: at(min) })
    const tlf: MonitorVehicle = { label: 'TLF', state: 'station', at: null }
    const { places } = openPlaces([alarm(3), alarm(2, [pio('left', 40), tlf]), alarm(1, [pio('on_scene', 10), tlf])])!
    expect(places.map((p) => p.vehicles.map((v) => v.state))).toEqual([[], ['left'], []])
    expect(places[2].order).toEqual(['TLF']) // the Pio is out at another place
    // two reports of the same minute: one place, the newer one
    const tie = openPlaces([alarm(3), alarm(2, [pio('back', 10)]), alarm(1, [pio('left', 10)])])!.places
    expect(tie.map((p) => p.vehicles.map((v) => v.state))).toEqual([[], ['back'], []])
    expect(tie[2].order).toEqual(['PIO', 'TLF'])
  })
  it('has rows for the newest ones only', () => {
    const many = openPlaces(Array.from({ length: 20 }, (_, i) => alarm(i)))!
    expect([many.places.length, many.rows[0].n, many.rows.length]).toEqual([20, 5, 16])
    // one that is not on the map keeps its row
    const unlocated = Array.from({ length: 20 }, (_, i) => (i === 0 ? { ...alarm(0), lat: null } : alarm(i)))
    expect(openPlaces(unlocated)!.rows.map((p) => p.n).slice(0, 2)).toEqual([1, 6])
  })
})

describe('waitingCard', () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 29, h, m).getTime()
  const event = { title: 'Übung', place: null, start: new Date(at(19, 30)).toISOString(), end: null, all_day: false }
  const wind = (...gusts: number[]) => ({ gusts: gusts.map((gust, i) => ({ at: new Date(at(18 + 2 * i)).toISOString(), gust })) }) as MonitorData['weather']
  const kind = (now: number, weather: MonitorData['weather'] = null) => waitingCard({ weather, events: [event] }, now)?.kind

  it('is about a Termin from two hours before until it has begun', () => {
    expect([at(17, 29), at(17, 30), at(19, 44), at(19, 45)].map((now) => kind(now))).toEqual([undefined, 'event', 'event', undefined])
    expect(waitingCard({ weather: null, events: [{ ...event, all_day: true }] }, at(19))).toBeNull()
  })
  it('puts a storm before the Termin, with the hours of its strong gusts', () => {
    expect(waitingCard({ weather: wind(40, 62, 84, 60, 30), events: [event] }, at(18, 30))).toEqual({ kind: 'storm', gust: 84, from: at(20), to: at(26) })
    expect(kind(at(18, 30), wind(69, 69))).toBe('event')
    expect(kind(at(20, 30), wind(84, 30))).toBeUndefined() // it is over
  })
  it('is dark in the night', () => {
    expect([at(22, 59), at(23), at(29, 59), at(30)].map((now) => kind(now))).toEqual([undefined, 'night', 'night', undefined])
  })
})
