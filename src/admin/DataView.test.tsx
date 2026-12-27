// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import { ApiError } from '../lib/api'

// Mock the data layer + api so the card states are deterministic. Playwright is not
// part of this repo's toolchain, so this component test stands in for the live e2e:
// it drives the three Daten pages through data / empty / unconfigured / error states
// and asserts each renders without crashing. They are separate nav destinations now,
// so the test mounts all three together (DataView component is the union for coverage).
const apiGet = vi.fn()
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../lib/api')>('../lib/api')
  return { ...actual, apiGet: (p: string) => apiGet(p) }
})

const listObjects = vi.fn()
const listReference = vi.fn()
const listPersonnel = vi.fn()
const getDiveraPool = vi.fn()
const refreshDiveraPool = vi.fn()
vi.mock('../lib/incidents', async (orig) => ({
  ...(await orig<typeof import('../lib/incidents')>()),
  listObjects: () => listObjects(),
  listReference: () => listReference(),
  listPersonnel: () => listPersonnel(),
  getDiveraPool: () => getDiveraPool(),
  refreshDiveraPool: () => refreshDiveraPool(),
}))

// The objects map is lazy-loaded MapLibre (needs WebGL) — stub it out for jsdom.
vi.mock('./ObjectsMap', () => ({ default: () => <div data-testid="objects-map" /> }))

import { AlarmProviderView, VehicleProviderView, ObjectsView, GeodataView } from './DataView'
import { appConfig } from './adminAppConfig'

/** Union of the Daten pages — they share no state, so mounting together is safe. */
function DataView() {
  return (
    <>
      <AlarmProviderView />
      <VehicleProviderView />
      <ObjectsView />
      <GeodataView />
    </>
  )
}

afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
})

