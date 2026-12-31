// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('../lib/api', async (orig) => ({ ...await orig<typeof import('../lib/api')>(), apiGet: vi.fn(async () => { throw new Error('down') }) }))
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
