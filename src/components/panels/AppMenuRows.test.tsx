// @vitest-environment jsdom
// The app menu's rows, as home's «Einsätze ▾» sheet renders them (no card, alarms to take) —
// the in-Einsatz side is IncidentSwitcher.test.tsx.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'
import { AppMenuRows, type AppMenuAlarms } from './AppMenuRows'
import { appConfig } from '../../config/appConfig'
import type { DiveraAlarm, IncidentMeta } from '../../lib/incidents'

// the station's config as lib/lernen reads it – `{}` is a station that set nothing
const station = vi.hoisted(() => ({ cfg: {} as { identity?: { clipsUrl?: string }; crew?: { enabled: boolean } } }))
vi.mock('../../lib/deploymentConfig', async (orig) => ({
  ...(await orig<typeof import('../../lib/deploymentConfig')>()),
  getDeploymentConfig: () => station.cfg,
}))

afterEach(() => { cleanup(); station.cfg = {} })

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()
const incident = (id: string, title: string, extra: Partial<IncidentMeta> = {}) => ({
  id, title, address: 'Musterweg 1', started_at: minutesAgo(30), status: 'offen', is_archived: false, is_exercise: false, ...extra,
}) as unknown as IncidentMeta
const alarm = (divera_id: number, title: string): DiveraAlarm => ({
  id: `al-${divera_id}`, divera_id, divera_number: null, title, text: null, address: 'Testgasse 3', lat: null, lng: null, taken_incident_id: null,
  received_at: minutesAgo(1), is_taken: false,
})

type Props = Parameters<typeof AppMenuRows>[0]
function renderHome(extra: Partial<Props> = {}) {
  return render(
    <AppMenuRows
      activeId={null}
      incidents={[]}
      isEditor
      user={{ display_name: 'Muster Anna', color: null, role: 'editor' }}
      onSwitch={() => {}}
      onHistory={() => {}}
      onCreate={() => {}}
      onHelp={() => {}}
      {...extra}
    />,
  )
}
const cs = appConfig.copy.incidentSwitcher
const ci = appConfig.copy.intake

