// @vitest-environment jsdom
import { handOverNotifyTarget } from './lib/notifyTarget'
import { describe, expect, it, vi } from 'vitest'
import { stubMatchMedia } from './test/dom.test-utils'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import type { BoardAnno, Entity, MittelEntry } from './types'
import { AUTH, SYM, rec, registerHarnessHooks, lastMap, lastBoard, meta, truck, workspaceTree, settle, mount, key, mode, openPlan, boardIds, type WsProps } from './IncidentWorkspace.harness.setup'
import { beginZielPick, endZielPick } from './lib/zielPick'
import { JournalStore } from './lib/journalStore'
import * as layerPoints from './lib/layerPoints'
import { readDraft } from './lib/draftKeep'
import { georefDispatch } from './lib/georefMode'
import { appConfig } from './config/appConfig'
import { WorkspaceSync } from './lib/api/workspaceSync'
import type { Saved } from './lib/workspace'

/*
 * The workspace harness (shared setup: IncidentWorkspace.harness.setup.tsx) — the surfaces:
 *
 *   (a) the keyboard: one window listener routes K/C/A/R, digits, 0, ⌘Z and ⌘D by surface; an
 *       open modal leaves every key alone; an alignment session swallows navigation.
 *   (k) Koordinaten is a tool like any other: arming one ends the other.
 *   (m) Messen keeps its path through every way out until «Leeren».
 *   (b) the ONE timeline: a Karte commit and a plan step, taken back in order by ⌘Z — across a
 *       surface switch that unmounts the plan (its stacks live here, not in the Whiteboard).
 *   (d) the render budget: how many commits mount + idle cost, against a recorded baseline — a
 *       move that adds a memo, a state or an effect-order change shows up here first.
 *   (h) the phone FAB stays off the Atemschutz board.
 *   (l) «Unterirdische Bauten» on the Einsatz map.
 */

vi.mock('./lib/auth', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./lib/auth')>()
  const logout = () => Promise.resolve()
  // one stable value per role, so a render never hands the workspace a «new» user
  const valueOf = (role: typeof AUTH.role) => ({
    user: { id: 'u1', username: 'fu', display_name: 'FU Test', role, color: null, last_login: null },
    loading: false, probeUnreachable: false, sessionExpired: false, login: () => Promise.resolve(), logout,
  })
  const values = { editor: valueOf('editor'), el: valueOf('el'), viewer: valueOf('viewer') }
  return { ...mod, useAuth: () => values[AUTH.role] }
})
vi.mock('./lib/useSymbols', async (importOriginal) => ({ ...(await importOriginal<typeof import('./lib/useSymbols')>()), useSymbols: () => SYM }))
vi.mock('./components/MapView', () => ({
  MapView: (p: Record<string, unknown>) => { rec.map.push(p); return <div data-testid="mapview" /> },
}))
vi.mock('./components/Whiteboard', async () => {
  const { useBoardDoc } = await vi.importActual<typeof import('./components/useBoardDoc')>('./components/useBoardDoc')
  type P = Omit<Parameters<typeof useBoardDoc>[0], 'selId' | 'setSelId' | 'editId' | 'setEditId'> & { keysRef?: { current: unknown }; fitRef?: { current: unknown } }
  function FakeBoard(p: P) {
    rec.board.push(p as unknown as Record<string, unknown>)
    const [selId, setSelId] = useState<string | null>(null)
    const [editId, setEditId] = useState<string | null>(null)
    const doc = useBoardDoc({ ...p, selId, setSelId, editId, setEditId })
    rec.boardDoc = doc as unknown as { commit: (next: unknown[]) => void }
    if (p.keysRef) p.keysRef.current = rec.planKeys
    if (p.fitRef) p.fitRef.current = rec.planFit
    return <div data-testid="whiteboard" />
  }
  return { Whiteboard: FakeBoard }
})
// the Mittel surface as a prop recorder: the entries it is handed, and its save door
vi.mock('./components/MittelView', () => ({
  MittelView: (p: Record<string, unknown> & { entries: MittelEntry[] }) => {
    rec.mittel.push(p)
    return <ul data-testid="mittel">{p.entries.map((e) => <li key={e.id}>{e.label}</li>)}</ul>
  },
}))
// the Rapport's own chunk, prefetched on idle — not part of any contract here
// …recording its props: `events` is the Verlauf as the workspace holds it, which is how (e) reads
// the rows an act wrote without mounting the Verlauf drawer
vi.mock('./components/ReportPreflight', () => ({
  ReportPreflight: (p: { events: { text?: string }[] }) => { rec.report = p; return null },
  requestReportStep: () => {},
}))
vi.mock('./lib/ui', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./lib/ui')>()
  return { ...mod, confirmDialog: () => { rec.confirms++; return Promise.resolve(rec.answers.length ? rec.answers.shift()! : rec.answer) } }
})
// a surface that crashes is caught by its SurfaceBoundary, remounted, and the assertions would run
// against the fresh tree and pass — so every boundary report is recorded and fails the test
vi.mock('./lib/reportError', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/reportError')>()),
  reportClientError: (err: unknown, ctx: { kind?: string; surface?: string } = {}) => {
    rec.reported.push(`${ctx.kind ?? '?'}${ctx.surface ? `(${ctx.surface})` : ''}: ${err instanceof Error ? err.message : String(err)}`)
  },
}))
vi.mock('./lib/mediaQueue', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./lib/mediaQueue')>()
  return { ...mod, flushMediaQueue: async (...a: Parameters<typeof mod.flushMediaQueue>) => { rec.order.push('flush'); return mod.flushMediaQueue(...a) } }
})

