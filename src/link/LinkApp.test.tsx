// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appConfig } from '../config/appConfig'
import { LINK_AWAITING_POLL_MS, LINK_CLOSED_FOLLOW_MS, type LinkExchange } from '../lib/incidentLink'
import LinkApp from './LinkApp'

/* An Atemschutz-Link RELOADED while its Einsatz is closed (staging r6, F2, 26.09.2026). It used to
 * read the exchange's 404 as «the alarm has only just come in», spin, settle on «nicht abrufbar»
 * and stay there after «Wieder öffnen» until someone tapped «Erneut versuchen». Now the exchange
 * says «closed», the page shows that — with the time — and asks again once a minute on its own,
 * so the reopen brings the board back without a tap. */

const answers = vi.hoisted(() => ({ next: [] as LinkExchange[], calls: 0, probeOffline: false, refused: false, picked: [] as (string | undefined)[] }))
vi.mock('../lib/incidentLink', async () => {
  const actual = await vi.importActual<typeof import('../lib/incidentLink')>('../lib/incidentLink')
  const exchange = async (_token?: string, picked?: string): Promise<LinkExchange> => {
    answers.calls += 1
    answers.picked.push(picked)
    return answers.next.length > 1 ? answers.next.shift()! : answers.next[0]
  }
  return {
    ...actual,
    exchangeLinkToken: exchange,
    openIncidentLink: (token: string, opts: Parameters<typeof actual.openIncidentLink>[1] = {}) =>
      actual.openIncidentLink(token, { ...opts, exchange }),
  }
})
vi.mock('../App', () => ({ default: () => <div data-testid="the-board" /> }))
vi.mock('../lib/auth', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({ user: answers.probeOffline || answers.refused ? null : { id: 'link' }, loading: false, probeUnreachable: answers.probeOffline }),
}))

const C = appConfig.copy.incidentLink
const closed: LinkExchange = { ok: false, reason: 'closed', closedAt: '2026-09-26T01:12:00Z' }

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  answers.next = []; answers.calls = 0; answers.picked = []; answers.probeOffline = false; answers.refused = false
  window.history.replaceState(null, '', '/l/a-per-incident-secret')
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('network returns to a link phone', () => {
  it('exchanges again if the network dropped between the exchange and the session probe', async () => {
    answers.probeOffline = true
    answers.next = [{ ok: true, incidentId: 'inc-1' }, { ok: false, reason: 'invalid' }]
    render(<LinkApp />)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(screen.getByText(C.offlineTitle)).toBeTruthy()
    answers.probeOffline = false
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(screen.getByText(C.invalidTitle)).toBeTruthy()
    expect(screen.queryByTestId('the-board')).toBeNull()
  })

  it('revalidates after an offline reload and never treats a refusal as a transient failure', async () => {
    const offline = { ok: false, reason: 'offline' } as const
    answers.next = [offline, offline, { ok: false, reason: 'invalid' }]
    render(<LinkApp />)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(screen.getByText(C.offlineTitle)).toBeTruthy()
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(answers.calls).toBe(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000) })
    expect(screen.getByText(C.invalidTitle)).toBeTruthy()
    await act(async () => { window.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(60_000) })
    expect(answers.calls).toBe(3)
  })

  it('opens the board on reconnect without a tap', async () => {
    answers.next = [{ ok: false, reason: 'offline' }, { ok: true, incidentId: 'inc-1' }]
    render(<LinkApp />)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(screen.getByText(C.offlineTitle)).toBeTruthy()
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(screen.getByTestId('the-board')).toBeTruthy()
    expect(answers.calls).toBe(2)
  })
})

describe('a link reloaded on a closed Einsatz', () => {
  it('says «abgeschlossen» with the time, offers no retry, and opens the board by itself after the reopen', async () => {
    answers.next = [closed]
    render(<LinkApp />)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(screen.getByText(C.closedTitle)).toBeTruthy()
    expect(screen.getByText(C.closedHint)).toBeTruthy()
    expect(document.querySelector('[data-link-closed]')?.textContent).toMatch(/\d{2}:\d{2}/)
    // not the «eben erst eingetroffen» spinner, not «nicht abrufbar», and nothing to tap
    expect(screen.queryByText(C.pendingHint)).toBeNull()
    expect(screen.queryByText(C.notReadyTitle)).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(answers.calls).toBe(1)

    // a minute later: still closed — same card, asked once more
    await act(async () => { await vi.advanceTimersByTimeAsync(LINK_CLOSED_FOLLOW_MS) })
    expect(answers.calls).toBe(2)
    expect(screen.getByText(C.closedTitle)).toBeTruthy()

    // «Wieder öffnen» on the Tafel — the next minute opens the board
    answers.next = [{ ok: true, incidentId: 'inc-1' }]
    await act(async () => { await vi.advanceTimersByTimeAsync(LINK_CLOSED_FOLLOW_MS) })
    expect(screen.getByTestId('the-board')).toBeTruthy()
    expect(screen.queryByText(C.closedTitle)).toBeNull()
  })

  it('a missed follow (no signal) keeps the closed card instead of an error', async () => {
    answers.next = [closed, { ok: false, reason: 'offline' }, closed]
    render(<LinkApp />)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    await act(async () => { await vi.advanceTimersByTimeAsync(LINK_CLOSED_FOLLOW_MS) })
    expect(screen.getByText(C.closedTitle)).toBeTruthy()
    expect(screen.queryByText(C.offlineTitle)).toBeNull()
  })

  // «Wird er wieder geöffnet …» stood there for ever: no reopen brings a revoked link back
  it('a link revoked meanwhile says so, and asks no more', async () => {
    answers.next = [closed, { ok: false, reason: 'invalid' }]
    render(<LinkApp />)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    await act(async () => { await vi.advanceTimersByTimeAsync(LINK_CLOSED_FOLLOW_MS) })
    expect(screen.getByText(C.invalidTitle)).toBeTruthy()
    expect(screen.queryByText(C.closedTitle)).toBeNull()
    const asked = answers.calls
    await act(async () => { await vi.advanceTimersByTimeAsync(LINK_CLOSED_FOLLOW_MS) })
    expect(answers.calls).toBe(asked)
  })
})

