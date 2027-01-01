// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { appConfig } from '../../config/appConfig'
import { decideKpRueckLink, type KpRueckLink } from '../../lib/incidents'

vi.mock('../../lib/incidents', () => ({ decideKpRueckLink: vi.fn(async () => undefined) }))
const confirmDialog = vi.fn(async () => true)
const toast = vi.fn()
vi.mock('../../lib/ui', () => ({ confirmDialog: () => confirmDialog(), toast: (...a: unknown[]) => toast(...a) }))

const { KpRueckLine } = await import('./KpRueckLine')
const C = appConfig.copy.intake.kpRueckLink
const linked: KpRueckLink = { status: 'linked', number: 14, as_of: '2027-01-01T13:32:00Z', silent: false, report_open: null }
const decide = vi.mocked(decideKpRueckLink)

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('the line of the live link', () => {
  it('names the card and the last time KP Rück was heard', () => {
    render(<KpRueckLine id="i1" link={linked} />)
    expect(screen.getByText(/^Mit KP Rück verbunden · Einsatz 14 · Stand \d\d:\d\d Uhr$/)).toBeTruthy()
  })

  it('separates only after the question, and then offers to join again', async () => {
    confirmDialog.mockResolvedValueOnce(false)
    render(<KpRueckLine id="i1" link={linked} />)
    fireEvent.click(screen.getByRole('button', { name: C.release }))
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalledOnce())
    expect(decide).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: C.release }))
    fireEvent.click(await screen.findByRole('button', { name: C.reconnect }))
    await vi.waitFor(() => expect(decide.mock.calls).toEqual([['i1', true], ['i1', false]]))
  })

  it('keeps what stands when the server did not take it', async () => {
    decide.mockRejectedValueOnce(new Error('offline'))
    render(<KpRueckLine id="i1" link={linked} />)
    fireEvent.click(screen.getByRole('button', { name: C.release }))
    await vi.waitFor(() => expect(toast).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: C.release })).toBeTruthy()
  })

  it('says it when KP Rück is silent', () => {
    render(<KpRueckLine id="i1" link={{ ...linked, silent: true }} />)
    expect(screen.getByText(/^KP Rück antwortet nicht · Einsatz 14 · Stand/)).toBeTruthy()
  })
})
