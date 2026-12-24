// @vitest-environment jsdom
// A change that is taken back while the answer to its save was lost, as plain tests: no generator,
// no simulator world. One real WorkspaceSync engine, the app's real IndexedDB layer on
// fake-indexeddb, and a server of 20 lines with the backend's contract (a conditional save: 409
// on a stale base_rev).
//
//   pnpm exec vitest run sim/repro/lost-answer.test.ts
//
// «The answer is lost»: the server handles the save, the device gets «no network». That is what a
// timeout or a dropped connection looks like while the request was already on its way.
// «The request is lost»: the save never arrives. The device gets the same «no network».
//
// The rule (sim/MODEL.md, D11): the device notes each save, and the save carries its id. At the
// next conflict the server names the save that made the next revision. When that is one of the
// device's own, it is the common ancestor of the merge. So what the user did after that save
// stands, as in the control where the answer arrived.
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../src/lib/api'
import { WorkspaceSync } from '../../src/lib/api/workspaceSync'
import { PAGE } from '../arb'

type Ws = Record<string, unknown>

/** `lose`: what becomes of the next saves, in order. `during`: what the user does while the next
 *  save is on its way (once). `savedBy`: the save id of each revision. `older`: a server that does
 *  not know the question which save made a revision. */
const server = vi.hoisted(() => ({ ws: {} as Record<string, unknown>, rev: 1, lose: [] as ('answer' | 'request')[], saves: 0, savedBy: {} as Record<number, string | undefined>, older: false, during: null as (() => void) | null }))

function save(ws: Ws, baseRev: number, id?: string): { workspace: null; workspace_rev: number } {
  const during = server.during
  server.during = null
  during?.()
  const lost = server.lose.shift()
  if (lost === 'request') throw new ApiError(0, 'Failed to fetch')
  const stale = baseRev !== server.rev
  if (!stale) {
    server.ws = structuredClone(ws)
    server.savedBy[++server.rev] = id
    server.saves++
  }
  if (lost === 'answer') throw new ApiError(0, 'Failed to fetch') // whatever the answer was
  if (stale) throw new ApiError(409, 'Workspace wurde zwischenzeitlich geändert')
  return { workspace: null, workspace_rev: server.rev }
}

vi.mock('../../src/lib/api/workspace', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/api/workspace')>()),
  getWorkspace: async (_id: string, after?: number) => ({
    workspace: structuredClone(server.ws),
    workspace_rev: server.rev,
    ...(after === undefined || server.older ? {} : { next_save: server.savedBy[after + 1] ?? null }),
  }),
  putWorkspace: async (_id: string, ws: Ws, baseRev: number, _at?: string, _writer?: string, id?: string) => save(ws, baseRev, id),
  putWorkspaceTrupps: async (_id: string, trupps: unknown[], baseRev: number, _at?: string, _writer?: string, _version?: number, id?: string) => save({ ...server.ws, trupps }, baseRev, id),
  // the teardown beacon: nobody waits for its answer
  putWorkspaceTruppsBeacon: (_id: string, trupps: unknown[], baseRev: number, _at?: string, _version?: number, id?: string) => {
    try { save({ ...server.ws, trupps }, baseRev, id) } catch { /* dropped */ }
  },
}))

/** A symbol on the map, as the app stores it (a tactical object with an entity body). */
const symbol = (id: string, label: string) => ({ id, entity: { id, kind: 'symbol', layer: 'lage', coord: [7.5, 47.5], symbol: 'TLF', label } })
const ids = (ws: Ws, key = 'objects'): string[] => ((ws[key] ?? []) as { id: string }[]).map((o) => o.id)
const labelOf = (ws: Ws): string => (ws.objects as { entity: { label: string } }[])[0].entity.label
const add = (id: string) => (ws: Ws): Ws => ({ ...ws, objects: [...(ws.objects as unknown[]), symbol(id, 'falsch gesetzt')] })
const remove = (id: string) => (ws: Ws): Ws => ({ ...ws, objects: (ws.objects as { id: string }[]).filter((o) => o.id !== id) })
/** A Tafel page with one text field. `t` is the stamp of that cell: in a clash the later one wins. */
const tafel = (text: string, t: number) => (): Ws => ({ objects: [{ id: 'pg1', sheet: { planId: 'tafel', anno: { id: 'pg1', kind: 'form', x: 0, y: 0, form: {
  v: 1, tpl: { id: 'tpl', version: 1, title: 'Seite' }, page: PAGE, at: '2026-07-06T10:00:00.000Z',
  values: { txt: { fields: { f1: text } } }, t: { 'f|txt|f1': t },
} } } }] })
const cellOf = (ws: Ws): string => (ws.objects as { sheet: { anno: { form: { values: { txt: { fields: { f1: string } } } } } } }[])[0].sheet.anno.form.values.txt.fields.f1
/** Another device saves: the server takes it at once. */
const otherDeviceSaves = (change: (ws: Ws) => Ws) => {
  server.ws = change(server.ws)
  server.rev++
}
/** A Zeitplan column: a plain record, so of two devices that changed it the whole record of the
 *  merging device stands (docs/sync-and-offline.md, case 2). */
