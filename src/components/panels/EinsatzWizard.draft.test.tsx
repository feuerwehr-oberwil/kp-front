// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'
import { appConfig } from '../../config/appConfig'
import { ApiError } from '../../lib/api'
import { Overlays } from '../../lib/ui'
import { defuseAutofill } from '../../lib/typingField'
import { clearAllDrafts, keepDraft, readDraft, setDraftOwner } from '../../lib/draftKeep'
import type { IncidentMeta } from '../../lib/incidents'

// Sweep 09.11.2026, UX.5: an outside tap, a swipe or Esc closed the sheet and everything typed
// was gone. What was typed is kept (lib/draftKeep) and seeds the next open; «Abbrechen» drops it.

vi.mock('../../lib/incidents', () => ({
  createIncident: vi.fn(), patchIncident: vi.fn(),
  getIncident: vi.fn(() => Promise.resolve({ text: '' })),
  listObjects: vi.fn(() => Promise.resolve([])),
  geocodeSearch: vi.fn(() => Promise.resolve([])),
  geocodeReverse: vi.fn(() => Promise.resolve(null)),
}))
vi.mock('../MapPicker', () => ({ MapPicker: () => null }))
// a station with categories: the picker then defaults one even for an Einsatz that has none
vi.mock('../../lib/deploymentConfig', async (orig) => ({
  ...(await orig<typeof import('../../lib/deploymentConfig')>()),
  incidentCategories: () => ['Brandbekämpfung', 'Technische Hilfe'],
}))
// the Sheet portals and traps focus; body + footer as plain markup is all this needs
vi.mock('./_shared', async (orig) => ({
  ...(await orig<typeof import('./_shared')>()),
  Modal: ({ children, footer, onClose }: { children: React.ReactNode; footer?: React.ReactNode; onClose: () => void }) => (
    <div role="dialog">{children}{footer}<button aria-label={appConfig.copy.closeDialog} onClick={onClose} /></div>
  ),
}))

const { EinsatzWizard } = await import('./EinsatzWizard')
const { createIncident, geocodeSearch, getIncident, listObjects, patchIncident } = await import('../../lib/incidents')
const ix = appConfig.copy.intake
setDraftOwner('a')
afterEach(() => { cleanup(); clearAllDrafts() })

const open = (edit?: IncidentMeta) => render(<EinsatzWizard edit={edit} onClose={() => {}} onCreated={() => {}} />)
const stichwort = () => screen.getByPlaceholderText(ix.titlePlaceholder) as HTMLInputElement
const adresse = () => screen.getByPlaceholderText(defuseAutofill(ix.addressPlaceholder)) as HTMLInputElement

describe('«Einsatz eröffnen» closed by an outside tap', () => {
  it('hands the typed Stichwort and Adresse back on the next open', () => {
    const first = open()
    fireEvent.change(stichwort(), { target: { value: 'Kellerbrand' } })
    fireEvent.change(adresse(), { target: { value: 'Hauptstrasse 12' } })
    first.unmount() // the backdrop, a swipe, Esc: the sheet just goes

    open()
    expect(stichwort().value).toBe('Kellerbrand')
    expect(adresse().value).toBe('Hauptstrasse 12')
  })

  // owner call C2 (17.11.2026): a new Einsatz's draft survives a reload – as TEXT. The picked
  // location never reaches the browser's storage (it may be the device's own position).
  it('writes only what was typed to the browser storage – no location', () => {
    const first = open()
    fireEvent.change(stichwort(), { target: { value: 'Kellerbrand' } })
    fireEvent.change(adresse(), { target: { value: 'Hauptstrasse 12' } })
    first.unmount()
    const stored = JSON.parse(sessionStorage.getItem('kp-draft-of:a:einsatz-wizard:new') ?? 'null') as Record<string, unknown>
    expect(stored).toMatchObject({ title: 'Kellerbrand', address: 'Hauptstrasse 12' })
    expect(Object.keys(stored)).not.toContain('coord')
  })

  it('starts empty again after «Abbrechen»', () => {
    const first = open()
    fireEvent.change(stichwort(), { target: { value: 'Kellerbrand' } })
    fireEvent.click(screen.getByRole('button', { name: ix.cancel }))
    first.unmount()

    open()
    expect(stichwort().value).toBe('')
  })

  it('keeps a correction for its own Einsatz only', () => {
    const a = { id: 'a', title: 'Gebäudebrand', address: 'Schulstrasse 4', started_at: '2026-09-18T03:14:00.000Z' } as IncidentMeta
    const b = { ...a, id: 'b', title: 'Ölspur' } as IncidentMeta
    const first = open(a)
    fireEvent.change(stichwort(), { target: { value: 'Gebäudebrand Schulhaus' } })
    first.unmount()

    const other = open(b)
    expect(stichwort().value).toBe('Ölspur')
    other.unmount()
    open(a)
    expect(stichwort().value).toBe('Gebäudebrand Schulhaus')
  })
})

