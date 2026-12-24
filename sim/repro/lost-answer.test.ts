// @vitest-environment jsdom
// A change that is taken back while the answer to its save was lost, as plain tests: no generator,
// no simulator world. One real WorkspaceSync engine, the app's real IndexedDB layer on
// fake-indexeddb, and a server of 20 lines with the backend's contract (a conditional save: 409
// on a stale base_rev).
//
//   pnpm exec vitest run sim/repro/lost-answer.test.ts
//
// «The answer is lost»: the server stores the save, the device gets «no network». That is what a
// timeout or a dropped connection looks like while the request was already on its way.
//
// The docs do not decide this case (sim/MODEL.md, D11). Each test states what the user did last
// and expects that to stand, as it does in the control where the answer arrived.
//
// `it.fails`: a case that a known defect still fails. The fix of the defect removes the mark.
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../src/lib/api'
import { WorkspaceSync } from '../../src/lib/api/workspaceSync'

type Ws = Record<string, unknown>

const server = vi.hoisted(() => ({ ws: {} as Record<string, unknown>, rev: 1, loseNextAnswer: false, saves: 0 }))

function save(ws: Ws, baseRev: number): { workspace: null; workspace_rev: number } {
  if (baseRev !== server.rev) throw new ApiError(409, 'Workspace wurde zwischenzeitlich geändert')
  server.ws = structuredClone(ws)
  server.rev++
  server.saves++
  if (server.loseNextAnswer) {
    server.loseNextAnswer = false
    throw new ApiError(0, 'Failed to fetch')
  }
  return { workspace: null, workspace_rev: server.rev }
}

vi.mock('../../src/lib/api/workspace', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/api/workspace')>()),
  getWorkspace: async () => ({ workspace: structuredClone(server.ws), workspace_rev: server.rev }),
  putWorkspace: async (_id: string, ws: Ws, baseRev: number) => save(ws, baseRev),
  putWorkspaceTrupps: async (_id: string, trupps: unknown[], baseRev: number) => save({ ...server.ws, trupps }, baseRev),
}))

/** A symbol on the map, as the app stores it (a tactical object with an entity body). */
const symbol = (id: string, label: string) => ({ id, entity: { id, kind: 'symbol', layer: 'lage', coord: [7.5, 47.5], symbol: 'TLF', label } })
const ids = (ws: Ws): string[] => ((ws.objects ?? []) as { id: string }[]).map((o) => o.id)
const labelOf = (ws: Ws): string => (ws.objects as { entity: { label: string } }[])[0].entity.label
let incident = 0

/** One device with the Einsatz open. `edit` is one change of the user. */
async function open() {
  const sync = new WorkspaceSync(`lost-answer-${++incident}`, { debounceMs: 60_000 })
  let view: Ws = (await sync.init()).workspace ?? {}
  sync.onApplyMerged = (ws) => { view = ws }
  return {
    sync,
    view: () => view,
    edit(change: (ws: Ws) => Ws) {
      view = change(view)
      sync.save(view)
    },
  }
}

beforeEach(() => {
  Object.assign(server, { ws: { objects: [symbol('s1', 'TLF 1')] }, rev: 1, loseNextAnswer: false, saves: 0 })
})

describe('a change that is taken back while the answer to its save was lost', () => {
  it('control: with the answer delivered, a new symbol that is deleted again stays deleted', async () => {
    const device = await open()
    device.edit((ws) => ({ ...ws, objects: [...(ws.objects as unknown[]), symbol('s2', 'falsch gesetzt')] }))
    await device.sync.flush()
    device.edit((ws) => ({ ...ws, objects: (ws.objects as { id: string }[]).filter((o) => o.id !== 's2') }))
    await device.sync.flush()
    expect(device.sync.hasUnsynced).toBe(false)
    expect(ids(server.ws)).toEqual(['s1'])
    device.sync.dispose()
  })

  it.fails('a new symbol whose save landed without an answer, deleted before the retry, stays deleted', async () => {
    const device = await open()
    device.edit((ws) => ({ ...ws, objects: [...(ws.objects as unknown[]), symbol('s2', 'falsch gesetzt')] }))
    server.loseNextAnswer = true
    await device.sync.flush() // the server has the symbol; the device heard «no network»
    expect(server.saves).toBe(1)
    expect(device.sync.hasUnsynced).toBe(true)

    device.edit((ws) => ({ ...ws, objects: (ws.objects as { id: string }[]).filter((o) => o.id !== 's2') }))
    await device.sync.flush() // the retry: 409, merge, save
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: ids(server.ws), device: ids(device.view()) }, 'the symbol stays deleted on the server and on the device')
      .toEqual({ server: ['s1'], device: ['s1'] })
    device.sync.dispose()
  })

  it.fails('a label that is changed, saved without an answer, and changed back before the retry, stays changed back', async () => {
    const device = await open()
    device.edit((ws) => ({ ...ws, objects: [symbol('s1', 'TLF 2')] }))
    server.loseNextAnswer = true
    await device.sync.flush()
    expect(labelOf(server.ws)).toBe('TLF 2')

    device.edit((ws) => ({ ...ws, objects: [symbol('s1', 'TLF 1')] })) // the user takes it back
    await device.sync.flush()
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: labelOf(server.ws), device: labelOf(device.view()) }, 'the label the user set last stands on the server and on the device')
      .toEqual({ server: 'TLF 1', device: 'TLF 1' })
    device.sync.dispose()
  })

  it.fails('a symbol that is deleted, saved without an answer, and put back (undo) before the retry, stays there', async () => {
    const device = await open()
    device.edit((ws) => ({ ...ws, objects: [] }))
    server.loseNextAnswer = true
    await device.sync.flush()
    expect(ids(server.ws)).toEqual([])

    device.edit((ws) => ({ ...ws, objects: [symbol('s1', 'TLF 1')] })) // ↶ puts the stored state back, the same id (docs/undo.md)
    await device.sync.flush()
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: ids(server.ws), device: ids(device.view()) }, 'the symbol the user put back is there on the server and on the device')
      .toEqual({ server: ['s1'], device: ['s1'] })
    device.sync.dispose()
  })
})
