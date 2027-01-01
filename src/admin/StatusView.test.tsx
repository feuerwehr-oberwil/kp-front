// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The page an admin lands on. What it must never do is say that everything runs when something is
// open, unread or not set up yet.

const { apiGet, apiPost, cfg } = vi.hoisted(() => ({
  apiGet: vi.fn(), apiPost: vi.fn(),
  cfg: { draft: {} as Record<string, unknown>, set: vi.fn(), applyServerConfig: vi.fn() },
}))
vi.mock('../lib/api', async (original) => ({ ...await original<typeof import('../lib/api')>(), apiGet, apiPost }))
vi.mock('./ConfigContext', () => ({ useConfig: () => cfg }))

import { ApiError } from '../lib/api'
import { fillTemplate } from '../lib/format'
import { appConfig } from './adminAppConfig'
import { StatusView } from './StatusView'

const C = appConfig.copy.admin.status
const DONE = ['name', 'map', 'users', 'personnel', 'logo', 'fleet', 'geocoder', 'sharepoint', 'monitoring'].map((id) => ({ id, done: true }))
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const SYSTEM = {
  version: { release: '0.13.0' }, attention: [], loginLocks: [], setup: { rows: DONE, acknowledged: [], complete: true },
  connectors: [{ id: 'divera_alarms', direction: 'in', configured: true, state: 'online', lastSuccess: ago(1), lastError: null }],
  lastBackup: ago(60),
}
const CHANGE = {
  id: 'settings-7', kind: 'settings', at: ago(5), by: 'Station Musterdorf', agent: true, undoable: true,
  settings: [{ path: 'doctrine.contactIntervalMin', was: 5, now: 4 }],
}
const NO_SHAREPOINT = { configured: false, credentials: false, secretExpiresInDays: null, areas: [] }

async function open(system: object = {}, { sharepoint = NO_SHAREPOINT as object, changes = [] as object[] } = {}) {
  apiGet.mockImplementation((p: string) => Promise.resolve(
    p === '/api/system' ? { ...SYSTEM, ...system } : p.startsWith('/api/sharepoint') ? sharepoint
      : p.startsWith('/api/admin/changes') ? changes : { version: 'v2' }))
  const go = vi.fn()
  await act(async () => { render(<StatusView onNavigate={go} />) })
  return go
}
const heading = () => screen.getByRole('heading', { level: 1 }).textContent

beforeEach(() => { vi.clearAllMocks(); cfg.draft = { setup: { acknowledged: [] } } })
afterEach(cleanup)

describe('the headline', () => {
  it('says that everything runs only when nothing is open', async () => {
    await open()
    expect(heading()).toBe(C.allFine)
    expect(screen.queryByText(C.todo)).toBeNull()
  })

  it('names the steps of a new station instead', async () => {
    const go = await open({ setup: { rows: DONE.map((r) => ({ ...r, done: !['name', 'users', 'sharepoint'].includes(r.id) })), acknowledged: [], complete: false } })
    expect(heading()).toBe(fillTemplate(C.manySteps, { n: 2 }))
    expect(screen.getByText(C.agentTitle)).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: C.setUp })[0])
    expect(go).toHaveBeenCalledWith('identitaet')
    // what a first Einsatz does not need stands apart, and can be ticked off
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.admin.setup.ackDo }))
    expect(cfg.set).toHaveBeenCalledWith(['setup', 'acknowledged'], ['sharepoint'])
  })

  it('does not call an unread SharePoint fine', async () => {
    await open()
    cleanup()
    const read = apiGet.getMockImplementation()!
    apiGet.mockImplementation((p: string) => p.startsWith('/api/sharepoint') ? Promise.reject(new Error('down')) : read(p))
    await act(async () => { render(<StatusView onNavigate={vi.fn()} />) })
    expect(heading()).toBe(C.unread)
    apiGet.mockImplementation(read)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: appConfig.copy.admin.common.retry })) })
    expect(heading()).toBe(C.allFine)
  })

  it.each([['attention'], ['setup'], ['connectors']])('does not call an unread «%s» fine', async (section) => {
    await open({ [section]: null })
    expect(heading()).toBe(C.unread)
  })
})

describe('to do', () => {
  it('leads a failed connection to its job', async () => {
    const go = await open({ attention: [{ area: 'connector', count: 1, since: ago(90), error: '401', connector: 'divera_alarms', detail: null }] })
    expect(heading()).toBe(C.oneOpen)
    fireEvent.click(screen.getByRole('button', { name: C.open }))
    expect(go).toHaveBeenCalledWith('verbindungen#alarme')
  })

  it('says since when there is no off-site backup, with the reason', async () => {
    const S = appConfig.copy.admin.system
    const item = { area: 'backup', count: 1, since: ago(3 * 24 * 60), error: 'accessDenied', connector: null, detail: null }
    await open({ attention: [item] })
    expect(heading()).toBe(C.oneOpen)
    expect(screen.getByText(S.attentionBackupSince.replace('{since}', ''), { exact: false })).toBeTruthy()
    expect(screen.getByText('accessDenied', { exact: false })).toBeTruthy()
    cleanup()
    await open({ attention: [{ ...item, since: null }] })
    expect(screen.getByText(S.attentionBackupNever)).toBeTruthy()
    cleanup()
    await open({ attention: [{ ...item, detail: 'cleanup' }] })
    expect(screen.getByText(S.attentionBackupCleanup)).toBeTruthy()
  })

  it('says how much room a full disk has left, and leads to the storage card', async () => {
    const go = await open({ attention: [{ area: 'disk', count: 1, since: null, error: null, connector: null, detail: '8' }] })
    expect(heading()).toBe(C.oneOpen)
    expect(screen.getByText(fillTemplate(appConfig.copy.admin.system.attentionDisk, { percent: '8' }))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: C.open }))
    expect(go).toHaveBeenCalledWith('system')
  })

  it('names an expired SharePoint secret once, not again for every area it stopped', async () => {
    await open({}, { sharepoint: { configured: true, credentials: true, secretExpiresInDays: -1, areas: [
      { area: 'plans', status: 'auth_failed', detail: null, objectsWithoutCoordinates: 3 },
      { area: 'geodata', status: 'auth_failed', detail: null, objectsWithoutCoordinates: 0 },
    ] } })
    expect(heading()).toBe(fillTemplate(C.manyOpen, { n: 2 }))
    expect(screen.getByText(C.secretExpired)).toBeTruthy()
    expect(screen.getByText(fillTemplate(C.noPosition, { n: 3 }))).toBeTruthy()
  })
})