// UX pattern sweep 29.11.2026, block 4: «Einsatzdaten bearbeiten» is an EDIT sheet – any close
// (✕, a tap beside, Esc, back – the Sheet hands them all to onClose) SAVES; only «Abbrechen» discards
// Astra hunt kp-front-7 (12.12.2026): «Server nicht erreichbar», a reload 40 minutes later, and
// the retry sent the reload's «now» as the Alarmierungszeit.
describe('a new Einsatz whose create failed', () => {
  afterEach(() => { vi.useRealTimers(); vi.mocked(createIncident).mockReset() })
  /** a reload: only the browser's stored copy of the draft survives (Sol r1/r2 S2) */
  const reload = () => {
    const stored = sessionStorage.getItem('kp-draft-of:a:einsatz-wizard:new')
    if (!stored) throw new Error('missing wizard draft')
    clearAllDrafts()
    sessionStorage.setItem('kp-draft-of:a:einsatz-wizard:new', stored)
  }

  it('retries with the Alarmierungszeit the first attempt sent', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-12T00:16:00Z'))
    vi.mocked(createIncident).mockRejectedValueOnce(new Error('offline'))
    const first = open()
    fireEvent.change(stichwort(), { target: { value: 'Kellerbrand' } })
    fireEvent.click(screen.getByRole('button', { name: ix.open }))
    await vi.waitFor(() => expect(createIncident).toHaveBeenCalledOnce())
    const sent = vi.mocked(createIncident).mock.calls[0][0].started_at
    first.unmount()
    reload()

    vi.setSystemTime(new Date('2026-12-12T00:56:00Z'))
    vi.mocked(createIncident).mockResolvedValueOnce({ id: 'n' } as Awaited<ReturnType<typeof createIncident>>)
    open()
    fireEvent.click(screen.getByRole('button', { name: ix.open }))
    await vi.waitFor(() => expect(createIncident).toHaveBeenCalledTimes(2))
    expect(sent).toBe('2026-12-12T00:16:00.000Z')
    expect(vi.mocked(createIncident).mock.calls[1][0].started_at).toBe(sent)
    // …and as the same Einsatz: the server may have taken the first one
    expect(vi.mocked(createIncident).mock.calls[0][0].id).toMatch(/^[0-9a-f-]{36}$/)
    expect(vi.mocked(createIncident).mock.calls[1][0].id).toBe(vi.mocked(createIncident).mock.calls[0][0].id)
  })

  it('says on the retry what changed in the form since the first attempt, and stores no position', async () => {
    vi.mocked(listObjects).mockResolvedValue([{ id: 'o', name: 'Halle', address: 'Teststrasse 2', lng: 7.5, lat: 47.5, plans: [] }] as never)
    vi.mocked(createIncident).mockRejectedValue(new Error('offline'))
    const first = open()
    fireEvent.change(adresse(), { target: { value: 'Halle' } })
    fireEvent.click(await screen.findByRole('button', { name: /Halle/ }))
    fireEvent.change(stichwort(), { target: { value: 'Kellerbrand' } })
    const press = async (n: number) => {
      fireEvent.click(await screen.findByRole('button', { name: ix.open }))
      await vi.waitFor(() => expect(createIncident).toHaveBeenCalledTimes(n))
      return vi.mocked(createIncident).mock.calls[n - 1][1]
    }
    expect(await press(1)).toEqual({})
    expect(vi.mocked(createIncident).mock.calls[0][0]).toMatchObject({ lng: 7.5 })
    expect(sessionStorage.getItem('kp-draft-of:a:einsatz-wizard:new')).not.toContain('7.5')
    expect(await press(2)).toEqual({})
    first.unmount() // closed and opened again, the page still there: the picked place is too
    const again = open()
    expect(await press(3)).toEqual({})
    again.unmount()
    reload()
    open()
    expect(await press(4)).toEqual({})
    fireEvent.change(stichwort(), { target: { value: 'Zimmerbrand' } })
    expect(await press(5)).toEqual({ title: 'Zimmerbrand' })
  })

  it.each(['only the lookup ran again', 'the address is another one'])('counts a looked-up pin as changed only with the address: %s', async (what) => {
    const hall = (name: string, address: string) => ({ id: name, name, address, lng: null, lat: null, plans: [] })
    vi.mocked(listObjects).mockResolvedValue([hall('Halle', 'Teststrasse 2'), hall('Schopf', 'Teststrasse 9')] as never)
    vi.mocked(geocodeSearch).mockReturnValue(new Promise(() => {}))
    vi.mocked(createIncident).mockRejectedValue(new Error('offline'))
    const take = async (name: string) => {
      fireEvent.change(adresse(), { target: { value: name } })
      fireEvent.click(await screen.findByRole('button', { name: new RegExp(name) }))
    }
    const press = async (n: number) => {
      fireEvent.click(await screen.findByRole('button', { name: ix.open }))
      await vi.waitFor(() => expect(createIncident).toHaveBeenCalledTimes(n))
      await screen.findByRole('button', { name: ix.open })
      return vi.mocked(createIncident).mock.calls[n - 1]
    }
    const first = open()
    await take('Halle')
    await press(1)
    first.unmount()
    reload()
    vi.mocked(geocodeSearch).mockResolvedValue([{ label: 'x', lng: 7.6, lat: 47.6 }] as never)
    open()
    if (what === 'the address is another one') await take('Schopf')
    await vi.waitFor(() => expect(screen.queryByText(ix.coordMissing)).toBeNull())
    await vi.waitFor(() => expect(screen.queryByText(ix.addressSearching)).toBeNull())
    const [body, changed] = await press(2)
    expect(body).toMatchObject({ lng: 7.6, lat: 47.6 })
    expect(changed).toEqual(what === 'only the lookup ran again' ? {} : { address: 'Teststrasse 9', lng: 7.6, lat: 47.6 })
    vi.mocked(geocodeSearch).mockReset().mockResolvedValue([])
  })

  it('retries a cleared Alarmierungszeit cleared', async () => {
    vi.mocked(createIncident).mockRejectedValueOnce(new Error('offline'))
    const first = open()
    fireEvent.change(stichwort(), { target: { value: 'Kellerbrand' } })
    fireEvent.click(screen.getByRole('button', { name: ix.alarmTime }))
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.clear }))
    fireEvent.click(screen.getByRole('button', { name: ix.open }))
    await vi.waitFor(() => expect(createIncident).toHaveBeenCalledOnce())
    first.unmount()
    reload()
    vi.mocked(createIncident).mockResolvedValueOnce({ id: 'n' } as Awaited<ReturnType<typeof createIncident>>)
    open()
    fireEvent.click(screen.getByRole('button', { name: ix.open }))
    await vi.waitFor(() => expect(createIncident).toHaveBeenCalledTimes(2))
    expect(vi.mocked(createIncident).mock.calls[1][0]).not.toHaveProperty('started_at')
  })
})

