// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyLocale } from '../config/copy'
import { loadAdminCopy } from '../config/copy/admin'
import { DENIAL_CHANNEL } from '../lib/signOutOwed'
import { getAdminSession } from './adminAuth'
import AdminApp from './AdminApp'

vi.mock('./AdminShell', () => ({ AdminShell: ({ onSignedOut }: { onSignedOut: () => void }) => <><p>Verwaltung offen</p><button onClick={onSignedOut}>Abmelden</button></> }))
vi.mock('./adminAuth', () => ({
  getAdminSession: vi.fn(async () => ({ configured: true, authenticated: false })),
  adminLogin: vi.fn(),
  adminLogout: vi.fn(),
}))

afterEach(async () => {
  cleanup()
  await applyLocale('de-CH')
  await loadAdminCopy()
})

// The admin texts are their own part (config/copy/admin.ts). The station language can land after
// /admin rendered – main.tsx stops waiting for it after its boot budget – and /admin follows it.
describe('AdminApp and a language that lands late', () => {
  it('re-renders the open gate and its title in the station language', async () => {
    render(<AdminApp />)
    expect(await screen.findByText('Verwaltung entsperren')).toBeTruthy()
    // the title is set in a passive effect, a task AFTER the gate is drawn: under load it lands
    // after a plain read, so wait for it
    await waitFor(() => expect(document.title).toBe('KP Front — Verwaltung'))

    await applyLocale('fr')

    expect(await screen.findByText('Déverrouiller l’administration')).toBeTruthy()
    await waitFor(() => expect(document.title).toBe('KP Front — Administration'))
  })
})

describe('AdminApp and an «Abmelden» in another tab', () => {
  it('closes only when the server ended the Verwaltung too', async () => {
    vi.mocked(getAdminSession).mockResolvedValue({ configured: true, authenticated: true })
    render(<AdminApp />)
    expect(await screen.findByText('Verwaltung offen')).toBeTruthy()
    const other = new BroadcastChannel(DENIAL_CHANNEL)

    // the login of the app ended by itself: the Verwaltung has a session of its own
    const asked = vi.mocked(getAdminSession).mock.calls.length
    other.postMessage('denied')
    await waitFor(() => expect(vi.mocked(getAdminSession).mock.calls.length).toBe(asked + 1))
    expect(screen.getByText('Verwaltung offen')).toBeTruthy()

    vi.mocked(getAdminSession).mockResolvedValue({ configured: true, authenticated: false })
    other.postMessage('denied')
    expect(await screen.findByText('Verwaltung entsperren')).toBeTruthy()
    other.close()
  })

  it('closes too when the server gives no answer', async () => {
    vi.mocked(getAdminSession).mockResolvedValue({ configured: true, authenticated: true })
    render(<AdminApp />)
    expect(await screen.findByText('Verwaltung offen')).toBeTruthy()
    vi.mocked(getAdminSession).mockRejectedValue(new TypeError('no network'))
    const other = new BroadcastChannel(DENIAL_CHANNEL)
    other.postMessage('denied')
    expect(await screen.findByText('Verwaltung entsperren')).toBeTruthy()
    other.close()
  })

  it('does not open on an answer from before the sign-out', async () => {
    let first = (_: Awaited<ReturnType<typeof getAdminSession>>) => {}
    vi.mocked(getAdminSession).mockReset()
      .mockReturnValueOnce(new Promise((resolve) => { first = resolve }))
      .mockResolvedValue({ configured: true, authenticated: false })
    render(<AdminApp />)
    const other = new BroadcastChannel(DENIAL_CHANNEL)
    other.postMessage('denied')
    await waitFor(() => expect(getAdminSession).toHaveBeenCalledTimes(2))
    first({ configured: true, authenticated: true })
    expect(await screen.findByText('Verwaltung entsperren')).toBeTruthy()
    other.close()
  })
})

it('a server that does not answer is not «entsperren»: it is asked again', async () => {
  vi.mocked(getAdminSession).mockReset().mockRejectedValueOnce(new TypeError('no network')).mockResolvedValue({ configured: true, authenticated: true })
  render(<AdminApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Erneut versuchen' }))
  expect(await screen.findByText('Verwaltung offen')).toBeTruthy()
})

describe('AdminApp and the way out', () => {
  it('«Abmelden» locks the Verwaltung, and the locked page leads back to the Karte', async () => {
    vi.mocked(getAdminSession).mockResolvedValue({ configured: true, authenticated: true })
    render(<AdminApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Abmelden' }))
    expect(await screen.findByText('Verwaltung entsperren')).toBeTruthy()
    expect(screen.getByRole('link', { name: '← Zur Karte' }).getAttribute('href')).toBe('/')
    expect(screen.queryByRole('button', { name: 'Abmelden' })).toBeNull()
  })
})