describe('a connection that is quiet by design is not to do', () => {
  const quiet = (id: string) => ({ ...SYSTEM.connectors[0], id, lastSuccess: ago(5 * 24 * 60) })

  it('vehicle tracking between two Einsätze: it is asked only during one', async () => {
    await open({ connectors: [quiet('traccar')] })
    expect(heading()).toBe(C.allFine)
  })

  it('the people sync where the nightly one is off, and only there', async () => {
    cfg.draft = { roster: { autoSync: 'off' } }
    await open({ connectors: [quiet('divera_personnel')] })
    expect(heading()).toBe(C.allFine)
    cleanup()
    cfg.draft = { roster: { autoSync: 'safe' } }
    await open({ connectors: [quiet('divera_personnel')] })
    expect(heading()).toBe(C.oneOpen)
  })
})

it('a pull that waits for a person is a warning, not a failure', async () => {
  const S = appConfig.copy.admin.system
  await open({}, { sharepoint: { configured: true, credentials: true, secretExpiresInDays: 400, areas: [
    { area: 'plans', status: 'needs_review', detail: 'Datei zu gross', objectsWithoutCoordinates: 0 },
  ] } })
  const row = screen.getByText(`${S.spAreas.plans}: ${S.spStates.needs_review}`).closest('.job-row')!
  expect(row.querySelector('.st-dot.warn')).toBeTruthy()
})

describe('running', () => {
  it('never claims a backup nobody reported', async () => {
    await open({ lastBackup: null })
    expect(screen.getByText(C.backupUnknown)).toBeTruthy()
  })

  it('moves a connection that fell silent from «running» to «to do»', async () => {
    const go = await open({ connectors: [{ ...SYSTEM.connectors[0], lastSuccess: ago(600) }] })
    expect(screen.queryByText(C.runningNames.divera_alarms)).toBeNull()
    expect(heading()).toBe(C.oneOpen)
    fireEvent.click(screen.getByRole('button', { name: C.open }))
    expect(go).toHaveBeenCalledWith('verbindungen#alarme')
  })
})

describe('recent changes', () => {
  const D = appConfig.copy.admin.doctrine

  it('names the setting, the agent, and undoes that one change', async () => {
    apiPost.mockResolvedValue(undefined)
    await open({}, { changes: [CHANGE] })
    expect(screen.getByText(`${D.contactInterval}: 5 → 4`)).toBeTruthy()
    expect(screen.getByText(new RegExp(fillTemplate(C.byAgent, { name: 'Station Musterdorf' })))).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: C.undo }))
    const ask = screen.getByText(C.undoAsk).parentElement!
    await act(async () => { fireEvent.click(within(ask).getByRole('button', { name: C.undo })) })
    expect(apiPost).toHaveBeenCalledWith('/api/admin/changes/settings-7/undo')
    // the other pages must not write the settings back that were just undone
    await waitFor(() => expect(cfg.applyServerConfig).toHaveBeenCalledWith({ version: 'v2' }))
  })

  it('says why when the server refuses', async () => {
    apiPost.mockRejectedValue(new ApiError(409, 'Seither nochmals geändert'))
    await open({}, { changes: [CHANGE] })
    fireEvent.click(screen.getByRole('button', { name: C.undo }))
    await act(async () => { fireEvent.click(within(screen.getByText(C.undoAsk).parentElement!).getByRole('button', { name: C.undo })) })
    expect(screen.getByRole('alert').textContent).toContain('Seither nochmals geändert')
  })

  it('shows the first few, names a picture by its checklist, and more on request', async () => {
    await open({}, { changes: Array.from({ length: 8 }, (_, i) => ({ ...CHANGE, id: `file-${i}`, kind: 'file', settings: [], title: null, dataset: `checklists:notstrom:p${i + 1}`, action: 'replaced' })) })
    expect(screen.getByText(`${fillTemplate(C.picture, { n: 2, name: 'notstrom' })}: ${C.fileActions.replaced}`)).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: C.showMore })) })
    expect(apiGet).toHaveBeenCalledWith('/api/admin/changes?limit=100')
  })

  it('offers no undo where there is none', async () => {
    await open({}, { changes: [{ ...CHANGE, id: 'key-1', kind: 'key', settings: [], title: 'STT-API-Key', action: 'set', undoable: false }] })
    expect(screen.queryByRole('button', { name: C.undo })).toBeNull()
  })
})