const column = (label: string, toHour: number) => ({ id: 'bd1', label, from: '2026-07-06T06:00:00.000Z', to: `2026-07-06T${toHour}:00:00.000Z` })
let incident = 0

/** One device with the Einsatz open. `edit` is one change of the user. */
async function open(id = `lost-answer-${++incident}`) {
  const sync = new WorkspaceSync(id, { debounceMs: 60_000 })
  let view: Ws = (await sync.init()).workspace ?? {}
  /** the Tafel clashes that the engine reported (each one becomes a Verlauf row in the app) */
  const clashes: string[] = []
  sync.onApplyMerged = (ws) => { view = ws }
  sync.onFormConflicts = (list) => { clashes.push(...list.map((c) => c.key)) }
  return {
    id,
    sync,
    clashes,
    view: () => view,
    edit(change: (ws: Ws) => Ws) {
      view = change(view)
      sync.save(view)
    },
  }
}

beforeEach(() => {
  Object.assign(server, { ws: { objects: [symbol('s1', 'TLF 1')] }, rev: 1, lose: [], saves: 0, savedBy: {}, older: false, during: null })
})

describe('a change that is taken back while the answer to its save was lost', () => {
  it('control: with the answer delivered, a new symbol that is deleted again stays deleted', async () => {
    const device = await open()
    device.edit(add('s2'))
    await device.sync.flush()
    device.edit(remove('s2'))
    await device.sync.flush()
    expect(device.sync.hasUnsynced).toBe(false)
    expect(ids(server.ws)).toEqual(['s1'])
    device.sync.dispose()
  })

  it('a new symbol whose save landed without an answer, deleted before the retry, stays deleted', async () => {
    const device = await open()
    device.edit(add('s2'))
    server.lose = ['answer']
    await device.sync.flush() // the server has the symbol; the device heard «no network»
    expect(server.saves).toBe(1)
    expect(device.sync.hasUnsynced).toBe(true)

    device.edit(remove('s2'))
    await device.sync.flush() // the retry: 409, merge, save
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: ids(server.ws), device: ids(device.view()) }, 'the symbol stays deleted on the server and on the device')
      .toEqual({ server: ['s1'], device: ['s1'] })
    device.sync.dispose()
  })

  it('a label that is changed, saved without an answer, and changed back before the retry, stays changed back', async () => {
    const device = await open()
    device.edit((ws) => ({ ...ws, objects: [symbol('s1', 'TLF 2')] }))
    server.lose = ['answer']
    await device.sync.flush()
    expect(labelOf(server.ws)).toBe('TLF 2')

    device.edit((ws) => ({ ...ws, objects: [symbol('s1', 'TLF 1')] })) // the user takes it back
    await device.sync.flush()
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: labelOf(server.ws), device: labelOf(device.view()) }, 'the label the user set last stands on the server and on the device')
      .toEqual({ server: 'TLF 1', device: 'TLF 1' })
    device.sync.dispose()
  })

  it('a symbol that is deleted, saved without an answer, and put back (undo) before the retry, stays there', async () => {
    const device = await open()
    device.edit(remove('s1'))
    server.lose = ['answer']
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

describe('which of its saves the server holds', () => {
  it('two saves in a row with no answer, the first one landed: the symbol of the first stays deleted', async () => {
    const device = await open()
    device.edit(add('s2'))
    server.lose = ['answer']
    await device.sync.flush() // landed
    device.edit(add('s3'))
    server.lose = ['answer']
    await device.sync.flush() // refused (the server moved on), and the device did not hear it
    expect(ids(server.ws)).toEqual(['s1', 's2'])

    device.edit(remove('s2'))
    await device.sync.flush()
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: ids(server.ws), device: ids(device.view()) }).toEqual({ server: ['s1', 's3'], device: ['s1', 's3'] })
    device.sync.dispose()
  })

  it('two saves in a row with no answer, only the second one arrived: the symbol of the first stays deleted', async () => {
    const device = await open()
    device.edit(add('s2'))
    server.lose = ['request']
    await device.sync.flush() // never arrived
    device.edit(add('s3'))
    server.lose = ['answer']
    await device.sync.flush() // landed, with both symbols
    expect(ids(server.ws)).toEqual(['s1', 's2', 's3'])

    device.edit(remove('s2'))
    await device.sync.flush()
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: ids(server.ws), device: ids(device.view()) }).toEqual({ server: ['s1', 's3'], device: ['s1', 's3'] })
    device.sync.dispose()
  })

  it('another device saved after it: the symbol stays deleted, and the symbol of the other device stays', async () => {
    const device = await open()
    device.edit(add('s2'))
    server.lose = ['answer']
    await device.sync.flush()
    otherDeviceSaves((ws) => ({ ...ws, objects: [...(ws.objects as unknown[]), symbol('s9', 'TLF 9')] }))

    device.edit(remove('s2'))
    await device.sync.flush()
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: ids(server.ws), device: ids(device.view()) }).toEqual({ server: ['s1', 's9'], device: ['s1', 's9'] })
    device.sync.dispose()
  })

  it('the save never arrived and another device saved: the new symbol is not read as deleted', async () => {
    const device = await open()
    device.edit(add('s2'))
    server.lose = ['request']
    await device.sync.flush()
    otherDeviceSaves((ws) => ({ ...ws, objects: [...(ws.objects as unknown[]), symbol('s9', 'TLF 9')] }))

    await device.sync.flush()
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: ids(server.ws), device: ids(device.view()) }).toEqual({ server: ['s1', 's9', 's2'], device: ['s1', 's9', 's2'] })
    device.sync.dispose()
  })
})

