// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { appConfig } from '../config/appConfig'
import { loadHelpCopy } from '../config/copy/help'
import { HelpSheet } from './HelpSheet'

vi.mock('../components/HelpOverlay', () => ({ HelpOverlay: () => <div>Hilfetext</div> }))
vi.mock('../config/copy/help', () => ({ loadHelpCopy: vi.fn() }))
vi.mock('../lib/reportError', () => ({ reportClientError: vi.fn() }))

// One flow, because the lazy view is a module-level singleton: its state carries over between tests.
it('a tap before the chunk is in opens a window that closes; a chunk that failed loads on «Ansicht neu aufbauen»', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {}) // React logs the caught chunk error
  let fail!: (e: Error) => void
  vi.mocked(loadHelpCopy).mockReturnValueOnce(new Promise((_, reject) => { fail = reject })).mockResolvedValue()
  const onClose = vi.fn()
  render(<HelpSheet onClose={onClose} />)
  expect(screen.getByRole('dialog').textContent).toContain(appConfig.copy.loading)
  fireEvent.click(screen.getByRole('button', { name: appConfig.copy.closeDialog }))
  expect(onClose).toHaveBeenCalledOnce()

  fail(new Error('Failed to fetch dynamically imported module'))
  fireEvent.click(await screen.findByRole('button', { name: appConfig.copy.surfaceError.retry }))
  expect(await screen.findByText('Hilfetext')).toBeTruthy()
})
