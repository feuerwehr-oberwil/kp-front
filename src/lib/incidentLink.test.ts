import { beforeEach, describe, expect, it, vi } from 'vitest'

// Mock the HTTP layer, keep the REAL ApiError so `e instanceof ApiError` holds in the module.
const { apiPost } = vi.hoisted(() => ({ apiPost: vi.fn() }))
vi.mock('./api', async () => {
  const actual = await vi.importActual<typeof import('./api')>('./api')
  return { ...actual, apiPost }
})

import { ApiError } from './api'
import {
  LINK_NOT_READY_ATTEMPTS, exchangeLinkToken, openIncidentLink,
  type LinkExchange,
} from './incidentLink'

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJpbmMiOiJhYmMifQ.sig-part_1'

// braces matter: a beforeEach that RETURNS something hands vitest a teardown callback, and
// mockReset() returns the mock itself — vitest would then call it after every test.
beforeEach(() => { apiPost.mockReset() })

describe('exchangeLinkToken', () => {
  it('returns the incident on success', async () => {
    apiPost.mockResolvedValue({ incident_id: 'inc-1' })
    await expect(exchangeLinkToken(TOKEN)).resolves.toEqual({ ok: true, incidentId: 'inc-1' })
    expect(apiPost).toHaveBeenCalledWith('/api/incident-link/session', { token: TOKEN })
  })

  // hunt 24.11.2026, access-control F1: a pooled alarm beside running Einsätze waits for the EL;
  // the phone is shown the candidates and may name the one it picks
  it('«awaiting» → the running Einsätze to choose from, and a pick names its Einsatz', async () => {
    const candidates = [{ id: 'a', title: 'Zimmerbrand', address: null, started_at: null, is_exercise: false }]
    apiPost.mockResolvedValue({ status: 'awaiting', candidates, original: 'a' })
    await expect(exchangeLinkToken(TOKEN)).resolves.toEqual({ ok: false, reason: 'awaiting', candidates, original: 'a' })
    apiPost.mockResolvedValue({ incident_id: 'a' })
    await expect(exchangeLinkToken(TOKEN, 'a')).resolves.toEqual({ ok: true, incidentId: 'a' })
    expect(apiPost).toHaveBeenLastCalledWith('/api/incident-link/session', { token: TOKEN, incident_id: 'a' })
  })

  it('403 → the station has Einsatz-Links switched off', async () => {
    apiPost.mockRejectedValue(new ApiError(403, 'nope'))
    await expect(exchangeLinkToken(TOKEN)).resolves.toEqual({ ok: false, reason: 'disabled' })
  })

  it('401 → the link is invalid or expired', async () => {
    apiPost.mockRejectedValue(new ApiError(401, 'nope'))
    await expect(exchangeLinkToken(TOKEN)).resolves.toEqual({ ok: false, reason: 'invalid' })
  })

  it('410 view_link_expired → the Rapport link is past its 90 days', async () => {
    const e = new ApiError(410, 'abgelaufen')
    e.code = 'view_link_expired'
    apiPost.mockRejectedValue(e)
    await expect(exchangeLinkToken('v-secret')).resolves.toEqual({ ok: false, reason: 'expired' })
  })

  it('404 → not (yet) available — closed, archived and not-ingested are ONE reason', async () => {
    apiPost.mockRejectedValue(new ApiError(404, 'nope'))
    await expect(exchangeLinkToken(TOKEN)).resolves.toEqual({ ok: false, reason: 'notReady' })
  })

  // staging r6, F2
  it('409 incident_closed (the Atemschutz link) → closed, with the time it names', async () => {
    const e = new ApiError(409, 'Einsatz ist abgeschlossen – nicht mehr übernommen')
    e.code = 'incident_closed'
    e.data = { code: 'incident_closed', closed_at: '2026-09-26T01:12:00+00:00' }
    apiPost.mockRejectedValue(e)
    await expect(exchangeLinkToken(TOKEN)).resolves.toEqual({ ok: false, reason: 'closed', closedAt: '2026-09-26T01:12:00+00:00' })
    // …and it is not retried as «noch nicht verfügbar»: that loop is for a 404 only
    apiPost.mockClear()
    await expect(openIncidentLink(TOKEN, { sleep: async () => {} })).resolves.toMatchObject({ ok: false, reason: 'closed' })
    expect(apiPost).toHaveBeenCalledTimes(1)
  })

  it('status 0 (no connection / timeout) → offline, not a server verdict', async () => {
    apiPost.mockRejectedValue(new ApiError(0, 'Server nicht erreichbar'))
    await expect(exchangeLinkToken(TOKEN)).resolves.toEqual({ ok: false, reason: 'offline' })
  })

  it('a 500 and a 200 without an incident_id both read as a server fault', async () => {
    apiPost.mockRejectedValue(new ApiError(500, 'boom'))
    await expect(exchangeLinkToken(TOKEN)).resolves.toEqual({ ok: false, reason: 'error' })
    apiPost.mockReset()
    apiPost.mockResolvedValue({})
    await expect(exchangeLinkToken(TOKEN)).resolves.toEqual({ ok: false, reason: 'error' })
  })
})

