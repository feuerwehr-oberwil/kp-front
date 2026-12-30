// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within, waitFor, act } from '@testing-library/react'
import { createIncident, getIncident, geocodeSearch, listObjects, patchIncident } from '../../lib/incidents'
import { ApiError } from '../../lib/api'
import { loadAddresses } from '../../lib/karte/stationAddresses'
import { storedStationObjects } from '../../lib/api/stationReference'
import { appConfig } from '../../config/appConfig'
import { defuseAutofill } from '../../lib/typingField'
import { clearAllDrafts, keepDraft, setDraftOwner } from '../../lib/draftKeep'
import type { GeoHit, IncidentMeta, IncidentFull, ObjectWithPlans } from '../../lib/incidents'
import { fillTemplate } from '../../lib/format'

// The location on the Einsatz form (owner picks 1A + round 2, 15.11.2026): every method rides the
// address field, ONE list under it holds the typed objects and addresses, and the coordinate itself
// is no longer shown – only its ABSENCE is, as one warning line under the field.

const obj = (id: string, name: string, address: string, distance_m: number) =>
  ({ id, name, address, distance_m, lng: 7.56, lat: 47.49, plans: [] }) as unknown as ObjectWithPlans
const DEPOT = obj('o1', 'Tramdepot', 'Grenzweg 1, 9999 Musterdorf', 120)
const SCHOOL = obj('o2', 'Schulhaus Mitte', 'Schulstrasse 4, 9999 Musterdorf', 2400)
const HIT: GeoHit = { label: 'Grenzweg 3, 9999 Musterdorf', lng: 7.561, lat: 47.491 } as GeoHit

// the network and the map are not what is being tested
vi.mock('../../lib/incidents', () => ({
  createIncident: vi.fn(), patchIncident: vi.fn(),
  getIncident: vi.fn(() => Promise.resolve({ text: '' })),
  listObjects: vi.fn(() => Promise.resolve([DEPOT, SCHOOL])),
  geocodeSearch: vi.fn(() => Promise.resolve([HIT])),
  geocodeReverse: vi.fn(() => Promise.resolve(null)),
}))
vi.mock('../../lib/karte/stationAddresses', async (original) => ({
  ...await original<typeof import('../../lib/karte/stationAddresses')>(),
  loadAddresses: vi.fn(),
}))
vi.mock('../../lib/userCache', () => ({ hasCachedUser: async () => true }))
vi.mock('../../lib/api/stationReference', () => ({ storedStationObjects: vi.fn() }))
vi.mock('../MapPicker', () => ({ MapPicker: () => null }))
// the Sheet portals and traps focus; the field is plain markup inside it
vi.mock('./_shared', async (orig) => ({
  ...(await orig<typeof import('./_shared')>()),
  Modal: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => <div>{children}{footer}</div>,
}))

const { EinsatzWizard } = await import('./EinsatzWizard')

const ix = appConfig.copy.intake
setDraftOwner('a')
// a typed address is kept as a draft (lib/draftKeep) – it must not open the next test's form
afterEach(() => { cleanup(); clearAllDrafts() })

const BASE = {
  id: 'i1', title: 'Gebäudebrand Schulhaus', address: 'Schulstrasse 4' as string | null,
  started_at: '2026-09-18T03:14:00.000Z', lng: 7.55 as number | null, lat: 47.48 as number | null,
}
const meta = (over: Partial<typeof BASE>): IncidentMeta => ({ ...BASE, ...over }) as unknown as IncidentMeta
const warning = () => screen.queryByText(ix.coordMissing)
const field = () => screen.getByPlaceholderText(defuseAutofill(ix.addressPlaceholder))
const group = (label: string) => screen.findByRole('region', { name: label })

