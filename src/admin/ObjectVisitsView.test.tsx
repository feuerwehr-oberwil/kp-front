// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('../lib/api', async (orig) => ({ ...await orig<typeof import('../lib/api')>(), apiGet: vi.fn(async () => { throw new Error('down') }) }))
const deliveries = vi.hoisted(() => ({ adminDeliveries: vi.fn(async (): Promise<object[]> => { throw new Error('down') }) }))
vi.mock('../objectVisits/api', async (orig) => ({ ...await orig<typeof import('../objectVisits/api')>(), adminDeliveries: deliveries.adminDeliveries, adminRetryDeliveries: vi.fn(async () => {}) }))
vi.mock('./ConfigContext', () => ({ useConfig: () => ({ draft: { objectVisits: { enabled: true } }, set: vi.fn() }), getPath: () => undefined }))

const { ObjectVisitsView } = await import('./ObjectVisitsView')
const { appConfig } = await import('./adminAppConfig')
const { apiGet } = await import('../lib/api')
const T = appConfig.copy.admin.objectVisits

afterEach(cleanup)

// a new key locks out the system that holds the old one
it('offers no new integration key while it is not known whether one is set', async () => {
  await act(async () => { render(<ObjectVisitsView onNavigate={() => {}} />) })
  expect(screen.queryByRole('button', { name: T.keyGenerate })).toBeNull()
  const asked = vi.mocked(apiGet).mock.calls.length
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: appConfig.copy.admin.common.retry })[0]) })
  expect(vi.mocked(apiGet).mock.calls.length).toBe(asked + 1)
})

it('says so when the filings could not be read again after «Erneut versuchen», and keeps the rows', async () => {
  const { adminDeliveries } = deliveries
  adminDeliveries.mockResolvedValueOnce([{ visitId: 'v1', objectName: 'ARA', destination: 'sp', state: 'failed', attempts: 3 }]).mockRejectedValueOnce(new Error('down'))
  await act(async () => { render(<ObjectVisitsView onNavigate={() => {}} />) })
  const unread = screen.queryAllByText(T.loadFailed).length
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: T.retryAll })) })
  expect(screen.getByText('ARA')).toBeTruthy()
  expect(screen.getAllByText(T.loadFailed)).toHaveLength(unread + 1)
})
