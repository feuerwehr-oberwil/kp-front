// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { appConfig } from '../config/appConfig'
import { ApiError } from '../lib/api'

const api = vi.hoisted(() => ({ execute: vi.fn(), preview: vi.fn() }))
vi.mock('../lib/incidents', () => ({
  personnelSyncPreview: api.preview,
  personnelSyncExecute: api.execute,
}))
const ui = vi.hoisted(() => ({ toast: vi.fn() }))
vi.mock('../lib/ui', () => ({ toast: ui.toast }))
const { PersonnelSyncDialog } = await import('./PersonnelSyncDialog')

beforeEach(() => { api.preview.mockReset().mockResolvedValue({ new: [{}], updated: [], unchanged: [], stale: [] }) })
afterEach(cleanup)

// duck sweep FEEDBACK.12 (17.11.2026): a failed sync replaced the whole sheet with its error line,
// and the button to try again went with it
describe('PersonnelSyncDialog – a sync that fails', () => {
  it('is said by a toast, and the sheet keeps its counts and its «Synchronisieren»', async () => {
    api.execute.mockRejectedValueOnce(new Error('Divera antwortet nicht'))
    render(<PersonnelSyncDialog provider="Divera" onClose={() => {}} onSynced={() => {}} />)
    const sync = await screen.findByRole('button', { name: appConfig.copy.personnelSync.sync })
    fireEvent.click(sync)
    await waitFor(() => expect(ui.toast).toHaveBeenCalledWith('Divera antwortet nicht', expect.objectContaining({ tone: 'fail' })))
    expect(await screen.findByRole('button', { name: appConfig.copy.personnelSync.sync })).toBeTruthy()
    expect(screen.queryByText('Divera antwortet nicht')).toBeNull()
  })

  it('without an answer in time it goes on at the server: no failure, and the list is read again', async () => {
    api.execute.mockRejectedValueOnce(Object.assign(new ApiError(0, 'Keine Antwort'), { timedOut: true }))
    const onSynced = vi.fn()
    render(<PersonnelSyncDialog provider="Divera" onClose={() => {}} onSynced={onSynced} />)
    fireEvent.click(await screen.findByRole('button', { name: appConfig.copy.personnelSync.sync }))
    await waitFor(() => expect(onSynced).toHaveBeenCalled())
    expect(ui.toast).toHaveBeenLastCalledWith(appConfig.copy.personnelSync.stillRunning, expect.anything())
  })
})

it('a preview that did not load is asked for again from inside its message', async () => {
  api.preview.mockRejectedValueOnce(new Error('Divera antwortet nicht'))
  render(<PersonnelSyncDialog provider="Divera" onClose={() => {}} onSynced={() => {}} />)
  const box = (await screen.findByText('Divera nicht abgefragt: Divera antwortet nicht')).closest<HTMLElement>('.form-warn')!
  fireEvent.click(within(box).getByRole('button', { name: appConfig.copy.capture.retry }))
  expect(await screen.findByRole('button', { name: appConfig.copy.personnelSync.sync })).toBeTruthy()
})
