// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { OfflineReadiness } from './OfflineReadiness'
import { appConfig } from '../../config/appConfig'

// The one thing pinned here: a running download has a way out. «Abbrechen» stands beside the
// percentage while the bar is up, calls the caller's abort, and is gone with the bar.

// installed-app view, so the readiness list (and the bar) renders instead of the browser card
vi.mock('../../lib/installPrompt', () => ({ isStandalone: () => true, getInstallPlatform: () => 'ios' }))
vi.mock('../../lib/storageBudget', () => ({ estimateStorage: async () => null }))

const base = {
  probeUrls: { tiles: [], plan: null, references: [] },
  symbolsReady: true, planCount: 0, objectLabel: null,
  weatherOk: false, weatherError: false, personnelCount: 0,
  syncStatus: 'synced' as const, lastSyncedAt: null,
  onLoadAll: () => {}, onCancel: () => {},
}

afterEach(cleanup)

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

vi.mock('../../lib/karte/stationAddresses', () => ({
  storedAddresses: async () => ({ rows: Array(29_374), generatedAt: '2026-12-06' }),
}))

it('pairs the address label with a short count', async () => {
  render(<OfflineReadiness {...base} loading={false} progress={null} />)
  const count = await screen.findByText('29 374 Adressen')
  expect(count.parentElement?.querySelector('.or-label')?.textContent).toBe('Adresssuche')
})