// What the values of the server's copy could not tell: whose save wrote them. The server names the
// save, so these come out right too.
describe('another device changed the same records in between', () => {
  it('a new symbol whose save landed without an answer, deleted by another device, stays deleted', async () => {
    const device = await open()
    try {
      device.edit(add('s2'))
      server.lose = ['answer']
      await device.sync.flush() // the server has the symbol; the device heard «no network»
      otherDeviceSaves(remove('s2'))

      await device.sync.flush() // the retry: 409, merge, save
      expect({ server: ids(server.ws), device: ids(device.view()) }, 'the delete of the other device stands')
        .toEqual({ server: ['s1'], device: ['s1'] })
    } finally {
      device.sync.dispose()
    }
  })

  it('a new symbol deleted again on its own device stays deleted when another device renamed another symbol of that save', async () => {
    const device = await open()
    try {
      device.edit((ws) => ({ ...ws, objects: [symbol('s1', 'TLF 2'), symbol('s2', 'falsch gesetzt')] }))
      server.lose = ['answer']
      await device.sync.flush() // landed: the new label of s1, and s2
      otherDeviceSaves((ws) => ({ ...ws, objects: [symbol('s1', 'TLF 3'), symbol('s2', 'falsch gesetzt')] }))

      device.edit(remove('s2'))
      await device.sync.flush()
      expect({ server: ids(server.ws), device: ids(device.view()) }, 'the take-back stands').toEqual({ server: ['s1'], device: ['s1'] })
    } finally {
      device.sync.dispose()
    }
  })

  it('a save that never arrived, and another device made the same change: its record stands when this device takes the change back', async () => {
    server.ws = { bands: [column('Früh', 12)] }
    const device = await open()
    try {
      device.edit(() => ({ bands: [column('Tag', 12)] }))
      server.lose = ['request']
      await device.sync.flush() // never arrives
      otherDeviceSaves(() => ({ bands: [column('Tag', 14)] })) // the same new name, and a later end

      device.edit(() => ({ bands: [column('Früh', 12)] })) // the user takes the name back
      await device.sync.flush()
      expect({ server: server.ws.bands, device: device.view().bands }, 'the column of the other device stands, with its end')
        .toEqual({ server: [column('Tag', 14)], device: [column('Tag', 14)] })
    } finally {
      device.sync.dispose()
    }
  })
})

