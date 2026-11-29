// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiGet, apiPut, prefs, savePrefs } = vi.hoisted(() => ({
  apiGet: vi.fn(), apiPut: vi.fn(), prefs: { adminSection: '' }, savePrefs: vi.fn(),
}))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ logout: vi.fn() }) }))
vi.mock('../lib/prefs', () => ({ loadPrefs: () => prefs, savePrefs }))
vi.mock('../lib/api', async (original) => ({ ...await original<typeof import('../lib/api')>(), apiGet, apiPut }))
// Branding refresh after a successful save is independent of the shared-draft lifetime.
vi.mock('../lib/deploymentConfig', async (original) => ({
  ...await original<typeof import('../lib/deploymentConfig')>(),
  loadDeploymentConfig: vi.fn(async () => ({})), applyDeploymentBranding: vi.fn(),
}))
vi.mock('./SystemView', () => ({ SystemView: () => <p>system page</p> }))
vi.mock('./RosterView', async () => {
  const { Select } = await import('./ui')
  return { RosterView: () => <><p>personnel page</p><Select value="sdt" onChange={() => {}} ariaLabel="Rang" options={[{ value: 'sdt', label: 'Sdt' }, { value: 'kpl', label: 'Kpl' }]} /></> }
})
vi.mock('./MembersView', () => ({ MembersView: () => <p>accounts page</p> }))
vi.mock('./ConfigSections', async () => {
  const { useConfig } = await import('./ConfigContext')
  function Edit() {
    const { set, draft } = useConfig()
    return <><button onClick={() => set(['identity', 'appName'], 'Changed station')}>edit station</button><span>{draft?.identity?.appName}</span></>
  }
  return { IdentitySection: Edit, ReportSection: () => <p>report page</p> }
})

import { AdminShell } from './AdminShell'
import { resetLayers } from '../lib/overlays/layer'
import { appHistoryDepth, whenSettled } from '../objectVisits/route'
import { ApiError } from '../lib/api'
import { appConfig } from '../config/appConfig'
const C = appConfig.copy.admin

beforeEach(() => {
  vi.clearAllMocks()
  prefs.adminSection = ''
  window.history.replaceState(null, '', '/admin')
  apiGet.mockResolvedValue({ identity: { appName: 'Station' }, version: 'v1' })
  apiPut.mockResolvedValue({ identity: { appName: 'Changed station' }, version: 'v2' })
})
afterEach(() => { cleanup(); resetLayers() })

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
    expect(window.location.pathname).toBe('/admin/station/rapport')
  })

  it('opens the remembered page only at the bare entry, and opens its area', async () => {
    prefs.adminSection = 'mitglieder'
    await mount()
    expect(screen.getByText('accounts page')).toBeTruthy()
    expect(window.location.pathname).toBe('/admin/personal/mitglieder')
    expect(screen.getByRole('link', { name: C.nav.mitglieder.label }).getAttribute('aria-current')).toBe('page')
  })

  it('follows page links and popstate without remounting or losing the configuration draft', async () => {
    window.history.replaceState(null, '', '/admin/identitaet')
    await mount()
    fireEvent.click(screen.getByText('edit station'))
    act(() => go('/admin/personal/mannschaft'))
    expect(screen.getByText('personnel page')).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: C.nav.mitglieder.label }))
    expect(window.location.pathname).toBe('/admin/personal/mitglieder')
    expect(screen.getByText('accounts page')).toBeTruthy()
    await act(async () => { window.history.back() })
    await waitFor(() => expect(screen.getByText('personnel page')).toBeTruthy())
    await act(async () => { window.history.forward() })
    await waitFor(() => expect(screen.getByText('accounts page')).toBeTruthy())
    act(() => go('/admin/station/identitaet'))
    expect(screen.getByText('Changed station')).toBeTruthy()
    expect(apiGet).toHaveBeenCalledTimes(1)
  })

  it('opens an area without navigating and follows its actual page link', async () => {
    await mount()
    fireEvent.click(screen.getByText(C.nav.groupPersonen))
    expect(screen.getByText('system page')).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('link', { name: C.nav.mannschaft.label })).toBeTruthy())
    fireEvent.click(screen.getByRole('link', { name: C.nav.mannschaft.label }))
    expect(screen.getByText('personnel page')).toBeTruthy()
    expect(window.location.pathname).toBe('/admin/personal/mannschaft')
  })

  it('opens System for an unknown explicit path, even with a different device preference', async () => {
    prefs.adminSection = 'mitglieder'
    window.history.replaceState(null, '', '/admin/not-a-page')
    await mount()
    expect(screen.getByText('system page')).toBeTruthy()
    expect(window.location.pathname).toBe('/admin/uebersicht/system')
  })

  it('keeps a refused save visible once on an unrelated page', async () => {
    apiPut.mockRejectedValue(new ApiError(422, 'Coordinate refused'))
    window.history.replaceState(null, '', '/admin/identitaet')
    await mount()
    expect(screen.getByRole('status').textContent).toBe('')
    fireEvent.click(screen.getByText('edit station'))
    act(() => go('/admin/personal/mitglieder'))
    await waitFor(() => expect(within(screen.getByRole('status')).getByText('Coordinate refused')).toBeTruthy())
    expect(screen.getAllByText('Coordinate refused')).toHaveLength(1)
    expect(screen.getByText('accounts page')).toBeTruthy()
    act(() => go('/admin/station/identitaet'))
    expect(screen.getAllByText('Coordinate refused')).toHaveLength(1)
    expect(screen.getByText('Changed station')).toBeTruthy()
  })
})

