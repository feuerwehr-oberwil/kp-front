// @vitest-environment jsdom
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The roster-snapshot row on System › Verbindungen is the only surface the feature has. What a
// person must be able to read off it at a glance, and do from it:
//   • a held run says how many people it would deactivate and that NOTHING changed;
//   • «Abgänge übernehmen» exists only while a run is held, asks first, and sends force=true;
//   • «Jetzt abrufen» never sends force — releasing the cap is never a side effect;
//   • a normal run reads as counts, the names it could not place are named, unknown ranks too.

const apiPost = vi.fn()
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../lib/api')>('../lib/api')
  return { ...actual, apiPost: (...args: unknown[]) => apiPost(...args) }
})

import { RosterSnapshotDetail, type RosterSnapshotCounts } from './RosterSnapshotDetail'
import { appConfig } from './adminAppConfig'
import { fillTemplate } from '../lib/format'

const C = appConfig.copy.admin.system

afterEach(() => { cleanup(); apiPost.mockReset() })

const HELD: RosterSnapshotCounts = {
  held: true,
  activeBefore: 30,
  deactivationLimit: 6,
  pendingDeactivations: 10,
  outcome: { refused: 'held: …', unmatched: [{ display_name: 'Meier Anna', reason: 'absent_from_snapshot' }] },
}

describe('RosterSnapshotDetail', () => {
  it('a held run names the numbers and offers the release, which asks first and forces', async () => {
    apiPost.mockResolvedValue({})
    const reload = vi.fn()
    render(<RosterSnapshotDetail counts={HELD} onReload={reload} />)

    expect(screen.getByText(fillTemplate(C.snapHeldText, { n: 10, total: 30, limit: 6 }))).toBeTruthy()
    expect(screen.getByText(fillTemplate(C.snapHeldWho, { names: 'Meier Anna' }))).toBeTruthy() // who would go
    fireEvent.click(screen.getByRole('button', { name: C.snapRelease }))
    expect(apiPost).not.toHaveBeenCalled() // armed, not sent
    fireEvent.click(screen.getByRole('button', { name: C.snapRelease }))
    await waitFor(() => expect(apiPost).toHaveBeenCalled())
    expect(apiPost.mock.calls[0][0]).toBe('/api/personnel/snapshot/sync')
    expect(apiPost.mock.calls[0][1]).toEqual({ force: true })
    await waitFor(() => expect(reload).toHaveBeenCalled())
  })

  it('«Jetzt abrufen» never forces, and there is no release while nothing is held', async () => {
    apiPost.mockResolvedValue({})
    render(<RosterSnapshotDetail counts={{ outcome: { created: 2, updated: 1, deactivated: 0 } }} onReload={vi.fn()} />)
    expect(screen.queryByRole('button', { name: C.snapRelease })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: C.snapRunNow }))
    await waitFor(() => expect(apiPost).toHaveBeenCalled())
    expect(apiPost.mock.calls[0][1]).toEqual({ force: false })
  })

  it('an identities-only run says what it left alone and names everybody to look at', () => {
    render(
      <RosterSnapshotDetail
        counts={{
          mode: 'identities',
          listed: 9,
          nameOnly: ['Muster Hans'],
          inactiveHere: ['Alt Karl'],
          outcome: {
            matched: 5,
            updated: 2,
            unmatched: [
              ...['Eins A', 'Zwei B', 'Drei C', 'Vier D', 'Fünf E', 'Sechs F'].map((display_name) => ({ display_name, reason: 'no_identity_match' })),
              { display_name: 'Meier Peter', reason: 'ambiguous_name' },
              { display_name: 'Beispiel Anna', reason: 'conflicting_identity' },
              { display_name: 'Weg Willi', reason: 'absent_from_snapshot' },
            ],
          },
        }}
        onReload={vi.fn()}
      />,
    )
    for (const [text, values] of [
      [C.snapIdSummary, { matched: 5, total: 9, linked: 2 }],
      [C.snapIdNameOnly, { n: 1, names: 'Muster Hans' }],
      [C.snapIdNotFound, { n: 6, names: 'Eins A, Zwei B, Drei C, Vier D, Fünf E, Sechs F' }],
      [C.snapIdAmbiguous, { n: 1, names: 'Meier Peter' }],
      [C.snapIdConflict, { n: 1, names: 'Beispiel Anna' }],
      [C.snapIdInactiveHere, { n: 1, names: 'Alt Karl' }],
      [C.snapIdAbsent, { n: 1, names: 'Weg Willi' }],
    ] as const) expect(screen.getByText(fillTemplate(text, values))).toBeTruthy()
    expect(screen.queryByText(fillTemplate(C.snapSummary, { created: 0, updated: 2, deactivated: 0 }))).toBeNull()
  })

  it('a normal run reads as counts, names who it could not place and the unknown ranks', () => {
    render(
      <RosterSnapshotDetail
        counts={{
          outcome: {
            created: 2,
            updated: 1,
            deactivated: 1,
            unknown_ranks: ['zgf'],
            unmatched: [
              { display_name: 'Meier Peter', reason: 'ambiguous_name' },
              { display_name: 'Alt Ehemals', reason: 'inactive_in_snapshot' },
            ],
          },
          lastGood: { generatedAt: '2026-10-08T04:00:00+00:00', count: 40 },
        }}
        onReload={vi.fn()}
      />,
    )
    expect(screen.getByText(fillTemplate(C.snapSummary, { created: 2, updated: 1, deactivated: 1 }))).toBeTruthy()
    // a former member the file lists as inactive is not a problem to report
    expect(screen.getByText(fillTemplate(C.snapUnmatched, { n: 1, names: 'Meier Peter' }))).toBeTruthy()
    expect(screen.getByText(fillTemplate(C.snapUnknownRanks, { ranks: 'zgf' }))).toBeTruthy()
  })

  it('names who waits for a running Einsatz before being taken off', () => {
    render(<RosterSnapshotDetail counts={{ outcome: { created: 0 }, postponed: [{ display_name: 'Keller Urs', reason: 'absent_from_snapshot' }] }} onReload={vi.fn()} />)
    expect(screen.getByText(fillTemplate(C.snapPostponed, { names: 'Keller Urs' }))).toBeTruthy()
  })

  it('says the roster came through the station index and names the kinds it does not read yet', () => {
    render(
      <RosterSnapshotDetail
        counts={{
          outcome: { created: 0 },
          via: 'index',
          index: {
            generatedAt: '2026-10-09T04:00:00+00:00',
            files: [
              { kind: 'roster', schema: 'roster-snapshot/1', read: true, known: true },
              { kind: 'vehicles', schema: 'vehicles-snapshot/1', read: false, known: false },
            ],
          },
        }}
        onReload={vi.fn()}
      />,
    )
    expect(screen.getByText(new RegExp(fillTemplate(C.snapIndexNotRead, { kinds: 'vehicles' }).replace('.', '\\.')))).toBeTruthy()
  })
})