describe('the one list under the address field', () => {
  it('shows the matching objects and the addresses for one query, objects first', async () => {
    render(<EinsatzWizard onClose={() => {}} onCreated={() => {}} />)
    fireEvent.change(field(), { target: { value: 'Grenzweg' } })
    const objects = await group(ix.objectsGroup)
    const addresses = await group(ix.addressGroup)
    expect(within(objects).getByRole('button', { name: /Tramdepot/ })).toBeTruthy()
    expect(within(objects).queryByRole('button', { name: /Schulhaus/ })).toBeNull()
    expect(addresses.contains(await screen.findByRole('button', { name: /Grenzweg 3/ }))).toBe(true)
    expect(objects.compareDocumentPosition(addresses) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // no second search field anywhere – the object picker's own went (round 2)
    expect(document.querySelector('.ui-search')).toBeNull()
  })

  it('opens a cached alias after a gateway error and uses its pin without geocoding', async () => {
    vi.mocked(listObjects).mockRejectedValueOnce(new ApiError(503, 'unavailable'))
    vi.mocked(geocodeSearch).mockRejectedValueOnce(new ApiError(503, 'unavailable'))
    vi.mocked(storedStationObjects).mockResolvedValueOnce({
      generatedAt: '2026-12-05', objects: [{
        id: 'local', name: 'Nordhalle', aliases: ['Mühlesaal'], address: 'Testweg 12', lat: 47, lng: 8,
        kind: 'objekt', plans: [], floors: [], egid: null, footprint: null, lastVisit: null,
      }],
    })
    render(<EinsatzWizard onClose={() => {}} onCreated={() => {}} />)
    fireEvent.change(field(), { target: { value: 'Muehle 12' } })
    expect(await screen.findByText(appConfig.copy.karte.searchFailed)).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: /Nordhalle/ }))
    expect(field()).toHaveProperty('value', 'Testweg 12')
    expect(warning()).toBeNull()
  })

  it('uses a register address and its coordinate after the live lookup fails', async () => {
    vi.mocked(loadAddresses).mockResolvedValueOnce({
      generatedAt: '2026-12-06', rows: [['Mühleweg', '12a', '9999', 'Musterdorf', 47, 8]],
    })
    vi.mocked(geocodeSearch).mockRejectedValueOnce(new ApiError(503, 'unavailable'))
    render(<EinsatzWizard onClose={() => {}} onCreated={() => {}} />)
    fireEvent.change(field(), { target: { value: 'Muehle 12' } })
    const local = await group(appConfig.copy.karte.deviceAddresses)
    fireEvent.click(within(local).getByRole('button', { name: /Mühleweg 12a/ }))
    expect(field()).toHaveProperty('value', 'Mühleweg 12a, 9999 Musterdorf')
    expect(warning()).toBeNull()
  })

  it.each([404, 503])('retries a register that did not come (%i) on the next search after the cooldown', async (status) => {
    vi.mocked(loadAddresses).mockClear().mockRejectedValueOnce(new ApiError(status, 'missing')).mockResolvedValueOnce({
      generatedAt: '2026-12-06', rows: [['Mühleweg', '12', '9999', 'Musterdorf', 47, 8]],
    })
    render(<EinsatzWizard onClose={() => {}} onCreated={() => {}} />)
    fireEvent.change(field(), { target: { value: 'Grenzweg' } })
    await screen.findByRole('button', { name: /Grenzweg 3/ })
    expect(loadAddresses).toHaveBeenCalledTimes(1)
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    try {
      vi.mocked(geocodeSearch).mockRejectedValueOnce(new ApiError(503, 'unavailable'))
      fireEvent.change(field(), { target: { value: 'Muehle 12' } })
      expect(await screen.findByRole('button', { name: /Mühleweg 12/ })).toBeTruthy()
      expect(loadAddresses).toHaveBeenCalledTimes(2)
    } finally { later.mockRestore() }
  })

  it('keeps the station catalogue closed after an access refusal', async () => {
    vi.mocked(storedStationObjects).mockClear()
    vi.mocked(listObjects).mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    render(<EinsatzWizard onClose={() => {}} onCreated={() => {}} />)
    fireEvent.change(field(), { target: { value: 'Grenzweg' } })
    await screen.findByRole('button', { name: /Grenzweg 3/ })
    expect(storedStationObjects).not.toHaveBeenCalled()
  })

  // «Aus Plänen» went (owner, 15.11.2026: «the map and current location are enough») – an
  // object is found by typing, and a tap into the empty field drops no list over the form
  it('has no «Aus Plänen» button, and a tap into the empty field opens nothing', async () => {
    render(<EinsatzWizard onClose={() => {}} onCreated={() => {}} />)
    fireEvent.focus(field())
    await Promise.resolve()
    expect(screen.queryByRole('button', { name: /Tramdepot/ })).toBeNull()
  })
})

