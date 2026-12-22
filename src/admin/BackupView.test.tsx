// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'

// The history is what somebody whose configuration does not load has come for: it reads on its
// own while the page still shows its one loading line, and that line is bounded.

const config = vi.hoisted(() => ({ value: { draft: null as unknown, loadError: null as string | null, applyServerConfig: () => {} } }))
vi.mock('./ConfigContext', () => ({ useConfig: () => config.value }))
const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn(async (_path: string) => []) }))
vi.mock('../lib/api', () => ({ apiGet, apiPost: vi.fn() }))

const { BackupView } = await import('./BackupView')
const { FIRST_READS_MAX_MS } = await import('../lib/firstReads')
const { appConfig } = await import('./adminAppConfig')

afterEach(() => { cleanup(); vi.useRealTimers() })

it('reads the history while the configuration hangs, and shows it after the bound', async () => {
  vi.useFakeTimers()
  render(<BackupView />)
  await act(async () => {})
  expect(apiGet).toHaveBeenCalledWith('/api/config/history')
  const history = () => screen.getByText(appConfig.copy.admin.backup.histTitle).closest('[hidden]')
  expect(history()).not.toBeNull()
  act(() => { vi.advanceTimersByTime(FIRST_READS_MAX_MS) })
  expect(history()).toBeNull()
})
