// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { appConfig } from '../../config/appConfig'
import { getVisit } from '../../objectVisits/api'
import { AnswersPage } from './AnswersPage'
import { OvContext, type OvShared } from './ovContext'
import { WorkList } from './WorkList'

vi.mock('../../objectVisits/api', async (orig) => ({ ...await orig<typeof import('../../objectVisits/api')>(), getVisit: vi.fn() }))
afterEach(cleanup)
const C = appConfig.copy.objectVisits
const reloadCatalogue = vi.fn()
const shown = (page: React.ReactNode, cat: unknown) =>
  render(<OvContext.Provider value={{ cat, reloadCatalogue, locals: [], summaries: [], go: vi.fn() } as unknown as OvShared}>{page}</OvContext.Provider>)

it('a list that did not load is not «unknown», and is asked for again', () => {
  shown(<WorkList listRef="l1" />, { state: 'missing' })
  expect(screen.queryByText(C.listUnknown)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: C.retry }))
  expect(reloadCatalogue).toHaveBeenCalled()
  cleanup()
  shown(<WorkList listRef="l1" />, { state: 'ready', catalogue: { lists: [] } })
  expect(screen.getByText(C.listUnknown)).toBeTruthy()
})

it('the answers of a visit are asked for again', async () => {
  vi.mocked(getVisit).mockRejectedValueOnce(new Error('offline')).mockReturnValue(new Promise(() => {}))
  shown(<AnswersPage id="v1" />, null)
  await screen.findByText(C.visitMissing)
  fireEvent.click(screen.getByRole('button', { name: C.retry }))
  expect(getVisit).toHaveBeenCalledTimes(2)
})