describe('openIncidentLink — opening a link touches no login', () => {
  // An Atemschutz link used to POST /api/auth/logout before exchanging, so the handed-over
  // board would outrank a session the phone's owner had of their own. That made tapping a link
  // an act on the DEVICE; precedence is now the page's to state (lib/linkMode).
  it('sends nothing but the exchange, for every kind of link', async () => {
    const exchange = vi.fn(async () => ({ ok: true as const, incidentId: 'i1' }))
    for (const token of ['aSECRET', 'vSECRET', 'eyJhbGciOi.jwt.sig']) {
      await openIncidentLink(token, { exchange })
    }
    expect(exchange).toHaveBeenCalledTimes(3)
    expect(apiPost).not.toHaveBeenCalled() // no /api/auth/logout, no anything else
  })
})

describe('openIncidentLink — retry policy', () => {
  const run = (results: LinkExchange[]) => {
    const exchange = vi.fn<(t: string) => Promise<LinkExchange>>()
    for (const r of results) exchange.mockResolvedValueOnce(r)
    exchange.mockResolvedValue(results[results.length - 1]!) // keep answering after the list
    const pending: number[] = []
    const sleep = vi.fn().mockResolvedValue(undefined)
    return {
      exchange, pending, sleep,
      result: openIncidentLink('tok', { exchange, sleep, onPending: (n) => pending.push(n) }),
    }
  }

  it('does not retry a success', async () => {
    const t = run([{ ok: true, incidentId: 'inc-1' }])
    await expect(t.result).resolves.toEqual({ ok: true, incidentId: 'inc-1' })
    expect(t.exchange).toHaveBeenCalledTimes(1)
    expect(t.pending).toEqual([])
  })

  it('retries a not-yet-ingested incident and takes the success', async () => {
    const t = run([{ ok: false, reason: 'notReady' }, { ok: true, incidentId: 'inc-1' }])
    await expect(t.result).resolves.toEqual({ ok: true, incidentId: 'inc-1' })
    expect(t.exchange).toHaveBeenCalledTimes(2)
    expect(t.pending).toEqual([1]) // the screen showed «noch nicht verfügbar» once
  })

  it('gives up after the bounded number of attempts and settles on notReady', async () => {
    const t = run([{ ok: false, reason: 'notReady' }])
    await expect(t.result).resolves.toEqual({ ok: false, reason: 'notReady' })
    expect(t.exchange).toHaveBeenCalledTimes(LINK_NOT_READY_ATTEMPTS)
    expect(t.pending).toEqual([1, 2, 3])
    expect(t.sleep).toHaveBeenCalledTimes(LINK_NOT_READY_ATTEMPTS - 1)
  })

  it('never retries a verdict that waiting cannot change', async () => {
    for (const reason of ['disabled', 'invalid', 'offline', 'error'] as const) {
      const t = run([{ ok: false, reason }])
      await expect(t.result).resolves.toEqual({ ok: false, reason })
      expect(t.exchange).toHaveBeenCalledTimes(1)
      expect(t.pending).toEqual([])
    }
  })
})