// A device must not take a save for landed that it cannot prove: as the ancestor it would make the
// merge drop this device's unsent work. Without the server's word the old rule stands.
describe('a server that does not name the save', () => {
  it('the unsent symbol of this device is kept, as before', async () => {
    const device = await open()
    server.older = true
    device.edit(add('s2'))
    server.lose = ['answer']
    await device.sync.flush()
    otherDeviceSaves(remove('s2'))
    await device.sync.flush()
    expect({ server: ids(server.ws), device: ids(device.view()) }).toEqual({ server: ['s1', 's2'], device: ['s1', 's2'] })
    device.sync.dispose()
  })
})

describe('a state that is sent again counts as a new save', () => {
  it('the second state leaves again after four, lands, and is kept: a symbol of it that is deleted stays deleted', async () => {
    const device = await open()
    for (const id of ['a', 'b', 'c', 'd']) {
      device.edit(add(id))
      server.lose = ['request']
      await device.sync.flush() // never arrives: four states are noted
    }
    device.edit((ws) => remove('d')(remove('c')(ws))) // back to the second state
    server.lose = ['answer']
    await device.sync.flush() // landed
    expect(ids(server.ws)).toEqual(['s1', 'a', 'b'])

    device.edit((ws) => add('e')(remove('b')(ws)))
    await device.sync.flush()
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: ids(server.ws), device: ids(device.view()) }).toEqual({ server: ['s1', 'a', 'e'], device: ['s1', 'a', 'e'] })
    device.sync.dispose()
  })
})

// A device keeps four saves without an answer (docs/sync-and-offline.md, case 10).
describe('the limit: a fifth save without an answer', () => {
  it.fails('the second of five states landed and is not kept: a new symbol of it that is deleted stays deleted', async () => {
    const device = await open()
    try {
      for (const [lost, id] of [['request', 's2'], ['answer', 's3'], ['request', 's4'], ['request', 's5'], ['request', 's6']] as const) {
        device.edit(add(id))
        server.lose = [lost]
        await device.sync.flush()
      }
      expect(server.saves).toBe(1)
      device.edit(remove('s3'))
      await device.sync.flush()
      expect(ids(server.ws)).not.toContain('s3')
    } finally {
      device.sync.dispose()
    }
  })
})

describe('a save that gets no answer by design', () => {
  it('the page reloads after the take-back: the cache still names the save, the symbol stays deleted', async () => {
    const device = await open()
    device.edit(add('s2'))
    server.lose = ['answer']
    await device.sync.flush()
    device.edit(remove('s2'))
    device.sync.dispose() // the teardown writes the cache

    const reopened = await open(device.id)
    await reopened.sync.flush()
    expect(reopened.sync.hasUnsynced).toBe(false)
    expect({ server: ids(server.ws), device: ids(reopened.view()) }).toEqual({ server: ['s1'], device: ['s1'] })
    reopened.sync.dispose()
  })

  it('the teardown beacon: a Trupp that left with it and is removed when the tab is back stays removed', async () => {
    const trupp = { id: 't1', name: 'Trupp 1', entryPressureBar: 300, entryTime: '', lastContactTime: '', status: 'angemeldet' }
    const device = await open()
    device.edit((ws) => ({ ...ws, trupps: [trupp] }))
    device.sync.flushKeepalive() // the tab goes to the background: the beacon lands, nobody answers
    expect(ids(server.ws, 'trupps')).toEqual(['t1'])

    device.edit((ws) => ({ ...ws, trupps: [] }))
    await device.sync.flush()
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: ids(server.ws, 'trupps'), device: ids(device.view(), 'trupps') }).toEqual({ server: [], device: [] })
    device.sync.dispose()
  })
})