// back = Esc (UX pattern sweep 29.11.2026): on a phone the back gesture left the admin with the
// sections drawer open; and a page picked IN the drawer must cost one back, not two
describe('admin shell · the phone drawer and the native back', () => {
  // the sidebar is the drawer up to 1024px – what the drawer's back registration asks
  const media = { drawer: true, on: new Set<() => void>() }
  beforeEach(() => {
    media.drawer = true
    vi.stubGlobal('matchMedia', (q: string) => ({
      get matches() { return q.includes('1024') && media.drawer },
      addEventListener: (_: string, f: () => void) => media.on.add(f), removeEventListener: (_: string, f: () => void) => media.on.delete(f),
    }))
  })
  afterEach(() => { vi.unstubAllGlobals(); media.on.clear() })
  const tick = () => act(() => new Promise((r) => setTimeout(r, 0)))
  /** one back press, and every step it takes landed */
  const back = (steps = 1) => act(async () => {
    const landed = new Promise((r) => { let n = 0; const on = () => { if (++n === steps) { window.removeEventListener('popstate', on); r(null) } }; window.addEventListener('popstate', on) })
    window.history.back()
    await landed
  })

  it('closes the drawer; a page picked in it is one back from the page before, and one forward', async () => {
    window.history.replaceState(null, '', '/admin/personal/mannschaft')
    await mount()
    const toggle = screen.getByRole('button', { name: C.shell.openSections })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await tick()
    await back()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(window.location.pathname).toBe('/admin/personal/mannschaft')
    fireEvent.click(toggle)
    await tick()
    fireEvent.click(screen.getByRole('link', { name: C.nav.mitglieder.label }))
    await tick()
    expect(screen.getByText('accounts page')).toBeTruthy()
    // the page took the drawer's entry: one back, the page before; forward, the page again
    await back()
    expect(window.location.pathname).toBe('/admin/personal/mannschaft')
    expect(screen.getByText('personnel page')).toBeTruthy()
    await act(async () => {
      const landed = new Promise((r) => window.addEventListener('popstate', r, { once: true }))
      window.history.forward()
      await landed
    })
    expect(window.location.pathname).toBe('/admin/personal/mitglieder')
    expect(screen.getByText('accounts page')).toBeTruthy()
  })

  it('the drawer\'s back leaves the sidebar as it was – only another page shows a page', async () => {
    window.history.replaceState(null, '', '/admin/personal/mannschaft')
    await mount()
    const toggle = screen.getByRole('button', { name: C.shell.openSections })
    fireEvent.click(toggle)
    const other = [...document.querySelectorAll<HTMLDetailsElement>('details.adm-side-group')].find((d) => !d.open)!
    other.open = true
    fireEvent(other, new Event('toggle'))
    await tick()
    await back()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(other.open).toBe(true)
  })

  it('a page picked with a Select left open (the keyboard) is one back and one forward away', async () => {
    window.history.replaceState(null, '', '/admin/personal/mannschaft')
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Rang' }))
    expect(screen.getByRole('listbox')).toBeTruthy()
    await tick()
    fireEvent.click(screen.getByRole('link', { name: C.nav.mitglieder.label }))
    await tick()
    expect(screen.getByText('accounts page')).toBeTruthy()
    await back()
    expect(window.location.pathname).toBe('/admin/personal/mannschaft')
    await act(async () => {
      const landed = new Promise((r) => window.addEventListener('popstate', r, { once: true }))
      window.history.forward()
      await landed
    })
    expect(window.location.pathname).toBe('/admin/personal/mitglieder')
    expect(screen.getByText('accounts page')).toBeTruthy()
  })

  // Sol r3: the press that picks the page closes the Select first – its entry's walk is under way
  // when the click pushes, and the page bounced back
  it('a page picked by the press that closes a Select stays picked', async () => {
    window.history.replaceState(null, '', '/admin/personal/mannschaft')
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Rang' }))
    await tick()
    const link = screen.getByRole('link', { name: C.nav.mitglieder.label })
    fireEvent.pointerDown(link)
    fireEvent.click(link)
    await act(() => new Promise<void>((r) => whenSettled(r)))
    await tick()
    expect(window.location.pathname).toBe('/admin/personal/mitglieder')
    expect(screen.getByText('accounts page')).toBeTruthy()
  })

  it('an iPad turned past the drawer breakpoint keeps no back entry for the drawer', async () => {
    await mount()
    const floor = appHistoryDepth()
    fireEvent.click(screen.getByRole('button', { name: C.shell.openSections }))
    await tick()
    expect(appHistoryDepth()).toBe(floor + 1)
    const landed = new Promise((r) => window.addEventListener('popstate', r, { once: true }))
    act(() => { media.drawer = false; media.on.forEach((f) => f()) })
    await act(async () => { await landed })
    expect(appHistoryDepth()).toBe(floor)
  })

  // FIX-905 · 5: Esc on an open Select behind the drawer's scrim closed the list AND the drawer
  it('Esc on an open Select closes its list alone, the drawer stays', async () => {
    window.history.replaceState(null, '', '/admin/personal/mannschaft')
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