// Duck sweep LISTS.1, 17.11.2026: a failed lookup said «Keine Adresse gefunden»
describe('the address search tells «failed» from «nothing found»', () => {
  it('a failed lookup says so, and is not a no-hit line', async () => {
    vi.mocked(geocodeSearch).mockRejectedValueOnce(new Error('502'))
    render(<EinsatzWizard onClose={() => {}} onCreated={() => {}} />)
    fireEvent.change(field(), { target: { value: 'Hauptstrasse' } })
    expect(await screen.findByText(ix.addressFailed)).toBeTruthy()
    expect(screen.queryByText(/Keine Treffer/)).toBeNull()
  })
  it('an answer with nothing in it is the shared no-hit line', async () => {
    vi.mocked(geocodeSearch).mockResolvedValueOnce([])
    render(<EinsatzWizard onClose={() => {}} onCreated={() => {}} />)
    fireEvent.change(field(), { target: { value: 'Hauptstrasse' } })
    expect(await screen.findByText(fillTemplate(appConfig.copy.noHits, { q: 'Hauptstrasse' }))).toBeTruthy()
  })
})

describe('«Noch kein Standort»', () => {
  it('says nothing when the Einsatz has a coordinate', () => {
    render(<EinsatzWizard edit={meta({})} onClose={() => {}} onCreated={() => {}} />)
    expect(warning()).toBeNull()
  })

  // an address typed by hand is not a location: the warning follows the COORDINATE
  it('shows on an Einsatz with an address but no coordinate', () => {
    render(<EinsatzWizard edit={meta({ lng: null, lat: null })} onClose={() => {}} onCreated={() => {}} />)
    expect(warning()).toBeTruthy()
  })

  it('shows on a blank create, and goes once an object gives the form a coordinate', async () => {
    render(<EinsatzWizard onClose={() => {}} onCreated={() => {}} />)
    expect(warning()).toBeTruthy()
    fireEvent.change(field(), { target: { value: 'Tramdepot' } })
    fireEvent.click(await screen.findByRole('button', { name: /Tramdepot/ }))
    expect(warning()).toBeNull()
    expect((field() as HTMLInputElement).value).toBe(DEPOT.address)
  })
})

// Sol S5, 13.12.2026: an Einsatz pinned by this app's own guess (backend · Incident.address_pin)
// keeps «guess» until a person's coordinate arrives – a point chosen on the same spot is one.
describe('a point chosen on the coordinate the Einsatz already has', () => {
  it('is saved, so the pin becomes the operator\'s', async () => {
    vi.mocked(patchIncident).mockClear().mockImplementation(() => new Promise(() => {}))
    render(<EinsatzWizard edit={meta({ address: DEPOT.address, lng: DEPOT.lng, lat: DEPOT.lat })} onClose={() => {}} onCreated={() => {}} />)
    fireEvent.change(field(), { target: { value: 'Tramdepot' } })
    fireEvent.click(await screen.findByRole('button', { name: /Tramdepot/ }))
    fireEvent.click(screen.getByText(ix.save))
    expect(patchIncident).toHaveBeenCalledWith(BASE.id, { lng: DEPOT.lng, lat: DEPOT.lat })
  })

  it('stays chosen in the draft a close keeps', async () => {
    vi.mocked(patchIncident).mockClear().mockImplementation(() => new Promise(() => {}))
    const edit = meta({ address: DEPOT.address, lng: DEPOT.lng, lat: DEPOT.lat })
    const first = render(<EinsatzWizard edit={edit} onClose={() => {}} onCreated={() => {}} />)
    fireEvent.change(field(), { target: { value: 'Tramdepot' } })
    fireEvent.click(await screen.findByRole('button', { name: /Tramdepot/ }))
    first.unmount() // closed before it could save
    render(<EinsatzWizard edit={edit} onClose={() => {}} onCreated={() => {}} />)
    fireEvent.click(screen.getByText(ix.save))
    expect(patchIncident).toHaveBeenCalledWith(BASE.id, { lng: DEPOT.lng, lat: DEPOT.lat })
  })
})