// A refused save made no revision, so the server never names it – whatever the values look like.
describe('a save that the server refused', () => {
  it('another device made the same change first: its record stands when this device takes the change back', async () => {
    server.ws = { bands: [column('Früh', 12)] }
    const device = await open()
    otherDeviceSaves(() => ({ bands: [column('Tag', 14)] })) // the same new name, and a later end
    device.edit(() => ({ bands: [column('Tag', 12)] }))
    // the user takes the name back while the save is on its way; the server refuses that save (409)
    server.during = () => device.edit(() => ({ bands: [column('Früh', 12)] }))
    await device.sync.flush()
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: server.ws.bands, device: device.view().bands }, 'the column of the other device stands, with its end')
      .toEqual({ server: [column('Tag', 14)], device: [column('Tag', 14)] })
    device.sync.dispose()
  })

  it('the same save again after one with no answer: the «no» to the second one says nothing about the first', async () => {
    const device = await open()
    device.edit(add('s2'))
    server.lose = ['answer']
    await device.sync.flush() // landed; the device heard «no network»
    // the same state leaves again, and the user deletes the symbol while it is on its way
    server.during = () => device.edit(remove('s2'))
    await device.sync.flush() // refused, because the first save landed
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: ids(server.ws), device: ids(device.view()) }, 'the symbol stays deleted on the server and on the device')
      .toEqual({ server: ['s1'], device: ['s1'] })
    device.sync.dispose()
  })

  it('the state of the second save leaves again as the fifth: the «no» to the fifth says nothing about the second', async () => {
    const device = await open()
    const saveWith = async (lost: 'answer' | 'request', id: string) => {
      device.edit(add(id))
      server.lose = [lost]
      await device.sync.flush()
    }
    await saveWith('request', 's2') // never arrives
    await saveWith('answer', 's3') // lands; the device heard «no network»
    await saveWith('request', 's4') // never arrives
    await saveWith('request', 's5') // never arrives: four states are noted, the limit of the list
    expect(ids(server.ws)).toEqual(['s1', 's2', 's3'])

    // back to the state of the second save. It leaves again, and the list drops its older note.
    device.edit((ws) => remove('s5')(remove('s4')(ws)))
    server.during = () => device.edit(remove('s3')) // the user deletes s3 while that save is on its way
    await device.sync.flush() // refused, because the second save landed
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: ids(server.ws), device: ids(device.view()) }, 's3 stays deleted on the server and on the device')
      .toEqual({ server: ['s1', 's2'], device: ['s1', 's2'] })
    device.sync.dispose()
  })

  it('the teardown beacon carried the same state and landed first: the «no» to the save says nothing about the beacon', async () => {
    const trupp = { id: 't1', name: 'Trupp 1', entryPressureBar: 300, entryTime: '', lastContactTime: '', status: 'angemeldet' }
    const device = await open()
    device.edit((ws) => ({ ...ws, trupps: [trupp] }))
    // while the save is on its way: the tab goes to the background (the beacon lands), comes
    // back, and the user removes the Trupp
    server.during = () => {
      device.sync.flushKeepalive()
      device.edit((ws) => ({ ...ws, trupps: [] }))
    }
    await device.sync.flush() // refused, because the beacon landed
    expect(device.sync.hasUnsynced).toBe(false)
    expect({ server: ids(server.ws, 'trupps'), device: ids(device.view(), 'trupps') }).toEqual({ server: [], device: [] })
    device.sync.dispose()
  })
})

// A merge rule can let the server's value win a clash: a Tafel cell with the later stamp. Merging
// the lost save into the server's copy then changes nothing, although the copy does not hold it.
// Such a save is not the ancestor: it may never have arrived.
describe('a save that never arrived, and another device wrote the same Tafel cell later', () => {
  async function lostThenOverwritten() {
    server.ws = tafel('A', 1)()
    const device = await open()
    device.edit(tafel('B', 5))
    server.lose = ['request']
    await device.sync.flush() // never arrives
    otherDeviceSaves(tafel('C', 8))
    return device
  }

  it('this device keeps its text: the later cell wins, and the clash is reported', async () => {
    const device = await lostThenOverwritten()
    await device.sync.flush()
    expect({ server: cellOf(server.ws), device: cellOf(device.view()), clashes: device.clashes.length }).toEqual({ server: 'C', device: 'C', clashes: 1 })
    device.sync.dispose()
  })

  it('this device takes its text back: the cell of the other device stands', async () => {
    const device = await lostThenOverwritten()
    device.edit(tafel('A', 9))
    await device.sync.flush()
    expect({ server: cellOf(server.ws), device: cellOf(device.view()) }).toEqual({ server: 'C', device: 'C' })
    device.sync.dispose()
  })
})
