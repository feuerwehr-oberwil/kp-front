import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { captureApi, saveAction, type CaptureAction } from './captureClient'
import { afterOwnSave, loadFailed, saveFailed, stillOpen, type FailedSave } from './captureFailed'
import type { Workspace } from './incidents'
import type { ReportMeta } from './workspace'

const at = '2026-10-15T02:12:00.000Z'
const tap = (action: CaptureAction, seen: Workspace | null = {}): FailedSave => ({ id: JSON.stringify(action), action, seen, at, reason: 'offline' })
const meta = (patch: Partial<ReportMeta>): CaptureAction => ({ kind: 'setMeta', patch })
const mittel = (label: string, menge: number): CaptureAction => ({ kind: 'setMittel', label, unit: 'Stk', menge })

describe('the failed taps of one phone', () => {
  it('come back from the storage as they were, a cleared field included', () => {
    const map = new Map<string, string>()
    const store = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v) }, removeItem: (k: string) => { map.delete(k) } }
    const taps = [tap(meta({ endedAt: undefined }), { reportMeta: { endedAt: at } })]
    saveFailed(store, 'i1', taps)
    const [back] = loadFailed(store, 'i1')
    expect(back).toStrictEqual({ ...taps[0] })
    expect(back.action.kind === 'setMeta' && 'endedAt' in back.action.patch).toBe(true)
    expect(loadFailed(store, 'i2')).toEqual([])
    saveFailed(store, 'i1', [])
    expect(map.size).toBe(0)
  })

  it('go only for a newer answer to the same question', () => {
    const taps = [tap(mittel('Ölbinder', 2)), tap(meta({ gerettete: { personen: 2 } })), tap({ kind: 'addGuest', id: 'g1', name: 'Gast' })]
    expect(stillOpen(taps, {}, mittel('Ölbinder', 3), at)).toEqual(taps.slice(1))
    expect(stillOpen(taps, {}, mittel('Ölbinder', 0), at)).toEqual(taps.slice(1))
    expect(stillOpen(taps, {}, meta({ gerettete: { tiere: 1 } }), at)).toEqual(taps)
    expect(stillOpen(taps, {}, meta({ gerettete: { personen: 1, tiere: 1 } }), at)).toEqual([taps[0], taps[2]])
  })
})