describe('AppMenuRows · home (no card)', () => {
  it('rings the crew only for an editor, and only while the crew module is on', () => {
    const row = () => screen.queryByRole('button', { name: cs.ring })
    renderHome({ onRing: () => {} })
    expect(row()).toBeNull()
    cleanup()
    station.cfg = { crew: { enabled: true } }
    renderHome({ onRing: () => {}, isEditor: false })
    expect(row()).toBeNull()
    cleanup()
    renderHome({ onRing: () => {} })
    expect(row()).toBeTruthy()
  })

  it('says in one quiet line that nothing is open, then the doors', () => {
    renderHome({ onLogout: () => {} })
    expect(screen.getByText(cs.incidents)).toBeTruthy()
    expect(screen.getByText(cs.noOpenIncidents)).toBeTruthy()
    expect(screen.getByRole('button', { name: cs.allIncidents })).toBeTruthy()
    expect(screen.getByRole('button', { name: ci.titleNew })).toBeTruthy()
    expect(screen.getByRole('button', { name: cs.logout })).toBeTruthy()
    // nothing of the old launcher card
    expect(screen.queryByRole('button', { name: ci.manualIncident })).toBeNull()
    // and no «Einsatz verlassen»: there is no Einsatz to leave
    expect(screen.queryByRole('button', { name: /Einsatz verlassen/ })).toBeNull()
  })

  it('lists every running Einsatz — the one behind the viewer too — and not the closed ones', () => {
    const onSwitch = vi.fn()
    const behind = incident('a', 'Brand Musterhaus')
    renderHome({ incidents: [behind, incident('b', 'Ölspur'), incident('c', 'Vorbei', { is_archived: true })], onSwitch })
    expect(screen.queryByText(cs.noOpenIncidents)).toBeNull()
    expect(screen.queryByRole('button', { name: /Vorbei/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Brand Musterhaus/ }))
    expect(onSwitch).toHaveBeenCalledWith(behind)
  })

  it('locks every row while an Einsatz opens', () => {
    renderHome({ incidents: [incident('a', 'Brand Musterhaus'), incident('b', 'Ölspur')], opening: 'a' })
    expect((screen.getByRole('button', { name: /Brand Musterhaus/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: /Ölspur/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('offers «Einsatz eröffnen» to an editor only', () => {
    renderHome({ isEditor: false })
    expect(screen.queryByRole('button', { name: ci.titleNew })).toBeNull()
  })

  // round 2b: the one sheet is «Einstellungen» again, and so is its one row
  it('draws ONE «Einstellungen» row when handed the door, and no second device row', () => {
    const onDevice = vi.fn()
    renderHome({ onDevice })
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.settings.sheetTitle }))
    expect(onDevice).toHaveBeenCalledTimes(1)
    expect(screen.getAllByRole('button').filter((b) => /Einstellungen|Dieses Gerät|Offline|Auf diesem Gerät/.test(b.textContent ?? ''))).toHaveLength(1)
  })
})

// ⚠️ Safety-relevant: the take and the × behave exactly as on the old launcher card — the × hides
// the alarm on this device only and never takes it, and both lock while any take runs.
// Owner, 17.11.2026 («Just list it, no hidden state»): an alarm nobody opened is a row like a
// running Einsatz's – bell, Stichwort, address, «Öffnen» – and has no ✕
describe('AppMenuRows · alarms to take', () => {
  const alarms = (extra: Partial<AppMenuAlarms> = {}): AppMenuAlarms => ({
    list: [alarm(41, 'B2 Brand Wohnhaus')], taking: null, onTake: vi.fn(), ...extra,
  })

  it('lists the alarm under the running Einsätze, takes on the row, and offers no ✕', () => {
    const a = alarms()
    renderHome({ alarms: a, incidents: [incident('a', 'Brand Musterhaus')] })
    const row = screen.getByRole('button', { name: /B2 Brand Wohnhaus/ })
    expect(row.textContent).toContain('Testgasse 3')
    // no «Öffnen» word on the row (owner, 17.11.2026) – it is the row's accessible name
    expect(row.textContent).not.toContain(ci.alarmOpen)
    expect(row.getAttribute('aria-label')).toBe(`${ci.alarmOpen}: B2 Brand Wohnhaus`)
    // the running Einsatz first, then the alarm
    expect(screen.getByRole('button', { name: /Brand Musterhaus/ }).compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('button', { name: ci.hide })).toBeNull()
    fireEvent.click(row)
    expect(a.onTake).toHaveBeenCalledWith(a.list[0])
  })

  it('locks every take while one runs, and says so on that row', () => {
    renderHome({ alarms: alarms({ list: [alarm(41, 'B2 Brand Wohnhaus'), alarm(42, 'Ölwehr')], taking: 41 }) })
    const taking = screen.getByRole('button', { name: /B2 Brand Wohnhaus/ }) as HTMLButtonElement
    expect(taking.disabled).toBe(true)
    expect(taking.textContent).toContain(ci.alarmOpening)
    expect((screen.getByRole('button', { name: /Ölwehr/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('an alarm alone is not «nothing open»', () => {
    const { container } = renderHome({ alarms: alarms() })
    expect(within(container).queryByText(cs.noOpenIncidents)).toBeNull()
  })
})

// toast diet, 17.11.2026: a list that failed to load is not «nothing open» – the group says why,
// where the list stands, instead of a toast at boot
describe('AppMenuRows · a list that is not the server\'s', () => {
  it('says the list failed instead of «Keine offenen Einsätze»', () => {
    renderHome({ listNote: cs.bootListFailed })
    expect(screen.getByRole('status').textContent).toBe(cs.bootListFailed)
    expect(screen.queryByText(cs.noOpenIncidents)).toBeNull()
  })
  it('heads the device\'s own copy with «Offline», the rows still under it', () => {
    renderHome({ listNote: cs.bootOffline, incidents: [incident('i1', 'Brand Werkhof')] })
    expect(screen.getByRole('status').textContent).toBe(cs.bootOffline)
    expect(screen.getByRole('button', { name: /Brand Werkhof/ })).toBeTruthy()
  })
})

describe('AppMenuRows · «Videoanleitungen» (lib/lernen)', () => {
  const videos = () => screen.queryByRole('link', { name: appConfig.copy.help.videos })

  it('links to the Lern-Clips site in a new tab, right under «Funktionen & Hilfe»', () => {
    renderHome()
    const row = videos() as HTMLAnchorElement
    expect(row.href).toBe('https://lernen.kp-front.ch/?app=front')
    expect(row.target).toBe('_blank')
    expect(row.rel).toBe('noopener')
    expect(screen.getByRole('button', { name: appConfig.copy.help.menu }).nextElementSibling).toBe(row)
  })

  it('follows the station’s own site', () => {
    station.cfg = { identity: { clipsUrl: 'https://clips.example.ch/fw/' } }
    renderHome()
    expect((videos() as HTMLAnchorElement).href).toBe('https://clips.example.ch/fw/?app=front')
  })

  it('is not drawn when the station switched the links off', () => {
    station.cfg = { identity: { clipsUrl: 'off' } }
    renderHome()
    expect(videos()).toBeNull()
    expect(document.querySelector('a')).toBeNull()
  })
})
