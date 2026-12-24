// @vitest-environment jsdom
// The key order of the server's copy, end to end: one real WorkspaceSync engine, the app's
// IndexedDB layer on fake-indexeddb, and a server that stores the blob as PostgreSQL's JSONB
// does – every object's keys re-sorted (by length in bytes, then by bytes). No generator, no
// simulator world.
//
//   pnpm exec vitest run sim/repro/key-order-engine.test.ts
//
// The engine's merge ancestor after its own save is the blob it built (workspaceSync.ts ·
// pushCurrent: `base: landed`), the server's copy comes back re-sorted. A comparison by
// JSON.stringify then reads the same value as two values.
//
// `it.fails`: a case that a known defect still fails. The fix of the defect removes the mark.
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../src/lib/api'
import { WorkspaceSync } from '../../src/lib/api/workspaceSync'
import { PAGE } from '../arb'

type Ws = Record<string, unknown>

const server = vi.hoisted(() => {
  const order = (a: string, b: string): number => Buffer.byteLength(a) - Buffer.byteLength(b) || Buffer.compare(Buffer.from(a), Buffer.from(b))
  const jsonb = (v: unknown): unknown => (Array.isArray(v) ? v.map(jsonb)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort(order).map((k) => [k, jsonb((v as Record<string, unknown>)[k])])) : v)
  return { ws: {} as Record<string, unknown>, rev: 1, jsonb }
})

vi.mock('../../src/lib/api/workspace', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/api/workspace')>()),
  getWorkspace: async () => ({ workspace: structuredClone(server.ws), workspace_rev: server.rev }),
  putWorkspace: async (_id: string, ws: Ws, baseRev: number) => {
    if (baseRev !== server.rev) throw new ApiError(409, 'Workspace wurde zwischenzeitlich geändert')
    server.ws = server.jsonb(structuredClone(ws)) as Ws
    return { workspace: null, workspace_rev: ++server.rev }
  },
}))

/** Another device saves: it reads the server's copy, changes it and writes it back. */
function otherDevice(change: (ws: Ws) => Ws): void {
  server.ws = server.jsonb(change(structuredClone(server.ws))) as Ws
  server.rev++
}

let incident = 0
async function open() {
  const sync = new WorkspaceSync(`key-order-${++incident}`, { debounceMs: 60_000 })
  let view: Ws = (await sync.init()).workspace ?? {}
  const conflicts: string[] = []
  sync.onApplyMerged = (ws) => { view = ws }
  sync.onFormConflicts = (list) => { conflicts.push(...list.map((c) => c.key)) }
  return { sync, conflicts, view: () => view, edit(change: (ws: Ws) => Ws) { view = change(view); sync.save(view) } }
}

beforeEach(() => { Object.assign(server, { ws: {}, rev: 1 }) })

describe('a Messpunkt reading that this device takes back while another device renames the point', () => {
  const point = (label: string, readings: unknown[]) => ({ id: 'mp1', entity: { id: 'mp1', kind: 'symbol', layer: 'lage', coord: [7.5, 47.5], symbol: 'Messpunkt', label, readings } })
  const readings = (ws: Ws) => (ws.objects as { entity: { readings: unknown[] } }[])[0].entity.readings

  async function scenario(v: Record<string, string>): Promise<unknown[]> {
    server.ws = server.jsonb({ objects: [point('M1', [])] }) as Ws
    const device = await open()
    device.edit((ws) => ({ ...ws, objects: [point('M1', [{ t: 1_000, v }])] })) // the radio report is typed in
    await device.sync.flush()
    otherDevice((ws) => ({ ...ws, objects: [{ ...(ws.objects as Ws[])[0], entity: { ...((ws.objects as { entity: Ws }[])[0].entity), label: 'M1 Nord' } }] }))
    device.edit((ws) => ({ ...ws, objects: [point('M1', [])] })) // ↶: the reading was a mistake
    await device.sync.flush() // 409, merge, save
    expect(device.sync.hasUnsynced).toBe(false)
    device.sync.dispose()
    return readings(server.ws)
  }

  it('control: gases in the order JSONB keeps (CO, Ex – the preset of the app): the reading stays gone', async () => {
    expect(await scenario({ CO: '5', Ex: '0' })).toEqual([])
  })

  it.fails('gases in another order (o2, co – a later preset): the reading stays gone', async () => {
    expect(await scenario({ o2: '20.9', co: '5' })).toEqual([])
  })
})

describe('a Tafel line with a Stichwort that this device edits while another device writes another cell', () => {
  const page = (lines: unknown[], f1: string, t: Record<string, number>) => ({ id: 'pg1', sheet: { planId: 'tafel', anno: { id: 'pg1', kind: 'form', x: 0, y: 0, form: {
    v: 1, tpl: { id: 'tpl', version: 1, title: 'Seite' }, page: PAGE, at: '2026-07-06T10:00:00.000Z',
    values: { quad: { lines: { box: lines } }, txt: { fields: { f1 } } }, t,
  } } } })

  async function scenario(line: (text: string) => Record<string, string>): Promise<{ text: string; conflicts: string[] }> {
    server.ws = server.jsonb({ objects: [page([], 'x', {})] }) as Ws
    const device = await open()
    device.edit((ws) => ({ ...ws, objects: [page([line('Rauch')], 'x', { 'l|quad|box|l1': 5 })] })) // this device writes the line
    await device.sync.flush()
    otherDevice((ws) => { // the other device writes the text field of the page, not the line
      const copy = structuredClone(ws) as { objects: { sheet: { anno: { form: { values: { txt: { fields: { f1: string } } }; t: Record<string, number> } } } }[] }
      copy.objects[0].sheet.anno.form.values.txt.fields.f1 = 'y'
      copy.objects[0].sheet.anno.form.t['f|txt|f1'] = 8
      return copy as unknown as Ws
    })
    device.edit((ws) => ({ ...ws, objects: [page([line('Rauch im Keller')], 'x', { 'l|quad|box|l1': 9 })] })) // …and corrects its line
    await device.sync.flush()
    expect(device.sync.hasUnsynced).toBe(false)
    device.sync.dispose()
    const form = (server.ws.objects as { sheet: { anno: { form: { values: { quad: { lines: { box: { text: string }[] } } } } } } }[])[0].sheet.anno.form
    return { text: form.values.quad.lines.box[0].text, conflicts: device.conflicts }
  }

  it('control: a line without a Stichwort – its correction stands, no conflict is reported', async () => {
    expect(await scenario((text) => ({ id: 'l1', text, trend: 'up' }))).toEqual({ text: 'Rauch im Keller', conflicts: [] })
  })

  it.fails('a line with a Stichwort – its correction stands, no conflict is reported', async () => {
    expect(await scenario((text) => ({ id: 'l1', text, trend: 'up', tag: 'Gas' }))).toEqual({ text: 'Rauch im Keller', conflicts: [] })
  })
})
