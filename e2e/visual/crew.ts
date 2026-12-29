// The member's part («Meine Seite», docs/crew.md) on a canned station and a stand-in phone: nobody
// has to be on the roster, no sender has to run, and the same state gives the same pixels.
import type { Page } from '@playwright/test'
import type { CrewEvent, CrewMessage, CrewStatus, Me, ServerAlarm, Availability, HomeArea } from '../../src/crew/api'
import { installCrewPhone, type StandIn } from '../../src/crew/standIn'
import type { CrewPhoneAlarm } from '../../src/lib/native/crewPhone'
import { SHOT } from './harness'

const at = (min: number) => new Date(SHOT + min * 60_000).toISOString()
const DAY = 24 * 60

export const CREW_PLACE: [number, number] = [8.1012, 47.1523]
/** around the place, about 2 km wide, with the dents of a real boundary */
const HOME: HomeArea = {
  version: 'v1',
  area: { type: 'Polygon', coordinates: [[
    [-13, 4], [-9, 9], [-4, 7], [0, 10], [4, 8], [5, 3], [11, 2], [13, -3], [8, -6], [3, -5], [0, -9], [-6, -8], [-7, -3], [-12, -2], [-13, 4],
  ].map(([x, y]) => [CREW_PLACE[0] + x / 1000, CREW_PLACE[1] + y / 1500])] },
}

const OUR_STATUS: CrewStatus = { available: true, source: 'location', since: at(-300), until: null, absences: [] }

