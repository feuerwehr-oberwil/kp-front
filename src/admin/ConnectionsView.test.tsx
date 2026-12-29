// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiGet, apiPost, apiPut, apiDelete, cfg } = vi.hoisted(() => ({
  apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn(),
  cfg: { draft: {} as Record<string, unknown>, set: vi.fn() },
}))
vi.mock('../lib/api', async (original) => ({ ...await original<typeof import('../lib/api')>(), apiGet, apiPost, apiPut, apiDelete }))
vi.mock('./ConfigContext', () => ({ useConfig: () => cfg }))

import { appConfig } from './adminAppConfig'
import { ConnectionsView } from './ConnectionsView'
import { SharePointFolders } from './SharePointFolders'
import { matchingLines } from './matchingLines'

const C = appConfig.copy.admin.jobs
const NAMES = ['divera_access_key', 'divera_webhook_secret', 'alarm_webhook_secret', 'divera_personnel_access_key', 'traccar_url', 'vapid_public_key', 'alarm_server_url', 'alarm_server_key']

let alarmServer: object = { configured: false }
let keys: { id: string; name: string; scope: string; created_at: string; last_used_at: null }[] = []
async function open(set: string[] = [], connectors: object[] = [], hash = '') {
  window.history.replaceState(null, '', `/admin/verbindungen/verbindungen${hash}`)
  const creds = NAMES.map((name) => ({ name, group: 'x', label: name, secret: true, source: set.includes(name) ? 'stored' : 'unset', configured: set.includes(name), env: name.toUpperCase(), value: null }))
  apiGet.mockImplementation((p: string) => Promise.resolve(
    p === '/api/integrations/credentials' ? creds : p === '/api/system' ? { connectors }
      : p === '/api/sharepoint/status' ? { configured: false, credentials: false, secretExpiresInDays: null, areas: [] }
        : p === '/api/admin/agent-keys' ? keys : p === '/api/alarm-server' ? alarmServer : p === '/api/config' ? { integrations: {} } : { configured: false }))
  await act(async () => { render(<ConnectionsView onNavigate={vi.fn()} />) })
}
const row = (title: string) => screen.getByRole('heading', { name: title }).closest('.job-row') as HTMLElement

beforeEach(() => { vi.clearAllMocks(); keys = []; alarmServer = { configured: false }; cfg.draft = {} })
afterEach(cleanup)

describe('one row per job', () => {
  it('names every alarm path at once: they back each other up', async () => {
    await open(['divera_access_key', 'alarm_webhook_secret'], [
      { id: 'divera_alarms', configured: true, lastSuccess: new Date().toISOString(), lastError: null },
    ])
    expect(within(row(C.alarms.title)).getByText(`${C.alarms.diveraPull} + ${C.alarms.webhook}`)).toBeTruthy()
    expect(within(row(C.alarms.title)).getByText(C.fine)).toBeTruthy()
  })

  it('says what happens without a source, and opens everything it needs in place', async () => {
    await open()
    expect(within(row(C.alarms.title)).getByText(C.alarms.none)).toBeTruthy()
    fireEvent.click(within(row(C.alarms.title)).getByRole('button', { name: C.connect }))
    await waitFor(() => expect(screen.getByLabelText('alarm_webhook_secret')).toBeTruthy())
    expect(screen.getByLabelText('divera_access_key')).toBeTruthy()
    expect(screen.getByText(`${window.location.origin}/api/alarms`)).toBeTruthy()
  })

  it('says that no phone rings while the alarm server is on trial, and which key or address is wrong', async () => {
    alarmServer = { configured: true, mode: 'shadow', problem: null, groups: [] }
    await open(['alarm_server_url', 'alarm_server_key'])
    const title = C.plain.alarmServer.title
    expect(within(row(title)).getByText(C.alarmServer.silent)).toBeTruthy()
    cleanup()
    alarmServer = { configured: true, mode: null, problem: 'key', groups: [] }
    await open(['alarm_server_url', 'alarm_server_key'])
    expect(within(row(title)).getByText(C.alarmServer.key)).toBeTruthy()
  })

  it('says «in Ordnung» only when the key may do all that this app needs', async () => {
    const title = C.plain.alarmServer.title
    for (const [missing_rights, says] of [[['dispatch'], C.alarmServer.right.dispatch], [[], C.fine], [null, C.connected]] as const) {
      alarmServer = { configured: true, mode: 'live', problem: null, missing_rights, groups: [] }
      await open(['alarm_server_url', 'alarm_server_key'])
      expect(within(row(title)).getByText(says)).toBeTruthy()
      if (missing_rights?.length !== 0) expect(within(row(title)).queryByText(C.fine)).toBeNull()
      cleanup()
    }
  })

  it('opens the job a link names', async () => {
    await open([], [], '#ortung')
    expect(screen.getByLabelText('traccar_url')).toBeTruthy()
  })

  it('shows a failing connection with the server\'s own sentence', async () => {
    await open(['traccar_url'], [{ id: 'traccar', configured: true, lastSuccess: null, lastError: '401 Unauthorized' }])
    expect(within(row(C.vehicles.title)).getByText('401 Unauthorized')).toBeTruthy()
  })

  it('has one source for the people, and writes it', async () => {
    cfg.draft = { roster: { source: 'divera' } }
    await open(['divera_access_key'], [], '#personal')
    expect(within(row(C.people.title)).getByText('Divera')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: C.source }))
    fireEvent.click(screen.getByRole('option', { name: C.people.sources.manual }))
    expect(cfg.set).toHaveBeenCalledWith(['roster', 'source'], 'manual')
  })
})

