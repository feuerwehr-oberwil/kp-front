// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyLocale } from '../config/copy'
import { loadAdminCopy } from '../config/copy/admin'
import AdminApp from './AdminApp'

vi.mock('../lib/auth', () => ({ useAuth: () => ({ logout: vi.fn() }) }))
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

    expect(await screen.findByText('Déverrouiller l\'administration')).toBeTruthy()
    await waitFor(() => expect(document.title).toBe('KP Front — Administration'))
  })
})
