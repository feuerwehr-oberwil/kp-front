// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { OfflineReadiness } from './OfflineReadiness'
import { appConfig } from '../../config/appConfig'
import { noteAnswered, noteUnreached } from '../../lib/connectivity'
import { fillTemplate } from '../../lib/format'

// The one thing pinned here: a running download has a way out. «Abbrechen» stands beside the
// percentage while the bar is up, calls the caller's abort, and is gone with the bar.

// installed-app view, so the readiness list (and the bar) renders instead of the browser card
vi.mock('../../lib/installPrompt', () => ({ isStandalone: () => true, getInstallPlatform: () => 'ios' }))
vi.mock('../../lib/storageBudget', () => ({ estimateStorage: async () => null }))
const { hasTile } = vi.hoisted(() => ({ hasTile: vi.fn(async (_u: string) => false) }))
vi.mock('../../lib/tileStore', () => ({ hasTile }))
const held = vi.hoisted(() => ({ addresses: vi.fn<() => Promise<unknown>>(async () => null), objects: vi.fn<() => Promise<unknown>>(async () => null), load: vi.fn<() => Promise<unknown>>(async () => null) }))
const link = vi.hoisted(() => ({ page: false }))
vi.mock('../../lib/linkMode', () => ({ onLinkPage: () => link.page }))
vi.mock('../../lib/karte/stationAddresses', () => ({ storedAddresses: held.addresses }))
vi.mock('../../lib/karte/stationRegisterWarmup', () => ({ warmRegisters: held.load }))
vi.mock('../../lib/api/stationReference', () => ({ storedStationObjects: held.objects }))

const base = {
  probeUrls: { tiles: [], plans: [], references: [] },
  symbolsReady: true, objectLabel: null,
  weatherOk: false, weatherError: false, personnelCount: 0,
  syncStatus: 'synced' as const, lastSyncedAt: null,
  onLoadAll: async () => true, onCancel: () => {},
}

afterEach(cleanup)
const twoPlans = [
  { url: '/modul1.pdf', name: 'Modul 1 · Übersicht', gone: false },
  { url: '/modul2.pdf', name: 'Modul 2 · Zugänge', gone: false },
]