registerHarnessHooks()

describe('(a) the keyboard routes by surface', () => {
  // owner on #383 (review round 4): only «Karte & Objekte» stops at the base map's last sharp zoom;
  // the Einsatz keeps 21 for precise placement (lib/mapView · mapMaxZoom without the cap)
  it('the Einsatz map does not ask for the base map\'s zoom cap', async () => {
    await mount()
    expect((lastMap() as unknown as { zoomCapAtBase?: boolean }).zoomCapAtBase).toBeFalsy()
  })

  // r2-q16 (13.12.2026): with no coordinate of its own (no pin yet, or «Adresse nicht eindeutig»
  // took the guess back) the map opens at the station's default centre – the Einsatzort ring
  // there would claim an address that is not
  it('no coordinate of its own, no Einsatzort ring – also when the pin goes while the map is open', async () => {
    const m = meta()
    const { rerender } = render(workspaceTree(m, {}).tree)
    await settle()
    expect(lastMap().showOrigin).toBe(true)
    rerender(workspaceTree({ ...m, lat: null, lng: null }, {}).tree)
    await settle()
    expect(lastMap().showOrigin).toBe(false)
  })

  it('K / C / A / R switch surfaces, each claiming the key', async () => {
    await mount()
    expect(mode()).toBe('map')
    for (const [k, m] of [['c', 'checklists'], ['a', 'atemschutz'], ['r', 'rapport'], ['k', 'map']] as const) {
      expect(key(k).defaultPrevented).toBe(true)
      expect(mode()).toBe(m)
    }
  })

  it('a digit with no module of that number is inert — but still claimed', async () => {
    await mount()
    expect(key('7').defaultPrevented).toBe(true)
    expect(mode()).toBe('map')
  })

  it('0 fits the Plan through its exposed fit; on the Karte it never reaches the Plan', async () => {
    await mount()
    expect(key('0').defaultPrevented).toBe(true)
    expect(rec.planFit).not.toHaveBeenCalled()
    await openPlan('tafel')
    key('0')
    expect(rec.planFit).toHaveBeenCalledTimes(1)
  })

  it('⌘D duplicates the Karte selection; on a Plan it is the board’s own duplicate', async () => {
    await mount()
    act(() => lastMap().onSelect(truck))
    expect(key('d', { metaKey: true }).defaultPrevented).toBe(true)
    await settle()
    expect(lastMap().entities.filter((e) => e.symbol === 'VKF Fahrzeug')).toHaveLength(2)
    await openPlan('tafel')
    key('d', { ctrlKey: true })
    expect(rec.planKeys.duplicate).toHaveBeenCalledTimes(1)
  })

  it('⌘D on a surface that cannot duplicate does nothing and claims nothing', async () => {
    await mount()
    key('c')
    expect(key('d', { metaKey: true }).defaultPrevented).toBe(false)
  })

  it('a tool key reaches the surface that is showing', async () => {
    await mount()
    await openPlan('tafel')
    key('l')
    expect(rec.planKeys.pickTool).toHaveBeenCalledWith('line')
  })

  it('an open modal owns the keyboard — nothing routes behind it', async () => {
    await mount()
    key('?') // Hilfe
    await settle()
    expect(key('c').defaultPrevented).toBe(false)
    expect(mode()).toBe('map')
  })

  it('an alignment session swallows navigation — only its own Karte/Modul pair stays reachable', async () => {
    await mount()
    act(() => georefDispatch({ type: 'start', planId: 'tafel', pairs: [], aspect: 1.414 }))
    try {
      expect(key('c').defaultPrevented).toBe(true)
      expect(mode()).toBe('map')
      expect(key(']', { metaKey: true }).defaultPrevented).toBe(true)
      expect(mode()).toBe('map')
      expect(key('7').defaultPrevented).toBe(true)
      expect(mode()).toBe('map')
    } finally {
      act(() => georefDispatch({ type: 'end' }))
    }
  })
})