// hunt 24.11.2026, access-control F1 (owner pick «ask on the phone»): the alarm waits for the EL
describe('an alarm link while Einsätze run', () => {
  const cand = (id: string, title: string) => ({ id, title, address: null, started_at: null, is_exercise: false })
  const awaiting: LinkExchange = { ok: false, reason: 'awaiting', candidates: [cand('b', 'Ölspur'), cand('a', 'Zimmerbrand')], original: 'a' }

  it('shows every running Einsatz, the first one on top and marked, and opens the one tapped', async () => {
    answers.next = [awaiting]
    render(<LinkApp />)
    const rows = await screen.findAllByRole('button', { name: /Zimmerbrand|Ölspur/ })
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('Zimmerbrand'), expect.stringContaining('Ölspur')])
    expect(rows[0].textContent).toContain(C.awaitingOriginal)
    answers.next = [{ ok: true, incidentId: 'b' }]
    fireEvent.click(rows[1])
    expect(await screen.findByTestId('the-board')).toBeTruthy()
    expect(answers.picked[answers.picked.length - 1]).toBe('b')
  })

  it('shows which Einsatz is opening, and takes no second tap meanwhile', async () => {
    answers.next = [awaiting]
    render(<LinkApp />)
    const row = await screen.findByRole('button', { name: /Ölspur/ })
    answers.next = [new Promise(() => {}) as never]
    fireEvent.click(row)
    expect(row.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Zimmerbrand/ }).disabled).toBe(true)
  })

  it('opens the Einsatz by itself once the EL assigns the alarm', async () => {
    answers.next = [awaiting]
    render(<LinkApp />)
    await screen.findAllByRole('button', { name: /Zimmerbrand/ })
    answers.next = [{ ok: true, incidentId: 'a' }]
    await act(async () => { await vi.advanceTimersByTimeAsync(LINK_AWAITING_POLL_MS) })
    expect(await screen.findByTestId('the-board')).toBeTruthy()
  })

  it('takes a second choice when the network dropped right after the first', async () => {
    answers.next = [awaiting]
    render(<LinkApp />)
    answers.probeOffline = true
    answers.next = [{ ok: true, incidentId: 'b' }, awaiting]
    fireEvent.click(await screen.findByRole('button', { name: /Ölspur/ }))
    fireEvent.click(await screen.findByRole('button', { name: C.retry }))
    answers.probeOffline = false
    answers.next = [{ ok: true, incidentId: 'b' }]
    fireEvent.click(await screen.findByRole('button', { name: /Ölspur/ }))
    expect(await screen.findByTestId('the-board')).toBeTruthy()
  })
})


// Polish sweep 22.12.2026: the hint sent every reader to «the alarm», also the partner with a
// view link and the crew at the Atemschutz-Tafel, whose links come from the KP.
describe('a Rapport link past its 90 days', () => {
  it.each([
    ['opened again', () => { answers.next = [{ ok: false, reason: 'expired' }] }],
    ['ended under the open page', () => { answers.refused = true; answers.next = [{ ok: true, incidentId: 'i' }, { ok: false, reason: 'expired' }] }],
  ])('%s: says it has ended and whom to ask, with nothing to tap', async (_name, arrange) => {
    window.history.replaceState(null, '', '/l/v-secret')
    arrange()
    render(<LinkApp />)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(screen.getByText(C.expiredTitle)).toBeTruthy()
    expect(screen.getByText(C.expiredHint)).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('a link that still works offers another try when only its session ran out', async () => {
    window.history.replaceState(null, '', '/l/v-secret')
    answers.refused = true
    answers.next = [{ ok: true, incidentId: 'i' }]
    render(<LinkApp />)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(screen.queryByText(C.invalidTitle)).toBeNull()
    answers.refused = false
    fireEvent.click(screen.getByRole('button', { name: C.retry }))
    expect(await screen.findByTestId('the-board')).toBeTruthy()
  })

  it('a link that was taken back does not read as expired', async () => {
    window.history.replaceState(null, '', '/l/v-secret')
    answers.refused = true
    answers.next = [{ ok: true, incidentId: 'i' }, { ok: false, reason: 'invalid' }]
    render(<LinkApp />)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(screen.getByText(C.invalidTitle)).toBeTruthy()
    expect(screen.queryByText(C.expiredTitle)).toBeNull()
  })
})

describe('a dead link says where a new one comes from', () => {
  it.each([
    ['the view link', '/l/v-secret', C.invalidHintShared],
    ['the Atemschutz-Link', '/l/a-secret', C.invalidHintShared],
    ['the alarm link', '/l/eyJ.alarm.jwt', C.invalidHint],
  ])('%s', async (_name, path, hint) => {
    window.history.replaceState(null, '', path)
    answers.next = [{ ok: false, reason: 'invalid' }]
    render(<LinkApp />)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(screen.getByText(C.invalidTitle)).toBeTruthy()
    expect(screen.getByText(hint)).toBeTruthy()
  })
})
