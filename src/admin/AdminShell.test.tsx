// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiGet, apiPut, prefs, savePrefs, station } = vi.hoisted(() => ({
  station: {} as { crew?: { enabled: boolean } },
  apiGet: vi.fn(), apiPut: vi.fn(), prefs: { adminSection: '' }, savePrefs: vi.fn(),
}))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ logout: vi.fn() }) }))
vi.mock('../lib/prefs', () => ({ loadPrefs: () => prefs, savePrefs }))
vi.mock('../lib/api', async (original) => ({ ...await original<typeof import('../lib/api')>(), apiGet, apiPut }))
// Branding refresh after a successful save is independent of the shared-draft lifetime.
vi.mock('../lib/deploymentConfig', async (original) => ({
  ...await original<typeof import('../lib/deploymentConfig')>(),
  loadDeploymentConfig: vi.fn(async () => ({})), applyDeploymentBranding: vi.fn(), getDeploymentConfig: () => station,
}))
vi.mock('./StatusView', () => ({ StatusView: () => <p>status page</p> }))
vi.mock('./SettingsFileView', () => ({ SettingsFileView: () => <p>all settings</p> }))
vi.mock('./RosterView', async () => {
  const { Select } = await import('./ui')
  return { RosterView: () => <><p>personnel page</p><Select value="sdt" onChange={() => {}} ariaLabel="Rang" options={[{ value: 'sdt', label: 'Sdt' }, { value: 'kpl', label: 'Kpl' }]} /></> }
})
vi.mock('./CrewView', () => ({ CrewView: () => <p>phones page</p> }))
vi.mock('./MembersView', () => ({ MembersView: () => <p>accounts page</p> }))
vi.mock('./ConfigSections', async () => {
  const { useConfig } = await import('./ConfigContext')
  function Edit() {
    const { set, draft } = useConfig()
    return <><button onClick={() => set(['identity', 'appName'], 'Changed station')}>edit station</button><span>{draft?.identity?.appName}</span></>
  }
  return { IdentitySection: Edit }
})

import { AdminShell } from './AdminShell'
import { ApiError } from '../lib/api'
import { appConfig } from './adminAppConfig'
const C = appConfig.copy.admin

beforeEach(() => {
  vi.clearAllMocks()
  prefs.adminSection = ''
  delete station.crew
  window.history.replaceState(null, '', '/admin')
  apiGet.mockResolvedValue({ identity: { appName: 'Station' }, version: 'v1' })
  apiPut.mockResolvedValue({ identity: { appName: 'Changed station' }, version: 'v2' })
})
afterEach(cleanup)

async function mount() { await act(async () => { render(<AdminShell />) }) }
function go(path: string) {
  window.history.replaceState(null, '', path)
  fireEvent.popState(window)
}

describe('admin shell navigation', () => {
  it('uses a direct URL before the remembered page and canonicalizes an old bookmark', async () => {
    prefs.adminSection = 'mitglieder'
    window.history.replaceState(null, '', '/admin/journal')
    await mount()
    expect(window.location.pathname).toBe('/admin/einstellungen/einstellungen')
  })

  it('opens the remembered page only at the bare entry, and opens its area', async () => {
    prefs.adminSection = 'mitglieder'
    await mount()
    expect(screen.getByText('accounts page')).toBeTruthy()
    expect(window.location.pathname).toBe('/admin/leute/mitglieder')
    expect(screen.getByRole('link', { name: C.nav.mitglieder.label }).getAttribute('aria-current')).toBe('page')
  })

  it('follows page links and popstate without remounting or losing the configuration draft', async () => {
    window.history.replaceState(null, '', '/admin/identitaet')
    await mount()
    fireEvent.click(screen.getByText('edit station'))
    act(() => go('/admin/leute/mannschaft'))
    expect(screen.getByText('personnel page')).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: C.nav.mitglieder.label }))
    expect(window.location.pathname).toBe('/admin/leute/mitglieder')
    expect(screen.getByText('accounts page')).toBeTruthy()
    await act(async () => { window.history.back() })
    await waitFor(() => expect(screen.getByText('personnel page')).toBeTruthy())
    await act(async () => { window.history.forward() })
    await waitFor(() => expect(screen.getByText('accounts page')).toBeTruthy())
    act(() => go('/admin/station/identitaet'))
    expect(screen.getByText('Changed station')).toBeTruthy()
    expect(apiGet).toHaveBeenCalledTimes(1)
  })

  it('has the page of the phones only while the crew module is on', async () => {
    window.history.replaceState(null, '', '/admin/leute/telefone')
    await mount()
    expect(screen.queryByRole('link', { name: C.nav.telefone.label })).toBeNull()
    expect(screen.getByText('personnel page')).toBeTruthy()
    cleanup()
    station.crew = { enabled: true }
    await mount()
    expect(screen.getByRole('link', { name: C.nav.telefone.label })).toBeTruthy()
    expect(await screen.findByText('phones page')).toBeTruthy()
  })

  it('opens an area on its first page and offers its other pages as tabs', async () => {
    await mount()
    expect(screen.queryByRole('link', { name: C.nav.mitglieder.label })).toBeNull()
    fireEvent.click(screen.getByRole('link', { name: C.nav.groupPeople }))
    expect(screen.getByText('personnel page')).toBeTruthy()
    expect(window.location.pathname).toBe('/admin/leute/mannschaft')
    fireEvent.click(screen.getByRole('link', { name: C.nav.mitglieder.label }))
    expect(screen.getByText('accounts page')).toBeTruthy()
  })

  it('opens Status for an unknown explicit path, even with a different device preference', async () => {
    prefs.adminSection = 'mitglieder'
    window.history.replaceState(null, '', '/admin/not-a-page')
    await mount()
    expect(screen.getByText('status page')).toBeTruthy()
    expect(window.location.pathname).toBe('/admin/status/status')
  })

  it('keeps a refused save visible once on an unrelated page', async () => {
    apiPut.mockRejectedValue(new ApiError(422, 'Coordinate refused'))
    window.history.replaceState(null, '', '/admin/identitaet')
    await mount()
    expect(screen.getByRole('status').textContent).toBe('')
    fireEvent.click(screen.getByText('edit station'))
    act(() => go('/admin/leute/mitglieder'))
    await waitFor(() => expect(within(screen.getByRole('status')).getByText('Coordinate refused')).toBeTruthy())
    expect(screen.getAllByText('Coordinate refused')).toHaveLength(1)
    expect(screen.getByText('accounts page')).toBeTruthy()
    act(() => go('/admin/station/identitaet'))
    expect(screen.getAllByText('Coordinate refused')).toHaveLength(1)
    expect(screen.getByText('Changed station')).toBeTruthy()
  })
})

// UX pattern sweep 29.11.2026 (#905 review): Esc on an open Select behind the drawer's scrim closed
// the list AND the drawer – the key bubbled on to the drawer's own Esc
describe('admin shell · the phone drawer', () => {
  it('Esc on an open Select closes its list alone, the drawer stays', async () => {
    window.history.replaceState(null, '', '/admin/leute/mannschaft')
    await mount()
    const toggle = screen.getByRole('button', { name: C.shell.openSections })
    fireEvent.click(toggle)
    const rang = screen.getByRole('button', { name: 'Rang' })
    fireEvent.click(rang)
    expect(screen.getByRole('listbox')).toBeTruthy()
    fireEvent.keyDown(rang, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })
})