// UX sweep M1 (20.10.2026, owner: «any tool should end the coordinate mode, and vice versa»):
// Koordinaten stayed on under every tool and silently took the taps the armed tool's dock asked for.
it('returns a named map note to the Trupp form as its Ziel', async () => {
  await mount()
  const field = 'atemschutz:test:ziel'
  act(() => beginZielPick({ kind: 'form', form: { mode: 'create' }, field }))
  act(() => lastMap().onSelect({ ...truck, kind: 'note', symbol: undefined, label: 'Eingang West' }))
  expect(readDraft(field, '')).toBe('Eingang West')
  expect(mode()).toBe('atemschutz')
  act(endZielPick)
})

it('fills Ziel with the hydrant tapped inside a drawn area', async () => {
  const area = { id: 'zone', kind: 'area', label: 'Zone A', coords: [[7, 47], [8, 47], [8, 48], [7, 48]] }
  await mount({ workspace: { entities: [], drawings: [area] } as unknown as WsProps['workspace'] })
  const field = 'atemschutz:test:hydrant'
  const layers = vi.spyOn(layerPoints, 'magnetLayerPoints').mockReturnValue([
    [{ id: 'h1', layer: 'hydranten', label: 'Hydrant 17', at: [7.6, 47.5] }],
  ])
  try {
    act(() => beginZielPick({ kind: 'form', form: { mode: 'create' }, field }))
    const tap = { x: 100, y: 150 }
    const { ref, onSelectDrawing } = lastMap() as ReturnType<typeof lastMap> & {
      ref: { current: { project: () => typeof tap } | null }
      onSelectDrawing: (id: string, at: typeof tap) => void
    }
    act(() => {
      ref.current = { project: () => tap }
      onSelectDrawing(area.id, tap)
      ref.current = null
    })
    expect(readDraft(field, '')).toBe('Hydrant 17')
  } finally {
    layers.mockRestore()
    act(endZielPick)
  }
})

it('a tap on a Leitung lights it without selecting it; «Bearbeiten» selects it, Esc lets go', async () => {
  const hose = { id: 'hose', kind: 'line', lineNo: 1, coords: [[7.5, 47.5], [7.6, 47.6]] }
  await mount({ workspace: { entities: [], drawings: [hose] } as unknown as WsProps['workspace'] })
  const map = () => lastMap() as unknown as { followedLineId: string | null; selectedDrawingId: string | null; onSelectDrawing: (id: string) => void; onEditDrawing: (id: string) => void }
  const state = () => [map().followedLineId, map().selectedDrawingId]
  act(() => map().onSelectDrawing('hose'))
  expect(state()).toEqual(['hose', null])
  act(() => { fireEvent.keyDown(window, { key: 'Escape' }) })
  expect(state()).toEqual([null, null])
  act(() => map().onSelectDrawing('hose'))
  act(() => { fireEvent.keyDown(window, { key: 'x' }) }) // Koordinaten is a tool: it ends the follow
  expect(state()).toEqual([null, null])
  act(() => map().onSelectDrawing('hose')) // …and none starts beside it: the tap selects, as without the follow
  expect(state()).toEqual([null, 'hose'])
  act(() => { fireEvent.keyDown(window, { key: 'Escape' }) })
  act(() => { fireEvent.keyDown(window, { key: 'Escape' }) })
  expect(state()).toEqual([null, null])
  act(() => map().onSelectDrawing('hose'))
  act(() => map().onEditDrawing('hose'))
  expect(state()).toEqual([null, 'hose'])
})