describe('saving dispatch corrections', () => {
  afterEach(() => { vi.mocked(geocodeSearch).mockReset().mockResolvedValue([HIT]); vi.mocked(createIncident).mockReset() })
  const edit: IncidentMeta = { ...meta({}), type: 'Brand', alarm_update: {
    state: 'pending', at: BASE.started_at, title: null, lat: null, lng: null,
    fields: [{ field: 'address', alarm: 'New street 8', current: BASE.address, edited: false }],
  } }
  async function open(incident = edit) {
    vi.mocked(patchIncident).mockClear().mockImplementation(() => new Promise(() => {}))
    vi.mocked(getIncident).mockResolvedValueOnce({ text: 'Initial alarm' } as IncidentFull)
    const form = render(<EinsatzWizard edit={incident} onClose={() => {}} onCreated={() => {}} />)
    await screen.findByDisplayValue('Initial alarm')
    return form
  }
  it.each(['hit', 'miss', 'offline'])('sends the accepted address with what its finished lookup found (%s)', async (outcome) => {
    if (outcome === 'offline') vi.mocked(geocodeSearch).mockRejectedValueOnce(new Error('offline'))
    else vi.mocked(geocodeSearch).mockResolvedValueOnce(outcome === 'hit' ? [HIT] : [])
    await open()
    fireEvent.click(screen.getByText(ix.alarmUpdate.take))
    await waitFor(() => expect(screen.queryByText(ix.addressSearching)).toBeNull())
    if (outcome !== 'hit') expect(warning()).toBeTruthy()
    fireEvent.click(screen.getByText(ix.save))
    // the form's own first hit is a guess (backend · Incident.address_pin), not the operator's point
    expect(patchIncident).toHaveBeenCalledWith(edit.id, outcome === 'hit'
      ? { address: 'New street 8', lng: HIT.lng, lat: HIT.lat, address_pin: 'guess' }
      : { address: 'New street 8', lng: null, lat: null })
  })
  it('saves an accepted address at once while its lookup runs, and drops the late hit', async () => {
    let resolve!: (value: GeoHit[]) => void
    vi.mocked(geocodeSearch).mockImplementationOnce(() => new Promise((yes) => { resolve = yes }))
    await open()
    fireEvent.click(screen.getByText(ix.alarmUpdate.take))
    fireEvent.click(screen.getByText(ix.save))
    expect(patchIncident).toHaveBeenCalledExactlyOnceWith(edit.id, { address: 'New street 8', lng: null, lat: null })
    await act(async () => resolve([HIT]))
    expect(warning()).toBeTruthy()
    expect(patchIncident).toHaveBeenCalledOnce()
  })
  it('opens an Einsatz at once while the address of an object without a position is looked up', async () => {
    const hall = { ...obj('o3', 'Turnhalle', 'Hallenweg 2', 90), lng: null, lat: null } as unknown as ObjectWithPlans
    vi.mocked(listObjects).mockResolvedValueOnce([hall])
    vi.mocked(createIncident).mockClear().mockImplementationOnce(() => new Promise(() => {}))
    render(<EinsatzWizard onClose={() => {}} onCreated={() => {}} />)
    fireEvent.change(field(), { target: { value: 'Turnhalle' } })
    const row = await screen.findByRole('button', { name: /Turnhalle/ })
    vi.mocked(geocodeSearch).mockImplementation(() => new Promise(() => {}))
    fireEvent.click(row)
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ip-btn.primary')!)
    expect(createIncident).toHaveBeenCalledOnce()
    const sent = vi.mocked(createIncident).mock.calls[0][0]
    expect(sent).toMatchObject({ title: 'Turnhalle', address: 'Hallenweg 2' })
    expect(sent.lng ?? null).toBeNull()
  })
  it('a save held back by an empty Stichwort leaves the running lookup its answer', async () => {
    let resolve!: (value: GeoHit[]) => void
    vi.mocked(geocodeSearch).mockImplementationOnce(() => new Promise((yes) => { resolve = yes }))
    await open()
    fireEvent.click(screen.getByText(ix.alarmUpdate.take))
    fireEvent.change(screen.getByDisplayValue(BASE.title), { target: { value: '' } })
    fireEvent.click(screen.getByText(ix.save))
    expect(patchIncident).not.toHaveBeenCalled()
    await act(async () => resolve([HIT]))
    expect(warning()).toBeNull()
  })
  it('resumes a dismissed dispatch lookup and saves the new answer', async () => {
    let finishFirst!: (value: GeoHit[]) => void
    let finishSecond!: (value: GeoHit[]) => void
    vi.mocked(geocodeSearch)
      .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishSecond = resolve }))
    const first = await open()
    fireEvent.click(screen.getByText(ix.alarmUpdate.take))
    first.unmount()
    await open()
    expect(screen.getByText(ix.addressSearching)).toBeTruthy()
    await act(async () => finishFirst([]))
    expect(screen.getByText(ix.addressSearching)).toBeTruthy()
    await act(async () => finishSecond([HIT]))
    fireEvent.click(screen.getByText(ix.save))
    expect(patchIncident).toHaveBeenCalledWith(edit.id, { address: 'New street 8', lat: HIT.lat, lng: HIT.lng, address_pin: 'guess' })
  })
  it('reopening a completed miss leaves the address unlocated without another lookup', async () => {
    vi.mocked(geocodeSearch).mockResolvedValueOnce([])
    const first = await open()
    fireEvent.click(screen.getByText(ix.alarmUpdate.take))
    await screen.findByText(ix.coordMissing)
    first.unmount()
    vi.mocked(geocodeSearch).mockClear()
    await open()
    expect(geocodeSearch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(ix.save))
    expect(patchIncident).toHaveBeenCalledWith(edit.id, { address: 'New street 8', lat: null, lng: null })
  })
  it('clearing an accepted address cancels the lookup across dismissal', async () => {
    vi.mocked(geocodeSearch).mockImplementationOnce(() => new Promise(() => {}))
    const first = await open()
    fireEvent.click(screen.getByText(ix.alarmUpdate.take))
    fireEvent.change(field(), { target: { value: '' } })
    first.unmount()
    vi.mocked(geocodeSearch).mockClear()
    await open()
    expect(geocodeSearch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(ix.save))
    expect(patchIncident).toHaveBeenCalledWith(edit.id, { address: null, lat: null, lng: null })
  })
  it('uses the alarm coordinates directly, including a coordinate unchanged on one axis', async () => {
    const update = { ...edit.alarm_update!, lng: BASE.lng, lat: HIT.lat }
    await open({ ...edit, alarm_update: update })
    fireEvent.click(screen.getByText(ix.alarmUpdate.take))
    fireEvent.click(screen.getByText(ix.save))
    expect(patchIncident).toHaveBeenCalledWith(edit.id, { address: 'New street 8', lng: BASE.lng, lat: HIT.lat })
  })
  it.each(['dispatch', 'geocoder', 'unlocated'] as const)('submits the accepted address and its unchanged %s pin together', async (source) => {
    const coords = source === 'unlocated' ? { lng: null, lat: null } : { lng: HIT.lng, lat: HIT.lat }
    const update = source === 'dispatch' ? { ...edit.alarm_update!, ...coords } : edit.alarm_update
    vi.mocked(geocodeSearch).mockResolvedValue(source === 'geocoder' ? [HIT] : [])
    await open({ ...edit, ...coords, alarm_update: update })
    fireEvent.click(screen.getByText(ix.alarmUpdate.take))
    await waitFor(() => expect(screen.queryByText(ix.addressSearching)).toBeNull())
    fireEvent.click(screen.getByText(ix.save))
    expect(patchIncident).toHaveBeenCalledWith(edit.id, {
      address: 'New street 8', ...coords, ...(source === 'geocoder' ? { address_pin: 'guess' } : {}),
    })
  })
  it('restores the explicitly accepted pin if the server pin moved before reopening the draft', async () => {
    const update = { ...edit.alarm_update!, lng: BASE.lng, lat: BASE.lat }
    const first = await open({ ...edit, alarm_update: update })
    fireEvent.click(screen.getByText(ix.alarmUpdate.take))
    first.unmount()
    await open({ ...edit, lng: HIT.lng, lat: HIT.lat })
    fireEvent.click(screen.getByText(ix.save))
    expect(patchIncident).toHaveBeenCalledWith(edit.id, { address: 'New street 8', lng: BASE.lng, lat: BASE.lat })
  })
  it('keeps the pin out of a typed address correction without a location pick', async () => {
    await open()
    fireEvent.change(field(), { target: { value: 'Typed street 3' } })
    fireEvent.click(screen.getByText(ix.save))
    expect(patchIncident).toHaveBeenCalledWith(edit.id, { address: 'Typed street 3' })
  })
  it.each(['hit', 'miss'])('an object without a position takes its address and not the old pin (%s)', async (outcome) => {
    const hall = { ...obj('o3', 'Turnhalle', 'Hallenweg 2', 90), lng: null, lat: null } as unknown as ObjectWithPlans
    vi.mocked(listObjects).mockResolvedValueOnce([hall])
    await open()
    fireEvent.change(field(), { target: { value: 'Turnhalle' } })
    const row = await screen.findByRole('button', { name: /Turnhalle/ })
    vi.mocked(geocodeSearch).mockResolvedValue(outcome === 'hit' ? [HIT] : [])
    fireEvent.click(row)
    await waitFor(() => expect(screen.queryByText(ix.addressSearching)).toBeNull())
    fireEvent.click(screen.getByText(ix.save))
    expect(patchIncident).toHaveBeenCalledWith(edit.id, outcome === 'hit'
      ? { address: 'Hallenweg 2', lng: HIT.lng, lat: HIT.lat, address_pin: 'guess' }
      : { address: 'Hallenweg 2', lng: null, lat: null })
  })
  it('a later explicit pick outranks a pending lookup', async () => {
    let resolve!: (value: GeoHit[]) => void
    vi.mocked(geocodeSearch).mockImplementationOnce(() => new Promise((yes) => { resolve = yes }))
    await open()
    fireEvent.click(screen.getByText(ix.alarmUpdate.take))
    fireEvent.change(field(), { target: { value: 'Tramdepot' } })
    fireEvent.click(await screen.findByRole('button', { name: /Tramdepot/ }))
    await act(async () => resolve([HIT]))
    fireEvent.click(screen.getByText(ix.save))
    expect(patchIncident).toHaveBeenCalledWith(edit.id, { address: DEPOT.address, lng: DEPOT.lng, lat: DEPOT.lat })
  })
  it('restores a picked location beside the draft only while the page stays open', async () => {
    const form = () => render(<EinsatzWizard onClose={() => {}} onCreated={() => {}} />)
    const first = form()
    fireEvent.change(field(), { target: { value: 'Tramdepot' } })
    fireEvent.click(await screen.findByRole('button', { name: /Tramdepot/ }))
    first.unmount()
    const stored = sessionStorage.getItem('kp-draft-of:a:einsatz-wizard:new')
    if (!stored) throw new Error('missing wizard text draft')
    expect(JSON.parse(stored)).not.toHaveProperty('coord')
    const reopened = form()
    expect(warning()).toBeNull()
    reopened.unmount()
    // A reload restores the serialized text into a fresh page; the picked position has gone.
    clearAllDrafts()
    sessionStorage.setItem('kp-draft-of:a:einsatz-wizard:new', stored)
    form()
    expect((field() as HTMLInputElement).value).toBe(DEPOT.address)
    expect(warning()).toBeTruthy()
  })
  it('an older draft without coordinates does not clear a pin supplied by another device', async () => {
    keepDraft('einsatz-wizard:i1', { title: 'Draft title', address: BASE.address, kategorie: 'Brand', coord: null, isExercise: false })
    await open()
    expect(warning()).toBeNull()
    fireEvent.click(screen.getByText(ix.save))
    expect(patchIncident).toHaveBeenCalledWith(edit.id, { title: 'Draft title' })
  })
  it('sends an intentionally cleared message', async () => {
    await open()
    fireEvent.change(screen.getByDisplayValue('Initial alarm'), { target: { value: '' } })
    fireEvent.click(screen.getByText(ix.save))
    await waitFor(() => expect(patchIncident).toHaveBeenCalledWith(edit.id, { text: null }))
  })
})