describe('sending a failed tap later', () => {
  let server: Workspace
  afterEach(() => { vi.restoreAllMocks() })
  beforeEach(() => {
    vi.spyOn(captureApi, 'workspace').mockImplementation(async () => ({ workspace: server, workspace_rev: 1 }))
    vi.spyOn(captureApi, 'putWorkspace').mockImplementation(async (_t, _i, next) => { server = next; return { workspace: next, workspace_rev: 2 } })
    vi.spyOn(captureApi, 'appendJournal').mockResolvedValue({ latest_seq: 1 })
  })
  const send = (f: FailedSave) => saveAction('tok', 'i1', f.action, undefined, f)
  const police = { org: 'Polizei' }

  it('adds its own answer and keeps what the tablet filled in', async () => {
    const seen = { reportMeta: { gerettete: { personen: 1 }, partnerContacts: [police] } }
    server = { reportMeta: { gerettete: { personen: 1, tiere: 4 }, partnerContacts: [{ ...police, note: 'Patrouille 2' }, { org: 'Sanität' }] } }
    await send(tap(meta({ gerettete: { personen: 3 } }), seen))
    await send(tap(meta({ partnerContacts: [police, { org: 'EBL' }] }), seen))
    expect(server.reportMeta).toEqual({
      gerettete: { personen: 3, tiere: 4 },
      partnerContacts: [{ ...police, note: 'Patrouille 2' }, { org: 'Sanität' }, { org: 'EBL' }],
    })
  })

  it.each([
    ['a time', meta({ endedAt: at }), { reportMeta: { endedAt: '2026-10-15T03:00:00.000Z' } }, {}],
    ['a count', mittel('Ölbinder', 2), { mittel: [{ id: 'm1', label: 'Ölbinder', unit: 'Stk', menge: 5, at }] }, {}],
    ['a remark on an organisation that was removed', meta({ partnerContacts: [{ ...police, note: 'neu' }] }),
      { reportMeta: { partnerContacts: [] } }, { reportMeta: { partnerContacts: [police] } }],
  ] satisfies [string, CaptureAction, Workspace, Workspace][])('leaves alone what somebody answered since: %s', async (_what, action, now, seen) => {
    server = now
    expect((await send(tap(action, seen))).stale).toBe(true)
    expect(captureApi.putWorkspace).not.toHaveBeenCalled()
  })

  it('is not refused for a change this phone made itself', async () => {
    const seen = { attendance: { p1: { status: 'present', checkedInAt: at, displayNameSnapshot: 'Bach Lea', intervals: [{ from: at }] } } }
    server = seen
    const entry = seen.attendance.p1 as never
    const from = tap({ kind: 'setTimes', personId: 'p1', index: 0, from: '2026-10-15T02:05:00.000Z', expected: entry }, seen)
    const to = tap({ kind: 'setTimes', personId: 'p1', index: 0, to: '2026-10-15T02:50:00.000Z', expected: entry }, seen)
    const first = await send(from)
    const second = await send(afterOwnSave(to, from.action, from.seen, at, first.undo))
    expect(second.stale).toBeUndefined()
    expect(server.attendance).toMatchObject({ p1: { intervals: [{ from: '2026-10-15T02:05:00.000Z', to: '2026-10-15T02:50:00.000Z' }] } })
  })

  it('a name whose save got no reply still lands after this phone saved the time beside it', async () => {
    const name: CaptureAction = { kind: 'setMeta', patch: { rueckmeldungElz: { name: 'Graf Simon' } }, pick: { roster: [], vonIso: at } }
    const time = meta({ rueckmeldungElz: { at } })
    const pending = { opId: 'op', at, steps: [name], before: {}, after: {} }
    server = {}
    await saveAction('tok', 'i1', time)
    vi.mocked(captureApi.workspace).mockResolvedValueOnce({ workspace: server, workspace_rev: 1, receipt: 'missing' })
    const f = afterOwnSave({ ...tap(name), pending }, time, {}, at)
    await saveAction('tok', 'i1', f.action, pending, f)
    expect(server.reportMeta).toEqual({ rueckmeldungElz: { name: 'Graf Simon', at } })
  })

  it('people and animals counted together keep the animals once the people were counted again', async () => {
    const both = tap(meta({ gerettete: { personen: 2, tiere: 1 } }))
    const again = meta({ gerettete: { personen: 3 } })
    server = {}
    await saveAction('tok', 'i1', again)
    const [left] = stillOpen([both], {}, again, at)
    await send(afterOwnSave(left, again, {}, at))
    expect(server.reportMeta).toEqual({ gerettete: { personen: 3, tiere: 1 } })
  })

  it('does not bring back a material line that was removed since', async () => {
    const line = { id: 'm1', label: 'Ölbinder', unit: 'Stk', menge: 2, at }
    server = { mittel: [line, { ...line, id: 'm2', deleted: true }] }
    expect((await send(tap(mittel('Ölbinder', 3), { mittel: [line] }))).stale).toBe(true)
  })

  it('writes nothing for a count that ended where it began, whatever the tablet counts now', async () => {
    const line = (menge: number) => ({ mittel: [{ id: `m${menge}`, label: 'Ölbinder', unit: 'Stk', menge, at }] })
    server = line(5)
    await send(tap(mittel('Ölbinder', 2), line(2)))
    expect(server).toEqual(line(5))
  })

  it('clears a departure time and keeps what the GPS wrote on the same vehicle', async () => {
    const tlf = { id: 'tlf', ausgerueckt: at, manual: true }
    server = { reportMeta: { fahrzeuge: [{ ...tlf, vorOrt: '2026-10-15T02:20:00.000Z' }] } }
    await send(tap({ kind: 'setZeit', grid: 'fahrzeuge', id: 'tlf', iso: null }, { reportMeta: { fahrzeuge: [tlf] } }))
    expect(server.reportMeta).toEqual({ fahrzeuge: [{ id: 'tlf', manual: true, vorOrt: '2026-10-15T02:20:00.000Z' }] })
  })

  it('two organisations added offline both arrive', async () => {
    server = {}
    const first = tap(meta({ partnerContacts: [police] }))
    const second = tap(meta({ partnerContacts: [{ org: 'Sanität' }] }))
    await send(first)
    await send(afterOwnSave(second, first.action, first.seen, at))
    expect(server.reportMeta).toEqual({ partnerContacts: [police, { org: 'Sanität' }] })
  })

  it('a removal stays refused for what the tablet wrote, also after another save of this phone', async () => {
    const removal = tap(meta({ partnerContacts: [] }), { reportMeta: { partnerContacts: [police] } })
    const reloaded = { reportMeta: { partnerContacts: [{ ...police, note: 'Patrouille 2' }] } }
    const added = meta({ partnerContacts: [{ ...police, note: 'Patrouille 2' }, { org: 'Sanität' }] })
    server = reloaded
    await saveAction('tok', 'i1', added)
    expect((await send(afterOwnSave(removal, added, reloaded, at))).stale).toBe(true)
    expect(server.reportMeta).toEqual({ partnerContacts: [{ ...police, note: 'Patrouille 2' }, { org: 'Sanität' }] })
  })
})