it('«Bearbeiten» on a lit Leitung closes an open Ebenen, which would cover the editor', async () => {
  const hose = { id: 'hose', kind: 'line', lineNo: 1, coords: [[7.5, 47.5], [7.6, 47.6]] }
  await mount({ workspace: { entities: [], drawings: [hose] } as unknown as WsProps['workspace'] })
  const map = () => lastMap() as unknown as { followedLineId: string | null; onSelectDrawing: (id: string) => void; onEditDrawing: (id: string) => void }
  const layers = () => screen.queryByRole('button', { name: 'Alle ein' })
  act(() => map().onSelectDrawing('hose'))
  fireEvent.click(screen.getAllByRole('button', { name: /^Ebenen/ })[0])
  await settle()
  expect([map().followedLineId, !!layers()]).toEqual(['hose', true])
  act(() => map().onEditDrawing('hose'))
  await settle()
  expect(layers()).toBeNull()
})

it('a lit Leitung another device removed comes back plain', async () => {
  const m = meta()
  const sync = new WorkspaceSync(m.id)
  const hose = { id: 'hose', kind: 'line', lineNo: 1, coords: [[7.5, 47.5], [7.6, 47.6]] }
  type Blob = Parameters<NonNullable<typeof sync.onApplyMerged>>[0]
  render(workspaceTree(m, { sync, workspace: { entities: [], drawings: [hose] } as unknown as Saved }).tree)
  await settle(60)
  const map = () => lastMap() as unknown as { followedLineId: string | null; drawings: unknown[]; onSelectDrawing: (id: string) => void }
  act(() => map().onSelectDrawing('hose'))
  expect(map().followedLineId).toBe('hose')
  act(() => sync.onApplyMerged?.({ entities: [], drawings: [] } as unknown as Blob, 1))
  await settle(60)
  expect(map().drawings).toHaveLength(0)
  act(() => sync.onApplyMerged?.({ entities: [], drawings: [hose] } as unknown as Blob, 2))
  await settle(60)
  expect(map().drawings).toHaveLength(1)
  expect(map().followedLineId).toBeNull()
})

it('a row of «Personen» switches the layer of its symbol back on', async () => {
  const m = meta()
  const rescue = { id: 'r1', kind: 'symbol', symbol: appConfig.symbols.rescueName, layer: appConfig.defaults.operationalLayerId, coord: [7.6, 47.5], label: 'Kind 2. OG' }
  render(workspaceTree(m, { workspace: { entities: [rescue], layerState: [{ id: rescue.layer, visible: false, opacity: 1 }] } as unknown as Saved }).tree)
  await settle()
  const shown = () => (lastMap() as unknown as { isVisible: (id: string) => boolean }).isVisible(rescue.layer)
  expect(shown()).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: /^Personen/ }))
  fireEvent.click(screen.getByRole('button', { name: /Kind 2\. OG/ }))
  await settle()
  expect(shown()).toBe(true)
  expect((lastMap() as unknown as { selectedId: string }).selectedId).toBe('r1')
})

describe('(k) Koordinaten is a tool like any other', () => {
  const picking = () => (lastMap() as unknown as { picking: boolean }).picking
  const placing = () => (lastMap() as unknown as { placing: boolean }).placing

  it('arming a tool ends the crosshair', async () => {
    await mount()
    key('x')
    expect(picking()).toBe(true)
    key('l')
    expect(picking()).toBe(false)
    expect(placing()).toBe(true)
  })

  it('entering it puts the armed tool down — and asks about its open draft; «Speichern» keeps it', async () => {
    await mount()
    key('f') // Fläche, tapped corners
    const onMapClick = (lastMap() as unknown as { onMapClick: (c: [number, number]) => void }).onMapClick
    act(() => { onMapClick([7.6, 47.5]); onMapClick([7.601, 47.5]); onMapClick([7.601, 47.501]) })
    rec.answers.push(true) // «Speichern»
    key('x')
    await settle()
    expect(rec.confirms).toBe(1)
    expect(picking()).toBe(true)
    expect(placing()).toBe(false)
    expect(lastMap().drawings.filter((d) => d.kind === 'area')).toHaveLength(1)
  })
})