// toast diet, 17.11.2026: «Hier» without a position is said in the field's warning slot, not as a
// toast over the open form – and it ends once anything else gives the form a coordinate
describe('«Hier» finds no position', () => {
  const failGeo = () => vi.stubGlobal('navigator', {
    ...navigator,
    geolocation: { getCurrentPosition: (_ok: unknown, fail: () => void) => fail() },
  })
  afterEach(() => vi.unstubAllGlobals())

  it('says «Standort nicht verfügbar» under the address field', () => {
    failGeo()
    render(<EinsatzWizard edit={meta({})} onClose={() => {}} onCreated={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: ix.hereButton }))
    expect(screen.getByText(ix.hereFailed).closest('.form-warn')).toBeTruthy()
    expect(document.querySelector('.toast')).toBeNull()
  })

  it('goes once an object gives the form a coordinate', async () => {
    failGeo()
    render(<EinsatzWizard onClose={() => {}} onCreated={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: ix.hereButton }))
    expect(screen.getByText(ix.hereFailed)).toBeTruthy()
    fireEvent.change(field(), { target: { value: 'Tramdepot' } })
    fireEvent.click(await screen.findByRole('button', { name: /Tramdepot/ }))
    expect(screen.queryByText(ix.hereFailed)).toBeNull()
  })
})