describe('OfflineReadiness · Abbrechen', () => {
  it('offers «Abbrechen» beside the percentage while loading, and it aborts', () => {
    const onCancel = vi.fn()
    render(<OfflineReadiness {...base} onCancel={onCancel} loading progress={{ done: 38, total: 100 }} />)
    expect(screen.getByText('38 %')).toBeTruthy()
    const cancel = screen.getByRole('button', { name: appConfig.copy.offline.cancel })
    // a framed secondary since 28.09.2026 (owner pick A) — never the ghost word, never the primary
    expect(cancel.className).toMatch(/\bip-btn\b/)
    expect(cancel.className).not.toMatch(/ghost|primary/)
    fireEvent.click(cancel)
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('has no «Abbrechen» once nothing is loading — the button to start is back', () => {
    render(<OfflineReadiness {...base} loading={false} progress={null} />)
    expect(screen.queryByRole('button', { name: appConfig.copy.offline.cancel })).toBeNull()
    expect(screen.getByRole('button', { name: new RegExp(appConfig.copy.offline.loadAll) })).toBeTruthy()
  })
})

describe('OfflineReadiness · the search', () => {
  afterEach(() => { link.page = false; for (const f of Object.values(held)) f.mockReset().mockResolvedValue(null) })
  const o = appConfig.copy.offline
  const rows = () => [o.rowObjectSearch, appConfig.copy.karte.device.address]
    .map((label) => screen.getByText(label).closest('.or-row')?.querySelector('.or-note')?.textContent)

  it('says what is on the device', async () => {
    held.addresses.mockResolvedValue({ generatedAt: '2026-12-24', rows: [[], [], []] })
    held.objects.mockResolvedValue({ objects: [] }) // a station without objects still has its list
    render(<OfflineReadiness {...base} loading={false} progress={null} />)
    await waitFor(() => expect(rows()).toEqual([o.ready, '3 Adressen']))
  })

  it('says what is missing', async () => {
    render(<OfflineReadiness {...base} loading={false} progress={null} />)
    await waitFor(() => expect(rows()).toEqual([o.onlineOnly, o.onlineOnly]))
  })

  it('finds addresses that arrive while the sheet is open', async () => {
    held.load.mockImplementation(async () => { held.addresses.mockResolvedValue({ rows: [[]] }) })
    render(<OfflineReadiness {...base} loading={false} progress={null} />)
    await waitFor(() => expect(rows()[1]).toBe('1 Adressen'))
  })

  it('finds addresses that come after a gap in the network', async () => {
    render(<OfflineReadiness {...base} loading={false} progress={null} />)
    await waitFor(() => expect(rows()[1]).toBe(o.onlineOnly))
    held.load.mockImplementation(async () => { held.addresses.mockResolvedValue({ rows: [[], []] }) })
    noteUnreached(); noteAnswered()
    await waitFor(() => expect(rows()[1]).toBe('2 Adressen'))
  })

  it('promises nothing on a link page: it does not search the station lists', async () => {
    link.page = true
    held.addresses.mockResolvedValue({ rows: [[]] }); held.objects.mockResolvedValue({ objects: [] })
    render(<OfflineReadiness {...base} loading={false} progress={null} />)
    await waitFor(() => expect(rows()).toEqual([o.onlineOnly, o.onlineOnly]))
  })
})

// Astra hunt kp-front-9: «Pläne» probed the FIRST plan PDF only, so an Objekt with a missing second
// module read «bereit»
describe('OfflineReadiness · Pläne', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  it('checks every plan PDF and says how many are on the device', async () => {
    vi.stubGlobal('caches', { match: async (u: string) => (u === '/modul1.pdf' ? new Response('') : undefined) })
    render(<OfflineReadiness {...base} objectLabel="Schloss" loading={false} progress={null}
      probeUrls={{ tiles: [], plans: twoPlans, references: [] }} />)
    expect(await screen.findByText('1/2 geladen')).toBeTruthy()
  })

  // mock pick kpf-07 C (13.12.2026): one line per plan, with the reason when it is missing
  it('names each plan with its state, and a 404 «nicht auf dem Server – Verwaltung melden»', async () => {
    vi.stubGlobal('caches', { match: async (u: string) => (u === '/modul1.pdf' ? new Response('') : undefined) })
    const o = appConfig.copy.offline
    const plans = [...twoPlans, { url: '/modul6.pdf', name: 'Modul 6 · Keller', gone: true }]
    render(<OfflineReadiness {...base} objectLabel="Schloss" loading={false} progress={null}
      probeUrls={{ tiles: [], plans, references: [] }} />)
    await screen.findByText('1/3 geladen')
    const line = (name: string) => screen.getByText(name).closest('.or-sub')?.querySelector('.or-note')?.textContent
    expect(line('Modul 1 · Übersicht')).toBe(o.ready)
    expect(line('Modul 2 · Zugänge')).toBe(o.notLoaded)
    expect(line('Modul 6 · Keller')).toBe(o.planGone)
  })

  it('a 404 is said even when the cache lookup itself fails', async () => {
    vi.stubGlobal('caches', { match: async () => { throw new Error('SecurityError') } })
    const o = appConfig.copy.offline
    render(<OfflineReadiness {...base} objectLabel="Schloss" loading={false} progress={null}
      probeUrls={{ tiles: [], plans: [{ url: '/modul6.pdf', name: 'Modul 6 · Keller', gone: true }], references: [] }} />)
    await waitFor(() => expect(screen.getByText('Modul 6 · Keller').closest('.or-sub')?.querySelector('.or-note')?.textContent).toBe(o.planGone))
  })

  it('a changed plan list borrows no hit: a new PDF reads «wird geprüft» until its own probe is back', async () => {
    let second = false
    vi.stubGlobal('caches', { match: (u: string) => (second ? new Promise(() => {}) : Promise.resolve(u === '/modul1.pdf' ? new Response('') : undefined)) })
    const o = appConfig.copy.offline
    const { rerender } = render(<OfflineReadiness {...base} objectLabel="Schloss" loading={false} progress={null}
      probeUrls={{ tiles: [], plans: twoPlans, references: [] }} />)
    await screen.findByText('1/2 geladen')
    second = true
    rerender(<OfflineReadiness {...base} objectLabel="Schloss" loading={false} progress={null}
      probeUrls={{ tiles: [], plans: [{ url: '/modul9.pdf', name: 'Modul 9 · Dach', gone: false }, twoPlans[1]], references: [] }} />)
    const line = (name: string) => screen.getByText(name).closest('.or-sub')?.querySelector('.or-note')?.textContent
    expect(line('Modul 9 · Dach')).toBe(o.checking)
  })
})

// Sol r1 S1 on kp-front-9: the tick after «Alles laden» said «bereit» over a plan that answered 404
describe('OfflineReadiness · after «Alles laden»', () => {
  afterEach(() => { vi.unstubAllGlobals(); hasTile.mockReset() })
  const sheet = async (cachedPlans: string[], whole = true) => {
    hasTile.mockImplementation(async (u: string) => u.startsWith('/tile/'))
    vi.stubGlobal('caches', { match: async (u: string) => (cachedPlans.includes(u) ? new Response('') : undefined) })
    const props = { ...base, objectLabel: 'Schloss', progress: null, onLoadAll: async () => whole,
      probeUrls: { tiles: ['/tile/14/1/1'], plans: twoPlans, references: [] } }
    const view = render(<OfflineReadiness {...props} loading={false} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(appConfig.copy.offline.loadAll) }))
    view.rerender(<OfflineReadiness {...props} loading />)
    view.rerender(<OfflineReadiness {...props} loading={false} />)
    return { ...view, props }
  }
  it('ticks «bereit» when the download came back whole and every plan is on the device', async () => {
    await sheet(['/modul1.pdf', '/modul2.pdf'])
    expect(await screen.findByRole('status')).toBeTruthy()
  })
  it('leaves the tick out after a partial download, every probed row green or not (Sol r2 S2)', async () => {
    await sheet(['/modul1.pdf', '/modul2.pdf'], false)
    await screen.findByText(fillTemplate(appConfig.copy.offline.geoAllReady, { n: 2 }))
    expect(screen.queryByRole('status')).toBeNull()
  })
  it('leaves the tick out when a later self-warm ends (Sol r3 S1)', async () => {
    const view = await sheet(['/modul1.pdf', '/modul2.pdf'])
    expect(await screen.findByRole('status')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull(), { timeout: 3000 })
    view.rerender(<OfflineReadiness {...view.props} loading />)
    view.rerender(<OfflineReadiness {...view.props} loading={false} />)
    await screen.findByText(fillTemplate(appConfig.copy.offline.geoAllReady, { n: 2 }))
    expect(screen.queryByRole('status')).toBeNull()
  })
  it('probes again when the load resolves: the worker caches the last PDF after its fetch (CodeRabbit on #999)', async () => {
    hasTile.mockImplementation(async (u: string) => u.startsWith('/tile/'))
    const cached = ['/modul1.pdf']
    vi.stubGlobal('caches', { match: async (u: string) => (cached.includes(u) ? new Response('') : undefined) })
    let finish = () => {}
    const onLoadAll = () => new Promise<boolean>((done) => { finish = () => { cached.push('/modul2.pdf'); done(true) } })
    const props = { ...base, objectLabel: 'Schloss', progress: null, onLoadAll,
      probeUrls: { tiles: ['/tile/14/1/1'], plans: twoPlans, references: [] } }
    const view = render(<OfflineReadiness {...props} loading={false} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(appConfig.copy.offline.loadAll) }))
    view.rerender(<OfflineReadiness {...props} loading />)
    view.rerender(<OfflineReadiness {...props} loading={false} />)
    await screen.findByText('1/2 geladen')
    finish()
    expect(await screen.findByRole('status')).toBeTruthy()
  })
  it('leaves the tick out while a plan is missing', async () => {
    await sheet(['/modul1.pdf'])
    await screen.findByText('1/2 geladen')
    expect(screen.queryByRole('status')).toBeNull()
  })
})