describe('DataView — all wired up', () => {
  it('renders Divera pool, Traccar vehicles, objects + reference', async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === '/api/config') return Promise.resolve({
        integrations: { diveraConfigured: true, traccarConfigured: true },
      })
      if (path === '/api/traccar/status') return Promise.resolve({ configured: true })
      if (path === '/api/traccar/positions') return Promise.resolve([
        { device_id: 1, device_name: 'A', unique_id: 'a', status: 'online', latitude: 0, longitude: 0, last_update: '' },
        { device_id: 2, device_name: 'B', unique_id: 'b', status: 'offline', latitude: 0, longitude: 0, last_update: '' },
      ])
      return Promise.reject(new ApiError(404, 'nope'))
    })
    getDiveraPool.mockResolvedValue([{ id: '1' }, { id: '2' }, { id: '3' }])
    listPersonnel.mockResolvedValue([{ id: 'p1' }, { id: 'p2' }])
    listObjects.mockResolvedValue([
      {
        id: 'o1', name: 'Schulhaus', address: 'Hauptstr. 1', lat: 0, lng: 0, source_note: null,
        updated_at: '2026-01-02T00:00:00Z', distance_m: null,
        plans: [{ id: 'pl1', module: 'modul1', kind: 'pdf', current_version: 3, updated_at: '2026-01-02T00:00:00Z', source_type: 's', source_note: null, content_type: null, size_bytes: 10, feature_count: null, object_id: 'o1', title: 'Übersicht' }],
      },
    ])
    listReference.mockResolvedValue([
      { id: 'geo:hydranten', object_id: null, module: null, kind: 'geojson', title: 'Hydranten', source_type: 'export', source_note: 'BL', content_type: 'application/json', size_bytes: 2048, feature_count: 42, current_version: 1, updated_at: '2026-01-02T00:00:00Z' },
    ])

    render(<DataView />)

    expect(await screen.findByText(/3 Alarme im Pool/)).toBeTruthy()
    expect(await screen.findByText(/2 Fahrzeuge/)).toBeTruthy()
    expect(screen.getByText(/1 online/)).toBeTruthy()
    expect(await screen.findByText('Schulhaus')).toBeTruthy()
    expect(screen.getByText('modul1')).toBeTruthy()
    expect(await screen.findByText('Hydranten')).toBeTruthy()
    expect(screen.getByText('42')).toBeTruthy()
  })

  // ⚠️ `/api/reference` is ONE registry for every global dataset: the Checklisten templates and
  // their diagram assets sit in it beside the map layers, and Kartenebenen used to list them all.
  it('Kartenebenen lists the geodata only — no Checklisten, no symbol pack', async () => {
    apiGet.mockRejectedValue(new ApiError(503, 'off'))
    listReference.mockResolvedValue([
      { id: 'geo:hydrant', object_id: null, module: null, kind: 'geojson', title: 'Hydranten', source_type: 'uploaded', source_note: null, content_type: 'application/geo+json', size_bytes: 10, feature_count: 42, current_version: 2, updated_at: '2026-01-02T00:00:00Z' },
      { id: 'checklists:el-taktik', object_id: null, module: null, kind: 'checklists', title: 'EL Taktik', source_type: 'uploaded', source_note: null, content_type: 'application/json', size_bytes: 10, feature_count: null, current_version: 1, updated_at: '2026-01-02T00:00:00Z' },
      { id: 'checklists:el-taktik:p12', object_id: null, module: null, kind: 'checklists', title: 'EL Taktik S. 12', source_type: 'uploaded', source_note: null, content_type: 'image/jpeg', size_bytes: 10, feature_count: null, current_version: 1, updated_at: '2026-01-02T00:00:00Z' },
      { id: 'symbols:tactical', object_id: null, module: null, kind: 'symbols', title: 'Taktische Zeichen', source_type: 'uploaded', source_note: null, content_type: 'application/json', size_bytes: 10, feature_count: null, current_version: 1, updated_at: '2026-01-02T00:00:00Z' },
    ])

    render(<GeodataView />)

    expect(await screen.findByText('Hydranten')).toBeTruthy()
    expect(screen.queryByText('EL Taktik')).toBeNull()
    expect(screen.queryByText('EL Taktik S. 12')).toBeNull()
    expect(screen.queryByText('Taktische Zeichen')).toBeNull()
  })

  it('Aktualisieren re-reads the Divera pool', async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === '/api/config') return Promise.resolve({ integrations: { diveraConfigured: true } })
      return Promise.reject(new ApiError(503, 'off'))
    })
    getDiveraPool.mockResolvedValueOnce([{ id: '1' }]).mockResolvedValueOnce([{ id: '1' }, { id: '2' }])
    refreshDiveraPool.mockResolvedValue({ new: 1 })
    listPersonnel.mockResolvedValue([])
    listObjects.mockResolvedValue([])
    listReference.mockResolvedValue([])

    render(<DataView />)
    expect(await screen.findByText(/1 Alarm im Pool/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Aktualisieren' }))
    await waitFor(() => expect(refreshDiveraPool).toHaveBeenCalled())
    expect(await screen.findByText(/2 Alarme im Pool/)).toBeTruthy()
  })
})

describe('DataView — neutral states', () => {
  const C = appConfig.copy.admin.data

  it('shows nicht-konfiguriert / empty states without crashing', async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === '/api/config') return Promise.resolve({ integrations: { diveraConfigured: false, traccarConfigured: false } })
      if (path === '/api/traccar/status') return Promise.resolve({ configured: false })
      return Promise.reject(new ApiError(503, 'off'))
    })
    listPersonnel.mockResolvedValue([])
    listObjects.mockResolvedValue([])
    listReference.mockResolvedValue([])

    render(<DataView />)

    expect(await screen.findByText('Keine Objekte hinterlegt.')).toBeTruthy()
    expect(await screen.findByText('Keine Referenzdaten eingespielt.')).toBeTruthy()
  })

  it('survives an errored config + failed endpoints', async () => {
    apiGet.mockRejectedValue(new ApiError(500, 'boom'))
    listPersonnel.mockRejectedValue(new ApiError(500, 'boom'))
    listObjects.mockRejectedValue(new ApiError(500, 'boom'))
    listReference.mockRejectedValue(new ApiError(500, 'boom'))

    render(<DataView />)

    expect(await screen.findByText('Objekte konnten nicht geladen werden.')).toBeTruthy()
    expect(await screen.findByText('Daten konnten nicht geladen werden.')).toBeTruthy()
    // Never throws — both integration badges still render. They are LABEL-LESS since the house-
    // style pass (the page head names the integration), so what is pinned here is the state each
    // one reports when its own status endpoint is unreachable: «nicht verfügbar», not
    // «nicht konfiguriert» — nothing is known about the credentials.
    await waitFor(() => expect(screen.getAllByText(C.stateUnavailable).length).toBe(2))
  })
})