describe('agent keys', () => {
  const A = C.agents

  it('shows a new key once, and revokes one after asking', async () => {
    await open()
    apiPost.mockImplementation(async () => {
      keys = [{ id: 'k1', name: 'Station', scope: 'read', created_at: '2026-01-01T00:00:00Z', last_used_at: null }]
      return { ...keys[0], key: 'kpa_geheim' }
    })
    fireEvent.change(screen.getByLabelText(A.name), { target: { value: 'Station' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: A.create })) })
    expect(apiPost).toHaveBeenCalledWith('/api/admin/agent-keys', { name: 'Station', scope: 'read' })
    expect(screen.getByText('kpa_geheim')).toBeTruthy()

    apiDelete.mockResolvedValue(undefined)
    fireEvent.click(screen.getByRole('button', { name: A.revoke }))
    expect(apiDelete).not.toHaveBeenCalled()
  })
})

describe('the SharePoint folders', () => {
  const P = C.plans
  const areas = appConfig.copy.admin.system.spAreas

  it('keeps what the form does not show, and drops an emptied folder', () => {
    const change = vi.fn()
    const plans = { area: 'plans' as const, siteUrl: 'https://x/sites/fw', path: 'Alt', library: 'Dokumente', ignore: ['Archiv'] }
    render(<SharePointFolders sources={[plans]} onChange={change} />)
    fireEvent.change(screen.getByLabelText(areas.plans), { target: { value: 'Einsatzpläne' } })
    expect(change).toHaveBeenLastCalledWith([{ ...plans, path: 'Einsatzpläne' }])
    fireEvent.change(screen.getByLabelText(areas.geodata), { target: { value: 'GIS' } })
    expect(change).toHaveBeenLastCalledWith([plans, { area: 'geodata', siteUrl: 'https://x/sites/fw', path: 'GIS' }])
    fireEvent.change(screen.getByLabelText(areas.plans), { target: { value: '' } })
    expect(change).toHaveBeenLastCalledWith([])
  })

  it('takes no folder without a site', () => {
    render(<SharePointFolders sources={[]} onChange={vi.fn()} />)
    expect((screen.getByLabelText(areas.plans) as HTMLInputElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(P.site), { target: { value: 'https://x/sites/fw' } })
    expect((screen.getByLabelText(areas.plans) as HTMLInputElement).disabled).toBe(false)
  })
})

describe('searching all settings', () => {
  const FILE = 'doctrine:\n  contactIntervalMin: 4  # Minutes\n  # alarmBar: 100\nreport:\n  hoursRounding:\n    # stepMin: 30\n'

  it('shows a hit under the headings it stands in, also one on its default', () => {
    expect(matchingLines(FILE, 'alarmbar')).toEqual(['doctrine:', '  # alarmBar: 100'])
    expect(matchingLines(FILE, 'stepMin')).toEqual(['report:', '  hoursRounding:', '    # stepMin: 30'])
    expect(matchingLines(FILE, 'gibtsnicht')).toEqual([])
  })
})