describe('«Einsatzdaten bearbeiten» closed by the ✕', () => {
  const a = { id: 'a', title: 'Gebäudebrand', address: 'Schulstrasse 4', started_at: '2026-09-18T03:14:00.000Z' } as IncidentMeta
  const close = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: appConfig.copy.closeDialog }))
  afterEach(() => vi.mocked(patchIncident).mockReset())

  it('saves the correction', async () => {
    const saved = { ...a, title: 'Gebäudebrand Schulhaus' }
    vi.mocked(patchIncident).mockResolvedValue(saved as never)
    const onCreated = vi.fn()
    render(<EinsatzWizard edit={a} onClose={() => {}} onCreated={onCreated} />)
    fireEvent.change(stichwort(), { target: { value: 'Gebäudebrand Schulhaus' } })
    close()
    await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith(saved))
    expect(patchIncident).toHaveBeenCalledWith('a', { title: 'Gebäudebrand Schulhaus' })
  })

  it('writes nothing and closes when nothing changed', () => {
    const onClose = vi.fn()
    render(<EinsatzWizard edit={a} onClose={onClose} onCreated={() => {}} />)
    close()
    expect(onClose).toHaveBeenCalledOnce()
    expect(patchIncident).not.toHaveBeenCalled()
  })

  // Sol review r1: a Kategorie the picker only defaulted (the Einsatz has none) is no change
  it('writes nothing for an untouched Einsatz without a Kategorie', () => {
    const onClose = vi.fn()
    render(<EinsatzWizard edit={{ ...a, type: null }} onClose={onClose} onCreated={() => {}} />)
    close()
    expect(onClose).toHaveBeenCalledOnce()
    expect(patchIncident).not.toHaveBeenCalled()
  })

  // Sol review r1: an Alarmmeldung kept in the draft cannot be saved while the stored one is unread
  it('keeps a drafted Alarmmeldung while the stored one is not read yet', () => {
    vi.mocked(getIncident).mockReturnValueOnce(new Promise(() => {}))
    keepDraft('einsatz-wizard:a', { title: a.title, address: a.address, kategorie: 'Brandbekämpfung', isExercise: false, text: 'Rauch aus Keller' })
    const onClose = vi.fn()
    render(<EinsatzWizard edit={{ ...a, type: 'Brandbekämpfung' }} onClose={onClose} onCreated={() => {}} />)
    close()
    expect(onClose).toHaveBeenCalledOnce()
    expect(patchIncident).not.toHaveBeenCalled()
    expect(readDraft<{ text?: string } | null>('einsatz-wizard:a', null)?.text).toBe('Rauch aus Keller')
  })

  // lead's Sol check (#906, item 4): a cleared Alarmzeit blocks the save – the Stichwort alone
  // would drop the cleared time silently
  it('saves nothing and stays open while the Alarmzeit is cleared', () => {
    const onClose = vi.fn()
    render(<EinsatzWizard edit={a} onClose={onClose} onCreated={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: ix.alarmTime }))
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.clear }))
    fireEvent.change(stichwort(), { target: { value: 'Gebäudebrand Schulhaus' } })
    close()
    expect(patchIncident).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('shows the failed save offline and keeps the dismissed edit as a draft', async () => {
    render(<Overlays />)
    fireEvent(window, new Event('offline'))
    vi.mocked(patchIncident).mockRejectedValue(new ApiError(0, appConfig.copy.errors.serverUnreachable))
    const onClose = vi.fn()
    const first = render(<EinsatzWizard edit={a} onClose={onClose} onCreated={() => {}} />)
    fireEvent.change(stichwort(), { target: { value: 'Gebäudebrand Schulhaus' } })
    close()
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(screen.getByText(ix.errorUpdate)).toBeTruthy()
    fireEvent(window, new Event('online'))
    first.unmount()
    open(a)
    expect(stichwort().value).toBe('Gebäudebrand Schulhaus')
  })
})