// UX sweep 29.11.2026 #10 (owner pick B): every way out of Messen keeps the measurement until
// «Leeren» – the Plan's and the station viewer's rule too (usePlanMeasure, useKarteTools). The dock's
// ✕ used to wipe it while Esc and another tool kept it.
describe('(m) Messen keeps its path until «Leeren»', () => {
  const points = () => (lastMap() as unknown as { measurePoints: unknown[] }).measurePoints
  const measureTwo = () => {
    const onMapClick = (lastMap() as unknown as { onMapClick: (c: [number, number]) => void }).onMapClick
    act(() => { onMapClick([7.6, 47.5]) })
    act(() => { onMapClick([7.601, 47.5]) })
  }

  it('the dock\'s ✕, Esc and another tool put Messen down; armed again the path is back', async () => {
    await mount()
    key('d')
    measureTwo()
    expect(points()).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.cancel }))
    expect(points()).toHaveLength(0) // not on the map while Messen is down
    key('d')
    expect(points()).toHaveLength(2)
    key('Escape')
    key('l')
    key('d')
    expect(points()).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.clear }))
    expect(points()).toHaveLength(0)
  })
})

describe('(b) one timeline across the Karte and a Plan', () => {
  const note = (id: string): BoardAnno => ({ id, kind: 'text', x: 0.5, y: 0.5, floor: 0, text: id })

  it('a Karte commit then a plan step come back in order — across the plan’s unmount', async () => {
    await mount()
    // the Karte: a freehand Linie, committed through the ordinary funnel
    key('l')
    act(() => lastMap().onFreehand([[7.6, 47.5], [7.61, 47.51]]))
    await settle()
    expect(lastMap().drawings).toHaveLength(1)
    // the Plan: one step, laid down exactly as the Whiteboard lays one (useBoardDoc · commit)
    await openPlan('tafel')
    act(() => rec.boardDoc!.commit([...lastBoard()!.annos, note('n1')]))
    await settle()
    expect(boardIds()).toContain('n1')
    // away and back: the board unmounts on the Karte and mounts again
    key('k'); await settle()
    await openPlan('tafel')
    expect(boardIds()).toContain('n1')
    // ⌘Z: the plan step first (the latest)…
    key('z', { metaKey: true }); await settle()
    expect(boardIds()).not.toContain('n1')
    key('k'); await settle()
    expect(lastMap().drawings).toHaveLength(1)
    // …then the Karte's line, from wherever we stand
    key('z', { metaKey: true }); await settle()
    expect(lastMap().drawings).toHaveLength(0)
    // ↷ brings them back in the same chronology
    key('z', { metaKey: true, shiftKey: true }); await settle()
    expect(lastMap().drawings).toHaveLength(1)
  })

  it('a plan step is undone while the plan is NOT mounted — its stack lives in the workspace', async () => {
    await mount()
    await openPlan('tafel')
    act(() => rec.boardDoc!.commit([...lastBoard()!.annos, note('n2')]))
    await settle()
    key('k'); await settle()
    const renders = rec.board.length
    key('z', { metaKey: true }); await settle()
    expect(rec.board.length).toBe(renders) // nothing re-mounted the board to do it
    await openPlan('tafel')
    expect(boardIds()).not.toContain('n2')
  })
})

/** what the server answers for the Einsatzobjekt at the address */
const building = (id: string, modules: string[]) => [{
  id, name: id, address: null, lat: 47.5, lng: 7.6, source_note: null, filing_folder: null, updated_at: '2026-12-23', distance_m: 0,
  plans: modules.map((module) => ({
    id: `plan:${id}:${module}`, object_id: id, module, kind: 'pdf', title: module, source_type: 'upload', source_note: null,
    content_type: 'application/pdf', size_bytes: 1, feature_count: null, current_version: 1, fetch_url: null, updated_at: '2026-12-23',
  })),
}]