// ⚠️ «Verbindung testen» darf nur dort stehen, wo es etwas beantworten kann. Drei Zustände, nicht
// zwei: nicht eingerichtet (kein Test – der scheitert per Konstruktion und liest sich, als sei die
// App kaputt), eingerichtet aber nicht erreichbar (Test ist genau richtig – er IST der zweite
// Versuch) und Status selbst nicht abrufbar (dann ist über die Zugangsdaten nichts behauptet).
// One house style across /admin, and these are the three rules that were broken here:
// the control that ADDS sits in the card's head (not loose in its body), a page that shows
// two cards titles both of them, and a card carries at most one primary button.
describe('DataView — die Karten halten sich an die Hausordnung', () => {
  const C = appConfig.copy.admin.data
  const CO = appConfig.copy.admin.objects

  it('hängt «Objekt hinzufügen» in den Kopf der Karte, nicht in ihren Körper', async () => {
    listObjects.mockResolvedValue([])
    render(<ObjectsView title="Objekte & Pläne" />)

    expect(await screen.findByText(C.objectsNone)).toBeTruthy()
    const head = document.querySelector('.adm-card-head') as HTMLElement
    // the caller's title, the card's own action — and nothing loose in the body
    expect(head.querySelector('.adm-card-title')?.textContent).toContain('Objekte & Pläne')
    expect(head.querySelector('.adm-card-act button')?.textContent).toBe(CO.add)
    expect(document.querySelectorAll('.adm-card-body > .adm-brand-row')).toHaveLength(0)
  })

})

describe('DataView — kein Verbindungstest ohne Anbindung', () => {
  const C = appConfig.copy.admin.data

  it('nicht eingerichtet: die Schlüssel stehen darüber, also steht hier nichts', async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === '/api/traccar/status') return Promise.resolve({ configured: false })
      if (path === '/api/config') return Promise.resolve({ integrations: { diveraConfigured: false } })
      return Promise.reject(new ApiError(503, 'off'))
    })
    const { container } = render(<><AlarmProviderView /><VehicleProviderView /></>)
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2))
    expect(container.textContent).toBe('')
  })

  it('Fahrzeugortung: eingerichtet, aber nicht erreichbar – der Test bleibt', async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === '/api/traccar/status') return Promise.resolve({ configured: true, host: 'gps.example.ch' })
      return Promise.reject(new ApiError(502, 'upstream down'))
    })

    render(<VehicleProviderView />)

    expect(await screen.findByText(C.positionsUnavailable)).toBeTruthy()
    expect(screen.getByRole('button', { name: C.testConnection })).toBeTruthy()
  })

  it('Fahrzeugortung: Status nicht abrufbar – «nicht verfügbar», Test als zweiter Versuch', async () => {
    apiGet.mockRejectedValue(new ApiError(500, 'boom'))

    render(<VehicleProviderView />)

    expect(await screen.findByText(C.stateUnavailable)).toBeTruthy()
    expect(screen.getByRole('button', { name: C.testConnection })).toBeTruthy()
    // Nichts sagt, dass die Zugangsdaten fehlen – also wird auch nicht dorthin geschickt.
  })

  it('Alarmierung: eingerichtet, aber Pool nicht erreichbar – der Test bleibt', async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === '/api/config') return Promise.resolve({ integrations: { diveraConfigured: true } })
      return Promise.reject(new ApiError(502, 'upstream down'))
    })
    getDiveraPool.mockRejectedValue(new ApiError(502, 'upstream down'))

    render(<AlarmProviderView />)

    expect(await screen.findByText(C.poolUnavailable)).toBeTruthy()
    expect(screen.getByRole('button', { name: C.testConnection })).toBeTruthy()
  })

  it('Alarmierung: /api/config nicht abrufbar – keine Einrichtungs-Karte, aber ein Test', async () => {
    apiGet.mockRejectedValue(new ApiError(500, 'boom'))

    render(<AlarmProviderView />)

    expect(await screen.findByText(C.stateUnavailable)).toBeTruthy()
    // Ein nicht erreichbarer Server hat nicht gesagt, dass hier nie etwas eingerichtet wurde.
    expect(screen.getByRole('button', { name: C.testConnection })).toBeTruthy()
  })
})