// hunt 24.11.2026, frontend-state F2: «Hier» pressed, then an object picked while the GPS was still
// looking – the late fix replaced the object's coordinate and the Einsatz opened where the phone stood
describe('a late «Hier» fix', () => {
  it('never replaces a place chosen after it', async () => {
    let locate!: PositionCallback
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
      getCurrentPosition: (success: PositionCallback) => { locate = success },
    } })
    render(<EinsatzWizard onClose={() => {}} onCreated={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: ix.hereButton }))
    fireEvent.change(field(), { target: { value: 'Tramdepot' } })
    fireEvent.click(await screen.findByRole('button', { name: /Tramdepot/ }))
    await act(async () => locate({ coords: { longitude: 7.6, latitude: 47.5 } } as GeolocationPosition))
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ip-btn.primary')!)
    expect(vi.mocked(createIncident).mock.calls[0]?.[0]).toMatchObject({ address: DEPOT.address, lng: 7.56, lat: 47.49 })
  })
})


// owner picks 24.12.2026: a place without an address is found by its coordinates, and «Adresse»
// then holds them as text
describe('typed coordinates in the address field', () => {
  it('shows one row and asks no address search; a tap sets the Einsatzort and writes LV95 into «Adresse»', async () => {
    vi.mocked(geocodeSearch).mockClear()
    vi.mocked(createIncident).mockClear()
    render(<EinsatzWizard onClose={() => {}} onCreated={() => {}} />)
    fireEvent.change(field(), { target: { value: '2608086 1264369' } })
    const row = within(await group(appConfig.copy.karte.searchCoords)).getByRole('button', { name: /LV95 2.608.086 \/ 1.264.369/ })
    expect(screen.getByText(appConfig.copy.karte.searchCoordsHint)).toBeTruthy()
    await act(() => new Promise((r) => setTimeout(r, 350))) // longer than the wait before an address search
    expect(vi.mocked(geocodeSearch)).not.toHaveBeenCalled()
    for (const gone of [ix.objectsGroup, ix.addressGroup]) expect(screen.queryByRole('region', { name: gone })).toBeNull()
    fireEvent.click(row)
    expect((field() as HTMLInputElement).value).toMatch(/^2.608.086 \/ 1.264.369$/)
    expect(warning()).toBeNull()
    expect(screen.queryByRole('region', { name: appConfig.copy.karte.searchCoords })).toBeNull()
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ip-btn.primary')!)
    const sent = vi.mocked(createIncident).mock.calls[0]?.[0]
    expect(sent?.address).toMatch(/^2.608.086 \/ 1.264.369$/)
    expect(sent?.lat).toBeCloseTo(47.53, 4)
    expect(sent?.lng).toBeCloseTo(7.546, 4)
  })
})