// 23.12.2026: the Plan showed the new building's first sheet, but the old module stayed the active
// one – so what was drawn on it was filed under a plan the new building does not have
it('a corrected Einsatzort whose building lacks the open module opens the first plan it has', async () => {
  let near: ReturnType<typeof building> | null = building('castle', ['modul1', 'modul2-3'])
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const lookup = String(input instanceof Request ? input.url : input).endsWith('/objects')
    if (lookup && !near) throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify(lookup ? near : {}), { status: lookup ? 200 : 404, headers: { 'content-type': 'application/json' } })
  }))
  const m = meta(), sync = new WorkspaceSync(m.id)
  const view = render(workspaceTree(m, { sync }).tree)
  await settle()
  // a mark on the castle's Modul 1 …
  await openPlan('modul1')
  act(() => rec.boardDoc!.commit([{ id: 'n1', kind: 'text', x: 0.5, y: 0.5, text: 'Hydrant' }]))
  expect(boardIds()).toEqual(['n1'])
  await openPlan('modul2-3')
  // the server cannot be reached: the building is not known, so the module may still come
  near = null
  view.rerender(workspaceTree({ ...m, address: 'Schulweg 1' }, { sync }).tree)
  await waitFor(() => expect((lastBoard()?.plans as { id: string }[]).some((p) => p.id === 'modul1')).toBe(false))
  expect(lastBoard()?.activeId).toBe('modul2-3')
  near = building('school', ['modul1', 'modul6'])
  view.rerender(workspaceTree({ ...m, address: 'Schulweg 2' }, { sync }).tree)
  await waitFor(() => expect(lastBoard()?.activeId).toBe('modul1'))
  // … is not on the school's, and its sheet is still there for the lists and the Rapport
  expect(boardIds()).toEqual([])
  expect((lastBoard()?.plans as { id: string; code: string }[]).find((p) => p.id === 'object:castle:plan:modul1')?.code).toBe('Modul 1 · anderes Gebäude')
})

// …and the same with «Gebäude» open: the castle's untouched storeys go, the school has none
it('«Gebäude» without storeys after a corrected Einsatzort is the Umrisse, never the first module', async () => {
  let near = building('castle', ['modul1', 'modul6'])
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const lookup = String(input instanceof Request ? input.url : input).endsWith('/objects')
    return new Response(JSON.stringify(lookup ? near : {}), { status: lookup ? 200 : 404, headers: { 'content-type': 'application/json' } })
  }))
  const id = 'object:castle:plan:modul6'
  const workspace = {
    entities: [truck], activePlanId: 'gebaeude',
    building: { ring: [], ringAspect: 1, floors: [0], pack: { aspect: 1, bindingId: id } },
    planBindings: [{ id, objectId: 'castle', planId: 'modul6', datasetId: 'plan:castle:modul6', planVersion: 1, page: 0, title: 'Modul 6', source: 'none', georef: { pairs: [] }, floors: [{ page: 0, index: 0, name: 'EG' }] }],
  } as unknown as Saved
  const m = meta(), sync = new WorkspaceSync(m.id)
  const view = render(workspaceTree(m, { sync, workspace }).tree)
  await settle()
  await openPlan('gebaeude')
  near = building('school', ['modul1'])
  view.rerender(workspaceTree({ ...m, address: 'Schulweg 2' }, { sync, workspace }).tree)
  await waitFor(() => expect(lastBoard()?.building).toBeNull())
  expect(lastBoard()?.activeId).toBe('osm')
  near = building('castle', ['modul1', 'modul6'])
  view.rerender(workspaceTree(m, { sync, workspace }).tree)
  await waitFor(() => expect(lastBoard()?.activeId).toBe('gebaeude'))
})