const event = (n: number, days: number, title: string, more: Partial<CrewEvent> = {}): CrewEvent => ({
  uid: `e${n}`, title, start: at(days * DAY + 25), end: at(days * DAY + 145), all_day: false, place: 'Magazin', text: '', cancelled: false, note: null, attachments: [], ...more,
})
const message = (n: number, title: string, more: Partial<CrewMessage> = {}): CrewMessage => ({
  id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`, title, text: '', author: 'Keller Nora', mine: false,
  created_at: at(-n * 300 - 40), choices: [], answer_until: null, read: true, my_choice: null, ...more,
})

export const crewAlarm = (more: Partial<ServerAlarm> = {}): ServerAlarm => ({
  id: 'demo-1', rev: 10, kind: 'alarm', title: 'Brand mittel – Wohnhaus', address: 'Lindenweg 14, Musterdorf', text: 'Rauch aus dem Dachstock, Personen im Haus',
  lat: CREW_PLACE[1], lng: CREW_PLACE[0], groups: ['Alarmgruppe 1'], dispatched_at: at(-1), closed_at: null, my_answer: null,
  counts: { coming: 9, not_coming: 2, open: 11 }, coming: null, alarm_groups: null, next_group: null, ...more,
})
/** what an officer's phone gets beside the names */
export const FOR_OFFICERS: Pick<ServerAlarm, 'alarm_groups' | 'next_group'> = {
  alarm_groups: [
    { key: 'g1', name: 'Alarmgruppe 1', short: 'AG 1', available: 14, total: 22, alarmed: true },
    { key: 'g2', name: 'Alarmgruppe 2', short: 'AG 2', available: 9, total: 21, alarmed: false },
    { key: 'g3', name: 'Alarmgruppe 3', short: 'AG 3', available: 12, total: 17, alarmed: false },
  ],
  next_group: 'g2',
}
export const onPhone = (a: ServerAlarm): CrewPhoneAlarm => ({
  id: a.id, rev: a.rev, kind: a.kind, title: a.title, address: a.address, text: a.text, group: a.groups[0] ?? '', lat: a.lat, lng: a.lng, received_at: a.dispatched_at, rang: true,
})

export const crewMe = (more: Partial<Me> = {}): Me => ({
  person: { id: '00000000-0000-4000-8000-000000000001', name: 'Brunner Luca' },
  groups: [{ key: 'g1', name: 'Alarmgruppe 1', short: 'AG 1', kind: 'alarm' }],
  officer: false, rings: true, has_calendar: false, home_area_version: HOME.version, alarms_open: [], status: OUR_STATUS,
  devices: [{ id: 'stand-in-phone', platform: 'android', app_version: '0.14.0', checks: { notifications: true, loud: true, battery: true, location: true }, registered: true, rings: true, muted: false, last_seen_at: at(-2) }],
  next_events: [
    event(1, 1, 'Übung Atemschutz'),
    event(2, 9, 'Fahrschule', { note: 'Du fährst das TLF um 20:15', text: 'Treffpunkt vor der Halle. Führerausweis mitnehmen.', attachments: ['Route.pdf'] }),
    event(3, 16, 'Kaderübung', { cancelled: true }),
  ],
  messages: [
    message(1, 'Hauptstrasse gesperrt', { text: 'Bis Freitag. Umleitung über die Dorfstrasse, auch für das TLF.', read: false }),
    message(2, 'Kurs Maschinist', { text: 'Nimmst du teil? Der Kurs dauert zwei Tage.', choices: ['Ja', 'Nein'], answer_until: at(5 * DAY) }),
  ],
  ...more,
})

const AVAILABILITY: Availability = {
  groups: [{ key: 'g1', name: 'Alarmgruppe 1', short: 'AG 1', available: 14, away: 6, unknown: 2 }, { key: 'g2', name: 'Alarmgruppe 2', short: 'AG 2', available: 9, away: 11, unknown: 1 }],
  people: null,
}

export interface CrewStation { me?: Me; alarms?: ServerAlarm[]; phone?: StandIn | null; theme?: 'day' | 'night'
  /** the station does not answer: the page shows what it kept – nothing, on a first visit */
  offline?: boolean; signedOut?: boolean }

/** Answers every /api/crew request; the list returned holds each request nobody planned. */
export async function openCrew(page: Page, path: string, { me = crewMe(), alarms = [], phone = {}, theme = 'night', offline, signedOut }: CrewStation = {}): Promise<string[]> {
  const unplanned: string[] = []
  let session = !signedOut
  const reads: Record<string, unknown> = {
    '/me': me, '/alarms': alarms, '/home-area': HOME, '/availability': AVAILABILITY, '/events': me.next_events, '/messages': me.messages,
    '/messages/groups': [{ key: 'g1', name: 'Alarmgruppe 1', short: 'AG 1', kind: 'alarm', people: 22 }, { key: 'g2', name: 'Alarmgruppe 2', short: 'AG 2', kind: 'alarm', people: 21 }],
  }
  await page.route('**/api/crew/**', (route) => {
    const req = route.request()
    const what = new URL(req.url()).pathname.replace('/api/crew', '')
    if (offline) return route.abort('internetdisconnected')
    if (req.method() === 'POST' && what === '/session') { session = true; return route.fulfill({ status: 204 }) }
    if (!session) return route.fulfill({ status: 401, json: { detail: 'no' } })
    const alarm = alarms.find((a) => what === `/alarms/${a.id}/answer`)
    if (req.method() === 'PUT' && alarm) { Object.assign(alarm, { my_answer: req.postDataJSON().answer }); return route.fulfill({ json: alarm }) }
    if (req.method() === 'PUT' && what === '/status') { Object.assign(me.status, req.postDataJSON()); return route.fulfill({ json: me.status }) }
    if (req.method() === 'POST' && what.endsWith('/test')) return route.fulfill({ status: 202, json: { in_seconds: 10 } })
    if (req.method() === 'GET' && what in reads) return route.fulfill({ json: reads[what] })
    unplanned.push(`${req.method()} ${what}`)
    return route.fulfill({ status: 503, json: { detail: 'not planned' } })
  })
  // the station's own config with the module on; the rest of it stays
  await page.route('**/api/config', async (route) => {
    const own = await route.fetch().then((r) => r.json()).catch(() => ({}))
    return route.fulfill({ json: { ...own, crew: { enabled: true } } })
  })
  if (phone) await page.addInitScript(installCrewPhone, phone)
  await page.addInitScript((prefs) => { document.cookie = `kp-front-prefs=${encodeURIComponent(prefs)}; path=/` }, JSON.stringify({ theme }))
  await page.goto(path)
  return unplanned
}