// 24.12.2026: the tile was tapped in the first seconds of an Einsatz, and the outlines stayed on
// screen after the storeys had come
it('«Gebäude» tapped before its storeys are there waits, and shows them when they come', async () => {
  let publish = (_: Response) => {}
  let near = building('castle', ['modul6'])
  const floors = new Promise<Response>((done) => { publish = done })
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.endsWith('/objects')) return json(near)
    if (url.includes('/alignments')) return url.includes('school') ? new Promise<Response>(() => {}) : floors
    return url.includes('plan-scales') ? json({}) : json({}, 404)
  }))
  const m = meta(), sync = new WorkspaceSync(m.id), save = vi.spyOn(sync, 'save')
  const view = render(workspaceTree(m, { sync }).tree)
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Gebäude' }))
  await waitFor(() => expect(lastBoard()).toMatchObject({ activeId: 'osm', storeysComing: true }), { timeout: 10_000 })
  // an older build shows the first module under a saved «gebaeude» without storeys
  await waitFor(() => expect(save.mock.lastCall?.[0]).toMatchObject({ activePlanId: 'osm', building: null }))
  await act(async () => publish(json({
    dataset_id: 'plan:castle:modul6', plan_version: 1, revision_url: '', page_count: 1,
    floors: [{ page: 0, index: 0, name: 'EG' }], alignments: [{ id: 1, page: 0, aspect: 1.4, approved_at: '2026-12-24', pairs: [] }],
  })))
  await waitFor(() => expect(lastBoard()).toMatchObject({ activeId: 'gebaeude', storeysComing: false }), { timeout: 10_000 })
  await waitFor(() => expect(save.mock.lastCall?.[0]).toMatchObject({ activePlanId: 'gebaeude', building: { floors: [0] } }))
  // …and the step back to the outlines, by hand, stays
  act(() => (lastBoard()!.onBuildingFace as (face: 'pick' | 'stack') => void)('pick'))
  expect(lastBoard()?.activeId).toBe('osm')
  // also while the storeys of a corrected address are coming: the outlines are what was asked for
  near = building('school', ['modul6'])
  view.rerender(workspaceTree({ ...m, address: 'Schulweg 2' }, { sync }).tree)
  await waitFor(() => expect(lastBoard()).toMatchObject({ activeId: 'osm', building: null, storeysComing: false }))
})

describe('(d) the render budget', () => {
  // Recorded 23.09.2026 on the code before the split: 4 on every one of repeated runs (mount, the
  // IndexedDB hydrate, the 404s settling). A hook extraction must not RAISE it: an added state, a changed effect
  // order or a new unstable identity lands here as extra commits before it lands in the field.
  const MOUNT_IDLE_COMMITS = 4

  it('mount + idle stays within the recorded number of commits', async () => {
    let commits = 0
    const { tree } = workspaceTree(meta(), {}, () => { commits++ })
    // Keep counting from mount, but let the journal finish reading IndexedDB in one act.
    // A fixed wait can split the same work across two idle samples on a slow runner.
    const init = vi.spyOn(JournalStore.prototype, 'init')
    try {
      render(tree)
      await act(async () => { await init.mock.results[0].value })
    } finally { init.mockRestore() }
    await settle(60); await settle(60); await settle(60)
    expect(commits).toBeLessThanOrEqual(MOUNT_IDLE_COMMITS)
  })
})

/* Owner, sweep 27.10.2026 #10: the phone's Eintrag FAB shows on the Trupps page too. (N9 had kept
   it off: it sat on the third crew's «Kontakt»; the board's list now ends above it,
   Atemschutz.module · `.body` – a layout fact jsdom cannot measure.) */
describe('(h) the phone FAB stays on the Trupps page', () => {
  it('shows on the Karte and on the Trupps page', async () => {
    // the harness's afterEach unstubs it
    stubMatchMedia((q) => q.includes('max-width: 600px'))
    await mount()
    expect(document.querySelector('.fab-entry')).toBeTruthy()
    key('a')
    await settle()
    expect(mode()).toBe('atemschutz')
    expect(document.querySelector('.fab-entry')).toBeTruthy()
  })

  it('a tapped Trupp alarm puts the Verlauf that covers the board away', async () => {
    stubMatchMedia((q) => q.includes('max-width: 600px'))
    await mount()
    const verlauf = () => document.querySelector('button.tb-act[aria-expanded]')!
    fireEvent.click(verlauf())
    await settle()
    expect(verlauf().getAttribute('aria-expanded')).toBe('true')
    handOverNotifyTarget('atemschutz:t1')
    act(() => { window.dispatchEvent(new Event('kp-notify-target')) })
    await settle()
    expect(mode()).toBe('atemschutz')
    expect(verlauf().getAttribute('aria-expanded')).toBe('false')
  })

  // owner's mock pick kpf-01 A (13.12.2026): held sideways the FAB gives its room to the map, and
  // the top bar's «Eintrag» is the way in – opened the FAB's way, inside the tap
  it('held sideways: no FAB, and the top bar\'s «Eintrag» opens the composer', async () => {
    stubMatchMedia((q) => q.includes('orientation: landscape'))
    await mount()
    expect(document.querySelector('.fab-entry')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: /^Eintrag/ })[0])
    expect(document.querySelector('.journal-composer')).toBeTruthy()
  })
})

/* Karte review round 5 (owner, 18.10.2026): «activate underground by default and also show it on the
   normal map (during an incident)» — lib/underground. */
describe('(l) «Unterirdische Bauten» on the Einsatz map', () => {
  it('is on without a tap: asked once, drawn first (under the ERG rings, drawings and symbols), switchable in Ebenen', async () => {
    const sq = (lng: number, lat: number, d: number) => [[lng, lat], [lng + d, lat], [lng + d, lat + d], [lng, lat + d], [lng, lat]]
    const set = { enabled: true, fetchedAt: '2026-10-18T03:00:00+00:00', count: 1, geometry: { type: 'MultiPolygon', coordinates: [[sq(7.6, 47.5, 0.0002)]] } }
    const asked: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (u: RequestInfo | URL) => {
      const url = String(u)
      if (url.includes('/api/reference/underground')) { asked.push(url); return new Response(JSON.stringify(set), { status: 200, headers: { 'content-type': 'application/json' } }) }
      return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })
    }))
    await mount()
    type Ov = { id: string; layer: string; minzoom?: number; fillOpacity?: number; lineDasharray?: number[] }
    const overlays = () => (lastMap().preparedOverlays ?? []) as Ov[]
    const visible = (id: string) => (lastMap().isVisible as (l: string) => boolean)(id)
    await waitFor(() => expect(overlays()[0]?.id).toBe('underground'))
    expect(asked).toHaveLength(1)
    const ov = overlays()[0]
    expect(ov).toMatchObject({ minzoom: 16, fillOpacity: 0 })
    expect(ov.lineDasharray).toBeTruthy()
    expect(visible(ov.layer)).toBe(true)
    // an Ebenen row like any other: off takes it off the map, «Standard» brings it back
    fireEvent.click(screen.getAllByRole('button', { name: /^Ebenen/ })[0])
    const row = () => screen.getByRole('button', { name: /^Unterirdische Bauten – / })
    expect(row().getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(row())
    expect(visible(ov.layer)).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.layerPanel.reset }))
    expect(visible(ov.layer)).toBe(true)
    expect(asked).toHaveLength(1)
  })
})

/* Perf sweep 26.11.2026 #12: the ADR (587 KB) and ERG (76 KB) tables load when something on the
   board needs them, not on every launch (lib/useHazardData). The workspace's own reader is the
   ERG rings; the placard's plate (MapMarkers, mocked here with MapView) asks for the ADR table. */
describe('(m) the hazard tables', () => {
  it('a board without a UN number fetches neither; a placard already on it fetches the ERG table at open', async () => {
    const asked: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (u: RequestInfo | URL) => {
      const url = String(u)
      if (/(un-hazard|erg)\.json$/.test(url)) {
        asked.push(url.split('/').pop()!)
        return new Response(JSON.stringify(url.endsWith('erg.json') ? { version: '2024', un: {} } : []), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })
    }))
    const first = await mount()
    await settle(60)
    expect(asked).toEqual([])
    first.unmount()
    const placard = { id: 'g1', kind: 'symbol', layer: 'lage', symbol: appConfig.symbols.placardName, coord: [7.6, 47.5], fields: { [appConfig.copy.contextPanel.unField]: '1203' } } as Entity
    await mount({ workspace: { entities: [truck, placard] } as unknown as WsProps['workspace'] })
    await waitFor(() => expect(asked).toEqual(['erg.json']))
  })
})
