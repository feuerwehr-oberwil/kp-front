// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useEffect, useRef, useState } from 'react'
import type { BoardAnno, BuildingDoc, PlanDocument, Trupp } from '../types'
import { loadHiddenFloors, saveHiddenFloors } from '../lib/floorPrefs'
import { appConfig } from '../config/appConfig'
import { fillTemplate } from '../lib/format'
import type { SymbolsApi } from '../lib/useSymbols'
import type { BuildingInfo } from '../lib/api/building'
import { NODE_HOLD_ARM_MS, NODE_HOLD_FIRE_MS, NODE_HOLD_MOVE_PX } from '../lib/nodeHold'
import { HOLD_DRAG_MS } from '../lib/holdTimings'

// The OSM sheet fetches live footprints from the backend; the surface's CONTRACT is what is
// under test, so the outline component is stubbed down to the one thing it does — report how it
// was armed, and hand a picked footprint back.
const osm = vi.hoisted(() => ({ calls: [] as { interactive?: boolean }[] }))
const lastArmed = () => osm.calls[osm.calls.length - 1]?.interactive
vi.mock('./OsmOutline', () => ({
  OsmOutline: (p: { interactive?: boolean; onPick?: (src: [number, number][][], deg: number) => void }) => {
    osm.calls.push({ interactive: p.interactive })
    return <button onClick={() => p.onPick?.([[[0, 0], [1, 0], [1, 1]]], 0)}>Umriss</button>
  },
  prefetchOutlines: () => {},
}))

// the auto-commit release talks through the global toast pill — recorded here so the tests can
// read its text and press its «Rückgängig» without mounting the app-level toast host
// …and the asks go through the same recorder: `answer` is what the operator presses, which for
// every test that does not care is «Abbrechen» — nothing destroyed, exactly as an unanswered
// dialog would leave it.
const ui = vi.hoisted(() => ({
  toasts: [] as { text: string; action?: { label: string; onClick: () => void } }[],
  confirms: [] as { title?: string; message?: string }[],
  answer: false as boolean | 'alt',
  /** `hold` keeps the next question open until the test calls `release(answer)` */
  hold: false,
  release: null as ((v: boolean | 'alt') => void) | null,
}))
vi.mock('../lib/ui', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../lib/ui')>()
  return {
    ...mod,
    toast: (text: string, opts?: { action?: { label: string; onClick: () => void } }) => { ui.toasts.push({ text, action: opts?.action }); return 1 },
    confirmDialog: (opts: { title?: string; message?: string }) => {
      ui.confirms.push(opts)
      if (ui.hold) return new Promise<boolean | 'alt'>((r) => { ui.release = r })
      return Promise.resolve(ui.answer)
    },
  }
})

// the plan renderer is pdf.js / tiles, neither of which jsdom has: stubbed down to what the
// board hears from it – the pages of a successful load (PdfViewport · onPages), one A3 page
vi.mock('./PdfViewport', () => ({
  PdfViewport: ({ onPages }: { onPages?: (pages: { page: number; widthPt: number; heightPt: number }[]) => void }) => {
    const told = useRef(false)
    useEffect(() => { if (!told.current) { told.current = true; onPages?.([{ page: 0, widthPt: 1191, heightPt: 842 }]) } })
    return null
  },
}))

import { Whiteboard } from './Whiteboard'

/** A press with the mouse unless the test names its pointer: a mouse press selects and drags at
 *  once, so these tests read the panels the old way. The touch press – pan unless selected or
 *  held still (GESTURES.1) – has its own block, «a finger on a plan object». */
const mouseDown = (el: Element | Window | Document, init: Parameters<typeof fireEvent.pointerDown>[1] = {}) =>
  fireEvent.pointerDown(el, { pointerType: 'mouse', isPrimary: true, ...init })
/** …and a whole tap: what selects an object that never drags (a Form, anything on a read-only
 *  board) – on release, as on the Lage */
const tapOn = (el: Element) => { mouseDown(el); fireEvent.pointerUp(el, { pointerType: 'mouse' }) }
import { replayEmits } from '../lib/replay.test-utils'
import { endingOf } from '../lib/drawingEdit'
import { beginZielPick, endZielPick } from '../lib/zielPick'
import { clearDraft, readDraft } from '../lib/draftKeep'
import { resetGeorefMode, startGeorefMode } from '../lib/georefMode'

class RO { observe() {} unobserve() {} disconnect() {} }

beforeAll(() => {
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= RO
  // jsdom implements no pointer capture; every drag handler on this surface claims it
  const el = Element.prototype as unknown as Record<string, unknown>
  el.setPointerCapture ??= () => {}
  el.releasePointerCapture ??= () => {}
  el.hasPointerCapture ??= () => false
  // jsdom has no matchMedia; pinned to «not a phone» (the rail is a side rail, not a bottom bar).
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})
afterEach(() => { cleanup(); osm.calls.length = 0; ui.confirms.length = 0; ui.answer = false; ui.hold = false; ui.release = null })

const umrisse: PlanDocument = {
  id: 'osm', code: 'Umrisse', title: 'Gebäudeumrisse', subtitle: '', imageUrl: '',
  orientation: 'landscape', osm: { center: [7.6, 47.5], radiusM: 250 },
}
const tafel: PlanDocument = {
  id: 'tafel', code: 'Tafel', title: 'Leeres Blatt', subtitle: '', imageUrl: '', orientation: 'landscape',
}
const sym: SymbolsApi = { ready: false, error: false, reload: () => {}, order: [], symbols: [], byName: {} }
/** Mehrfach shares the Auswahl rail slot (05.09.): a second tap on the already-armed Auswahl arms
 *  the marquee, and the button then wears its glyph and word — which is what makes the mode
 *  visible instead of hidden. Every test that needs a boxed group goes through this door. */
const armMehrfach = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Auswahl' }))
  expect(screen.getByRole('button', { name: 'Mehrfach' })).toBeTruthy()
}
// an annotation somebody drew on the Umrisse sheet BEFORE it became selection-only
const oldNote: BoardAnno = { id: 'a1', kind: 'text', x: 0.4, y: 0.4, floor: 0, text: 'Alte Notiz' }

const gebaeudeDoc: PlanDocument = {
  id: 'gebaeude', code: 'Gebäude', title: 'Gebäude', subtitle: '', imageUrl: '',
  orientation: 'portrait', icon: 'floors', floorStack: true,
}
const aBuilding: BuildingDoc = {
  ring: [[0, 0], [1, 0], [1, 1], [0, 1]], ringAspect: 1, floors: [0],
}

const renderBoard = (activeId: string, annos: BoardAnno[] = [], readOnly = false, building: BuildingDoc | null = null, objectAddress?: string, storeysComing = false) => {
  const onSelectBuilding = vi.fn()
  const onBuildingFace = vi.fn()
  // what the board would SAVE — the only way to read an edit that the DOM does not show
  const onChange = vi.fn()
  render(<Whiteboard
    plans={[umrisse, gebaeudeDoc, tafel]}
    activeId={activeId}
    annos={annos}
    onChange={onChange}
    building={building}
    storeysComing={storeysComing}
    onSelectBuilding={onSelectBuilding}
    onBuildingFace={onBuildingFace}
    onAddFloor={() => {}}
    onRemoveFloor={() => {}}
    readOnly={readOnly}
    slimTools
    sym={sym}
    onRecent={() => {}}
    log={() => {}}
    hist={{}}
    setHist={() => {}}
    focus={null}
    objectAddress={objectAddress}
  />)
  return { onSelectBuilding, onBuildingFace, onChange }
}

// «Umrisse» exists to pick the building that becomes the Gebäude view. A tool that could only
// annotate a live OSM backdrop is a tool that lies, so the whole drawing apparatus is gone here —
// deliberately NOT the Lage↔Plan parity the other plan surfaces keep.
describe('the Umrisse surface', () => {
  // Mehrfach is not in this list any more: it shares the Auswahl slot (05.09.) and only wears its
  // own word once armed, so it is checked through «Auswahl» below.
  const CREATE_TOOLS = ['Linie', 'Fläche', 'Notiz', 'Trupp']

  it('offers no tool at all — not even the read-only Auswahl · Messen rail', () => {
    renderBoard('osm')
    for (const label of [...CREATE_TOOLS, 'Auswahl', 'Mehrfach', 'Messen']) {
      expect(screen.queryByRole('button', { name: label })).toBeNull()
    }
  })

  it('keeps every tool on the Tafel — the rail is missing because of the SURFACE, not the build', () => {
    renderBoard('tafel')
    for (const label of [...CREATE_TOOLS, 'Auswahl']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy()
    }
    // …and Auswahl still carries Mehrfach as its second state
    armMehrfach()
  })

  it('still picks a building — the one interaction the sheet is for', () => {
    const { onSelectBuilding } = renderBoard('osm')
    expect(lastArmed()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Umriss' }))
    expect(onSelectBuilding).toHaveBeenCalled()
  })

  it('does not pick for a locked/viewer session — that pick would rewrite the Gebäude', () => {
    renderBoard('osm', [], true)
    expect(lastArmed()).toBe(false)
  })

  // 24.12.2026: «Übernehmen» in the first seconds put a bare outline in the place of the station's plan
  it('offers no outline while the storeys may still come up by themselves', () => {
    renderBoard('osm', [], false, null, undefined, true)
    expect(screen.queryByRole('button', { name: 'Umriss' })).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('Geschosse werden geladen …')
  })

  it('still renders what was drawn here before the rule — the board is a synced document', () => {
    renderBoard('osm', [oldNote])
    expect(screen.getByText('Alte Notiz')).toBeTruthy()
  })
})

// ── The ONE «Gebäude» tile ──────────────────────────────────────────────────────────────────
// The rail lists the outline picker and the floor stack as one entry that morphs, so the way
// from one face to the other is a chip in the bottom-left row — and it exists exactly where
// there is somewhere to go. A door onto nothing would be worse than no door.
describe('the door between the two faces of the Gebäude tile', () => {
  const OTHER = 'Anderes Gebäude wählen'
  const BACK = 'Zurück zum Gebäude'

  it('offers no way back while no building has been picked yet', () => {
    renderBoard('osm')
    expect(screen.queryByRole('button', { name: OTHER })).toBeNull()
    expect(screen.queryByRole('button', { name: BACK })).toBeNull()
  })

  // Since sweep 28.10.2026 (#8) the stack's chip is the Plan sheet's door (it carries the scale's
  // lamp); «anderes Gebäude wählen» is that sheet's top row
  const stackChip = () => screen.getByRole('button', { name: /Gebäude und Massstab/ })

  it('sends the floor stack to the picker, through the sheet\'s top row', () => {
    const { onBuildingFace } = renderBoard('gebaeude', [], false, aBuilding)
    fireEvent.click(stackChip())
    fireEvent.click(screen.getByRole('button', { name: /anderes Gebäude wählen/ }))
    expect(onBuildingFace).toHaveBeenCalledWith('pick')
  })

  // ⚠️ The stack drops the Objekt read-out (it would repeat this very pill), so on the Gebäude
  // this is the ONLY thing on screen answering «which building am I standing in» (owner, 18.09.2026).
  it('wears the building\'s own name on the stack', () => {
    renderBoard('gebaeude', [], false, aBuilding, 'Mühlemattstrasse 8')
    expect(stackChip().textContent).toContain('Mühlemattstrasse 8')
    expect(stackChip().textContent).not.toContain(OTHER)
  })

  // nothing to name ⇒ the plan's own word, rather than «Kein Objekt» about a building that is
  // plainly there – and never the verb: the chip opens a sheet, it does not walk to the picker
  it('falls back to «Gebäude» when no object is bound', () => {
    renderBoard('gebaeude', [], false, aBuilding)
    expect(stackChip().textContent).toBe('Gebäude')
  })

  it('sends the picker back to the stack it already has', () => {
    const { onBuildingFace } = renderBoard('osm', [], false, aBuilding)
    fireEvent.click(screen.getByRole('button', { name: BACK }))
    expect(onBuildingFace).toHaveBeenCalledWith('stack')
  })

  // ⚠️ Reversed 25.09.2026 (3am test): the picker is NOT interactive for a locked session, so
  // «Anderes Gebäude wählen» led an `el` to outlines it could not tap and no «Übernehmen».
  // Locked, the sheet still reads the building and its scale – with no way to the picker.
  it('is no door for a locked session: the name stays as a read-out, the verb goes', () => {
    renderBoard('gebaeude', [], true, aBuilding, 'Mühlemattstrasse 8')
    fireEvent.click(stackChip())
    expect(screen.getByText('Mühlemattstrasse 8', { selector: '.list-row-title' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /anderes Gebäude wählen/i })).toBeNull()
  })

  it('…and with no name to read, a locked stack still reads «Gebäude» and its scale – no door', () => {
    renderBoard('gebaeude', [], true, aBuilding)
    expect(stackChip().textContent).toBe('Gebäude')
    expect(screen.queryByRole('button', { name: OTHER })).toBeNull()
  })

  it('the picker face keeps its way OUT for a locked session', () => {
    renderBoard('osm', [], true, aBuilding)
    expect(screen.getByRole('button', { name: BACK })).toBeTruthy()
  })
})

// ── Lage↔Plan parity: the halves that were map-only ─────────────────────────────────────────
// The rule is one rule: a Leitung, a Trupp and a Symbol behave the same whether you are looking
// at the Karte or at Modul 1. What follows guards the two places where the plan used to differ
// in KIND — not in styling — because a difference in kind is what makes an operator hesitate.

const TRUPPS: Trupp[] = [
  { id: 't1', name: 'Trupp 1', status: 'aktiv', members: [], pressure: 300, readings: [], startedAt: '' } as unknown as Trupp,
  { id: 't2', name: 'Trupp 2', status: 'raus', members: [], pressure: 300, readings: [], startedAt: '' } as unknown as Trupp,
]

const renderPlan = (annos: BoardAnno[], extra: Partial<React.ComponentProps<typeof Whiteboard>> = {}) => {
  const onChange = vi.fn()
  const board = (list: BoardAnno[]) => <Whiteboard
    plans={[tafel]} activeId="tafel" annos={list} onChange={onChange}
    building={null} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
    sym={sym} onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={null}
    {...extra}
  />
  const utils = render(board(annos))
  /** the board as another device's merge leaves it: same props, new annos */
  const remoteWrite = (list: BoardAnno[]) => utils.rerender(board(list))
  return { ...utils, onChange, remoteWrite }
}

/** A stamp no clock can show: a test that expects a move to re-stamp the chip compares against it,
 *  and a real time of day would equal the app's fresh stamp for one minute every day. */
const STAMP = '99:99'
const chip: BoardAnno = { id: 'c1', kind: 'resource', x: 0.5, y: 0.5, floor: 0, text: 'Trupp 1', t: STAMP }
const line: BoardAnno = { id: 'l1', kind: 'draw', pts: [[0.2, 0.2, 0], [0.8, 0.8, 0]], floor: 0 }
// the fat transparent hit surface WbInkLayer lays over each stroke — the only way to tap ink
const hitShape = (c: HTMLElement) => c.querySelector('.wb-ink-svg polyline[style], .wb-ink-svg polygon[style]')!
/** …and a Leitung's way to its editor: the tap lights it, «Bearbeiten» opens it (lib/followLine) */
const openHose = (c: HTMLElement) => { tapOn(hitShape(c)); fireEvent.click(screen.getByRole('button', { name: appConfig.copy.edit })) }

// «Follow one hose» (lib/followLine): the Plan's half – the Karte's is in IncidentWorkspace.harness.surfaces
describe('a tap on a Leitung of the plan', () => {
  const hose: BoardAnno = { ...line, lineNo: 1 }
  const editor = () => screen.queryAllByText(appConfig.copy.drawingEditor.lineNo)

  it('lights it and names it; «Bearbeiten» opens its editor', () => {
    const { container, onChange } = renderPlan([hose])
    tapOn(hitShape(container))
    expect(container.querySelector('.wb-follow')).not.toBeNull()
    expect(screen.getByText('Leitung 1')).toBeTruthy()
    expect(editor()).toHaveLength(0)
    fireEvent.keyDown(window, { key: 'Delete' }) // followed is not selected
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.edit }))
    expect(editor().length).toBeGreaterThan(0)
    expect(container.querySelector('.wb-follow')).toBeNull()
  })

  it('a Leitung that went takes its light with it: back again, it is plain', () => {
    const { container, remoteWrite } = renderPlan([hose])
    tapOn(hitShape(container))
    remoteWrite([])
    remoteWrite([hose])
    expect(hitShape(container)).not.toBeNull()
    expect(container.querySelector('.wb-follow')).toBeNull()
  })

  it('a bare stroke opens its editor at once', () => {
    const { container } = renderPlan([line])
    tapOn(hitShape(container))
    expect(container.querySelector('.wb-follow')).toBeNull()
    expect(editor().length).toBeGreaterThan(0)
  })
})

/* ── the chip's ONE trash (18.09.2026) ──────────────────────────────────────────────────────
 * A marker carrying a Spur asks which of the two goes; the rows that destroy the record confirm
 * first, and «Marker und Spur löschen» arms the incident's ghosting so nothing is left standing
 * (components/TwinTeamPill · lib/truppTrails).
 */
describe('the plan chip’s trash', () => {
  const W = appConfig.copy.whiteboard
  const walked: BoardAnno = {
    ...chip,
    trail: [{ x: 0.1, y: 0.1, floor: 0, t: '03:10' }, { x: 0.2, y: 0.2, floor: 0, t: '03:11' }],
  }
  const openTrash = () => {
    mouseDown(screen.getByText('Trupp 1'))
    // the delete rows are the last rows of the bar's «Mehr» (rare-user round 2, M12)
    fireEvent.click(screen.getByRole('button', { name: W.barMore }))
  }

  it('takes the chip off the sheet without asking — its Spur stays behind as a ghost', () => {
    const onTrailDrop = vi.fn()
    const { onChange } = renderPlan([walked], { onTrailDrop })
    openTrash()
    fireEvent.click(screen.getByRole('menuitem', { name: W.removeMarker }))
    expect(onChange).toHaveBeenCalledWith([])
    expect(ui.confirms).toEqual([])           // the marker is not the record
    expect(onTrailDrop).not.toHaveBeenCalled() // …so the ghosting is left to do its work
  })

  // the delete rule (13.11.2026, lib/removal): no ask, no toast (owner pick 28) — the chip's ONE
  // removal step brings it back with its trail
  it('«Marker und Spur entfernen» arms the ghosting and removes the chip, without a toast', () => {
    const onTrailDrop = vi.fn()
    const { onChange } = renderPlan([walked], { onTrailDrop })
    openTrash()
    fireEvent.click(screen.getByRole('menuitem', { name: W.removeMarkerTrail }))
    expect(ui.confirms).toEqual([])
    expect(onTrailDrop).toHaveBeenCalledWith('c1', true)
    expect(onChange).toHaveBeenCalledWith([])
    expect(ui.toasts).toEqual([])
  })

  it('«Spur entfernen» empties the trail at once and leaves the chip standing', () => {
    const { onChange } = renderPlan([walked])
    openTrash()
    fireEvent.click(screen.getByRole('menuitem', { name: W.clearTrail }))
    expect(ui.confirms).toEqual([])
    expect(onChange).toHaveBeenCalledWith([{ ...walked, trail: [] }])
  })
})

describe('the plan chip’s «Atemschutz-Trupp» menu (the map marker’s twin)', () => {
  const A = appConfig.copy.atemschutz

  it('joins a chip to a Trupp from the picture, not only from the AT card', () => {
    const onTeamTrupp = vi.fn()
    renderPlan([chip], { trupps: TRUPPS, onTeamTrupp })
    mouseDown(screen.getByText('Trupp 1'))
    fireEvent.click(screen.getByRole('button', { name: A.markerLabel }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Trupp 1' }))
    expect(onTeamTrupp).toHaveBeenCalledWith('c1', 't1')
  })

  // «Kein Trupp» exists only on a marker that hangs on a hose (15.09.): a chip on nothing switches
  // or creates its crew here, and leaves the picture through the trash can
  it('offers no «Kein Trupp» on a chip that hangs on no hose', () => {
    renderPlan([{ ...chip, truppId: 't1' }], { trupps: TRUPPS, onTeamTrupp: vi.fn() })
    mouseDown(screen.getByText('Trupp 1'))
    fireEvent.click(screen.getByRole('button', { name: A.markerLabel }))
    expect(screen.queryByRole('menuitem', { name: A.markerNone })).toBeNull()
  })

  // …the record of who WAS, not somebody to send: an out Trupp shows only where it is the one
  // standing here. Same filter as the map marker's menu.
  it('does not offer a Trupp that is already out', () => {
    renderPlan([chip], { trupps: TRUPPS, onTeamTrupp: vi.fn() })
    mouseDown(screen.getByText('Trupp 1'))
    fireEvent.click(screen.getByRole('button', { name: A.markerLabel }))
    expect(screen.queryByRole('menuitem', { name: 'Trupp 2' })).toBeNull()
  })

  it('has no menu at all where the join is not on offer (locked / no Atemschutz board)', () => {
    renderPlan([chip], { trupps: TRUPPS })
    mouseDown(screen.getByText('Trupp 1'))
    expect(screen.queryByRole('button', { name: A.markerLabel })).toBeNull()
  })

  // a bound chip's name is the TRUPP's, written on the Atemschutz board — renaming it here would
  // fork the two apart, which is exactly why the map marker drops its pen too
  it('drops the rename pen once the chip belongs to a Trupp', () => {
    renderPlan([{ ...chip, truppId: 't1' }], { trupps: TRUPPS, onTeamTrupp: vi.fn() })
    mouseDown(screen.getByText('Trupp 1'))
    expect(screen.queryByRole('button', { name: appConfig.copy.edit })).toBeNull()
  })
})

describe('a locked line on the plan (BoardAnno.locked — the twin of Drawing.locked)', () => {
  const D = appConfig.copy.drawingEditor

  it('opens its editor when it is NOT locked', () => {
    const { container } = renderPlan([line])
    mouseDown(hitShape(container))
    // …twice: the editor pins its action row at the sheet bottom AND inside the scrolling body
    // for phones, and CSS shows exactly one of them (DrawEditor · actions)
    expect(screen.getAllByRole('button', { name: new RegExp(D.lock) }).length).toBeGreaterThan(0)
  })

  // (the «beside Ebenen» case is gone with the Plan's Ebenen button, 15.09.2026 — the detail
  //  slot is the plan's alone now; see Whiteboard · editorSlotFree)
  it('is tap-through once locked — no selection, no editor, no drag', () => {
    const { container, onChange } = renderPlan([{ ...line, locked: true }])
    mouseDown(hitShape(container))
    fireEvent.pointerMove(hitShape(container), { clientX: 400, clientY: 400 })
    expect(screen.queryAllByRole('button', { name: new RegExp(D.lock) })).toHaveLength(0)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('carries the unlock chip — its only tap target — and nothing else does', () => {
    const { container } = renderPlan([{ ...line, locked: true }])
    expect(container.querySelector('.wb-lock-anchor')).toBeTruthy()
    cleanup()
    const plain = renderPlan([line])
    expect(plain.container.querySelector('.wb-lock-anchor')).toBeNull()
  })

  // the clock is nodeHold's, not a number of this chip's own — «Entsperren» shares the one hold
  // every node handle uses, so the test asserts against that constant rather than pinning a
  // duplicate of it here (the drift the shared hook exists to prevent).
  it('unlocks on a short HOLD, never on a stray tap', () => {
    vi.useFakeTimers()
    const { onChange } = renderPlan([{ ...line, locked: true }])
    const held = screen.getByRole('button', { name: D.unlockHold })
    mouseDown(held)
    fireEvent.pointerUp(held) // a tap: the hold is cancelled, nothing changes
    vi.advanceTimersByTime(NODE_HOLD_FIRE_MS * 2)
    expect(onChange).not.toHaveBeenCalled()
    mouseDown(held)
    // still short of the fire time: the ring is filling, but nothing has happened yet
    vi.advanceTimersByTime(NODE_HOLD_FIRE_MS - 50)
    expect(onChange).not.toHaveBeenCalled()
    vi.advanceTimersByTime(100)
    expect(onChange).toHaveBeenCalled()
    expect(onChange.mock.calls[0][0][0].locked).toBeUndefined()
    vi.useRealTimers()
  })

  // movement is what separates «ich will das aufmachen» from «ich wollte etwas anderes treffen».
  // The ring is asserted BEFORE the move on purpose: without it this test would also pass if the
  // hold had never armed at all, which is exactly the bug it is supposed to catch.
  it('abandons the unlock when the finger slides off the chip', () => {
    vi.useFakeTimers()
    const { container, onChange } = renderPlan([{ ...line, locked: true }])
    const held = screen.getByRole('button', { name: D.unlockHold })
    mouseDown(held, { clientX: 0, clientY: 0 })
    act(() => { vi.advanceTimersByTime(NODE_HOLD_ARM_MS + 50) })
    expect(container.querySelector('.node-del.tone-unlock')).toBeTruthy()
    act(() => { fireEvent.pointerMove(window, { clientX: 0, clientY: NODE_HOLD_MOVE_PX + 6 }) })
    expect(container.querySelector('.node-del.tone-unlock')).toBeNull()
    act(() => { vi.advanceTimersByTime(NODE_HOLD_FIRE_MS * 2) })
    expect(onChange).not.toHaveBeenCalled()
    vi.useRealTimers()
  })
})

// sweep 28.10.2026, round 4 (owner: «I don't see the option to change the line type to wall and
// back in the map view, only in the building view»): «Art: Linie | Wand» on a FLAT sheet too
describe('«Art: Linie | Wand» on a flat plan', () => {
  const D = appConfig.copy.drawingEditor
  const art = () => within(screen.getAllByRole('group', { name: D.kind })[0])

  it('switches a drawn line to a Wand and back – one save each, the Wand look on it', () => {
    const { container, onChange, remoteWrite } = renderPlan([line])
    mouseDown(hitShape(container))
    fireEvent.click(art().getByRole('button', { name: new RegExp(`^${D.kindWand}`) }))
    expect(onChange).toHaveBeenCalledTimes(1)
    const wand = onChange.mock.calls[0][0][0] as BoardAnno
    expect(wand).toMatchObject({ role: 'wand', color: appConfig.drawing.colors[4], width: 2, pts: line.pts })
    remoteWrite([wand])
    fireEvent.click(art().getByRole('button', { name: D.kindLine }))
    expect(onChange.mock.calls[1][0][0]).toMatchObject({ role: undefined, color: appConfig.drawing.defaultColor, width: 5 })
  })

  it('offers «Wand» disabled, with the reason, while a Trupp is on the line', () => {
    const trupp = { id: 't1', name: 'Trupp 1', status: 'aktiv', entryPressureBar: 300, entryTime: '', lastContactTime: '', lineId: 'l1' } satisfies Trupp
    const { container } = renderPlan([line], { trupps: [trupp] })
    mouseDown(hitShape(container))
    expect((art().getByRole('button', { name: new RegExp(`^${D.kindWand}`) }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getAllByText(D.kindWandBlocked).length).toBeGreaterThan(0)
  })
})

// ── The 29.08. Plan decisions ───────────────────────────────────────────────────────────────
// Messen left the rail (deliberate Lage↔Plan divergence), the floating delete orbs left the
// canvas (the detail panel is the one delete), a note opens on TAP like a symbol, the Punkte
// draft carries real vertex handles, and tap-away releases a draft instead of eating it.
// Plan round 3, 29.08.
describe('the Plan rail and its drafts', () => {
  const T = appConfig.copy.toolDock
  const W = appConfig.copy.whiteboard
  // toNorm and the handle layout need a real board rect, which jsdom never lays out.
  // ⚠️ The toast log is cleared BEFORE each test, not after: afterEach hooks run LIFO, so the
  // file-level cleanup() unmounts the previous board AFTER an afterEach here — and an unmount
  // with a live draft commits and toasts (leaving the document: nobody is left to ask), which
  // would leak into the next test.
  beforeEach(() => {
    ui.toasts.length = 0
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect)
  })
  afterEach(() => { vi.restoreAllMocks() })

  const ink = (c: HTMLElement) => c.querySelector('.wb-ink')!
  const tapAt = (el: Element, x: number, y: number) => {
    mouseDown(el, { clientX: x, clientY: y, pointerId: 1 })
    fireEvent.pointerUp(el, { clientX: x, clientY: y, pointerId: 1 })
  }
  // three area taps, far enough apart that none reads as the double-tap finish
  const drawAreaDraft = (c: HTMLElement) => {
    fireEvent.click(screen.getByRole('button', { name: 'Fläche' }))
    tapAt(ink(c), 100, 100); tapAt(ink(c), 300, 100); tapAt(ink(c), 200, 300)
  }

  // Messen left the Plan rail on 29.08. and came BACK on 02.09. (field feedback: the quick
  // «wie weit?» glance kept reaching for it) — see usePlanMeasure's header.
  it('offers the Messen tool on the Plan again (02.09.)', () => {
    renderPlan([])
    expect(screen.getByRole('button', { name: 'Linie' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Messen' })).toBeTruthy()
  })

  // 08.10.: the Messen nodes are <button>s labelled «Gedrückt halten zum Löschen», and without
  // `data-holdaction` the app-wide hold-tooltip popped that label mid-ring and ate the release
  it('keeps the hold-tooltip off the Messen nodes — holding one IS the delete', () => {
    const { container } = renderPlan([], { planScale: { tafel: { mPerU: 100, refM: 10, ar: 1.414 } } })
    fireEvent.click(screen.getByRole('button', { name: 'Messen' }))
    tapAt(ink(container), 100, 100); tapAt(ink(container), 300, 100)
    const nodes = container.querySelectorAll('.measure-handle')
    expect(nodes).toHaveLength(2)
    for (const n of nodes) expect(n.hasAttribute('data-holdaction')).toBe(true)
  })

  it('keeps the slim read-only rail: Auswahl + Messen', () => {
    renderPlan([], { readOnly: true, slimTools: true })
    expect(screen.getByRole('button', { name: 'Auswahl' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Messen' })).toBeTruthy()
  })

  it('gives the in-progress Punkte draft real vertex grips and «+» inserts', () => {
    const { container } = renderPlan([])
    drawAreaDraft(container)
    expect(screen.getAllByRole('button', { name: W.dragVertex })).toHaveLength(3)
    // 2 open segments + the closing edge of the ring
    const inserts = screen.getAllByRole('button', { name: W.insertVertex })
    expect(inserts).toHaveLength(3)
    // pressing a «+» splices a node right there (and hands the same press its drag)
    mouseDown(inserts[0], { clientX: 200, clientY: 100, pointerId: 2 })
    expect(screen.getAllByRole('button', { name: W.dragVertex })).toHaveLength(4)
  })

  // sweep E.2: «Leeres Blatt – mit Linie … beschriften» sat under the first line being laid
  it('takes the empty-sheet hint away as soon as a draft is on the sheet', () => {
    const { container } = renderPlan([])
    expect(screen.getByText(W.blankHint)).toBeTruthy()
    drawAreaDraft(container)
    expect(screen.queryByText(W.blankHint)).toBeNull()
  })

  // 27.10.2026 (owner): leaving an open drawing asks «Speichern · Verwerfen · Weiterzeichnen»,
  // replacing the A6 auto-commit with its «Rückgängig» toast
  const answered = async (v: boolean | 'alt', leave: () => void) => {
    ui.answer = v
    leave()
    await act(async () => { await Promise.resolve() })
  }

  it('asks when an open drawing is left — «Speichern» commits it, one anno, no selection', async () => {
    const { container, onChange } = renderPlan([])
    drawAreaDraft(container)
    await answered(true, () => fireEvent.click(screen.getByRole('button', { name: 'Auswahl' })))
    expect(ui.confirms[0].title).toBe(fillTemplate(T.openTitle, { name: appConfig.copy.drawingEditor.area }))
    const committed = onChange.mock.calls[0][0]
    expect(committed).toHaveLength(1)
    expect(committed[0].kind).toBe('area')
    expect(committed[0].pts).toHaveLength(3)
    expect(screen.queryByRole('button', { name: W.dragVertex })).toBeNull()
  })

  it('«Speichern» answered after a remote write keeps that write – it saves onto the board as it is now', async () => {
    ui.hold = true
    const { container, onChange, remoteWrite } = renderPlan([])
    drawAreaDraft(container)
    fireEvent.click(screen.getByRole('button', { name: 'Auswahl' }))
    remoteWrite([line]) // another device's Linie lands while the question is open
    await act(async () => { ui.release!(true); await Promise.resolve() })
    const committed = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardAnno[]
    expect(committed.map((a) => a.kind).sort()).toEqual(['area', 'draw'])
  })

  it.each([[true, 'Speichern'], [false, 'Weiterzeichnen']] as const)('answered after another building came up in the slot, it goes to the sheet it was drawn on (%s: %s)', async (picked, _label) => {
    ui.hold = true
    const castle = { ...tafel, georefKey: 'object:castle:plan:modul2' }, school = { ...tafel, georefKey: 'object:school:plan:modul2' }
    const onSchool = vi.fn()
    const { container, onChange, rerender } = renderPlan([line], { plans: [castle], activeId: castle.id })
    drawAreaDraft(container)
    fireEvent.click(screen.getByRole('button', { name: 'Auswahl' }))
    rerender(<Whiteboard
      plans={[school]} activeId={school.id} annos={[]} onChange={onSchool}
      building={null} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
      sym={sym} onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={null}
    />)
    await act(async () => { ui.release!(picked); await Promise.resolve() })
    expect(onSchool).not.toHaveBeenCalled()
    expect((onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardAnno[]).map((a) => a.kind)).toEqual(['draw', 'area'])
    expect(ui.toasts).toHaveLength(1)
  })

  it('a Gebäude that shows another building’s stack is another sheet: the open drawing stays with the old one', () => {
    const stackOf = (objectId: string) => ({ ring: [], ringAspect: 1, floors: [0], pack: { aspect: 1, bindingId: `object:${objectId}:plan:modul6` } })
    const onSchool = vi.fn()
    const { container, onChange, rerender } = renderPlan([], { plans: [gebaeudeDoc], activeId: 'gebaeude', building: stackOf('castle') })
    drawAreaDraft(container)
    rerender(<Whiteboard
      plans={[gebaeudeDoc]} activeId="gebaeude" annos={[]} onChange={onSchool}
      building={stackOf('school')} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
      sym={sym} onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={null}
    />)
    expect(onSchool).not.toHaveBeenCalled()
    expect((onChange.mock.calls[0][0] as BoardAnno[]).map((a) => a.kind)).toEqual(['area'])
  })

  it('another footprint picked on another device ends the open drawing – also of the same outline, one house further', () => {
    const house = (lng: number): BuildingDoc => ({ ...aBuilding, src: [aBuilding.ring], geo: { origin: [lng, 47.5], spanM: 20 } })
    const onNext = vi.fn()
    const { container, onChange, rerender } = renderPlan([], { plans: [gebaeudeDoc], activeId: 'gebaeude', building: house(7.5), sheetOpen: () => false })
    drawAreaDraft(container)
    rerender(<Whiteboard
      plans={[gebaeudeDoc]} activeId="gebaeude" annos={[]} onChange={onNext}
      building={house(7.6)} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
      sym={sym} onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={null}
    />)
    expect(ui.toasts.map((t) => t.text)).toEqual([T.draftDiscarded])
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(onChange).not.toHaveBeenCalled()
    expect(onNext).not.toHaveBeenCalled()
  })

  it('«Speichern» on a Gebäude another device replaced meanwhile writes nothing and says so', async () => {
    ui.hold = true
    let open = true
    const log = vi.fn()
    const { container, onChange } = renderPlan([], { sheetOpen: () => open, log })
    drawAreaDraft(container)
    fireEvent.click(screen.getByRole('button', { name: 'Auswahl' }))
    open = false
    await act(async () => { ui.release!(true); await Promise.resolve() })
    expect(onChange).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
    expect(ui.toasts.map((t) => t.text)).toEqual([T.draftDiscarded])
  })

  it('«Weiterzeichnen» hands the drawing back under its re-armed tool; «Verwerfen» drops it', async () => {
    const { container, onChange } = renderPlan([])
    drawAreaDraft(container)
    await answered(false, () => fireEvent.click(screen.getByRole('button', { name: 'Auswahl' })))
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getAllByRole('button', { name: W.dragVertex })).toHaveLength(3)
    await answered('alt', () => fireEvent.click(screen.getByRole('button', { name: 'Auswahl' })))
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: W.dragVertex })).toBeNull()
  })

  it('drops a fragment silently — nothing to ask about, nothing committed', () => {
    const { container, onChange } = renderPlan([])
    fireEvent.click(screen.getByRole('button', { name: 'Fläche' }))
    tapAt(ink(container), 100, 100); tapAt(ink(container), 300, 100) // a 2-point Fläche is nothing yet
    fireEvent.click(screen.getByRole('button', { name: 'Auswahl' }))
    expect(onChange).not.toHaveBeenCalled()
    expect(ui.confirms).toHaveLength(0)
    expect(ui.toasts).toHaveLength(0)
  })

  // CodeRabbit on #514 (28.10.2026): the sheet switch's release ran after the NEW sheet's writer
  // was installed (a layout effect), so the open drawing landed on the sheet switched TO
  it('a sheet switch commits the open drawing onto the sheet it was drawn on', () => {
    const other: PlanDocument = { ...tafel, id: 'tafel2', title: 'Zweites Blatt' }
    const onOld = vi.fn(), onNew = vi.fn()
    const board = (activeId: string, onChange: typeof onOld) => <Whiteboard
      plans={[tafel, other]} activeId={activeId} annos={[]} onChange={onChange}
      building={null} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
      sym={sym} onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={null} />
    const { container, rerender } = render(board('tafel', onOld))
    drawAreaDraft(container)
    rerender(board('tafel2', onNew))
    expect(onNew).not.toHaveBeenCalled()
    expect(onOld.mock.calls[onOld.mock.calls.length - 1]?.[0].map((a: BoardAnno) => a.kind)).toEqual(['area'])
  })

  // Sol review r2 (base had it too): on the selection-only Umrisse the tool reads `pan` in the very
  // render of the switch, so the tool-change release ran on the draft the document cleanup had just
  // saved – and asked, offering to save it a second time, onto Umrisse
  it('a switch to the Umrisse saves the open drawing once, on its own sheet, and asks nothing', async () => {
    const onOld = vi.fn(), onNew = vi.fn()
    const board = (activeId: string, onChange: typeof onOld) => <Whiteboard
      plans={[tafel, umrisse]} activeId={activeId} annos={[]} onChange={onChange}
      building={null} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
      sym={sym} onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={null} />
    const { container, rerender } = render(board('tafel', onOld))
    drawAreaDraft(container)
    rerender(board('osm', onNew))
    await act(async () => {})
    expect(ui.confirms).toHaveLength(0)
    expect(onNew).not.toHaveBeenCalled()
    expect(onOld.mock.calls[onOld.mock.calls.length - 1]?.[0].map((a: BoardAnno) => a.kind)).toEqual(['area'])
  })

  // UX sweep 29.11.2026 #14: Modul 1 → Modul 2 kept a Notiz / Linie / Trupp armed, so the next tap
  // to look placed one on the other sheet; a sheet switch now puts every tool down, as a surface
  // switch always did – after the open drawing settled on its own sheet (the case above)
  it('a sheet switch puts the armed tool down', () => {
    const other: PlanDocument = { ...tafel, id: 'tafel2', title: 'Zweites Blatt' }
    const board = (activeId: string) => <Whiteboard
      plans={[tafel, other]} activeId={activeId} annos={[]} onChange={() => {}}
      building={null} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
      sym={sym} onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={null} />
    for (const tool of ['Notiz', 'Linie', 'Trupp']) {
      const { container, rerender, unmount } = render(board('tafel'))
      fireEvent.click(screen.getByRole('button', { name: tool }))
      expect(container.querySelector('.wb-ink'), `${tool} armed`).not.toBeNull()
      rerender(board('tafel2'))
      expect(container.querySelector('.wb-ink'), `${tool} put down`).toBeNull()
      unmount()
    }
  })

  // lead's Sol check of #891: another Einsatzobjekt's Modul 1 keeps the slot id – the tool stayed
  // armed over the new drawing
  it('a switch to another object\'s sheet in the same slot puts the armed tool down too', () => {
    const board = (georefKey: string, imageUrl = tafel.imageUrl) => <Whiteboard
      plans={[{ ...tafel, georefKey, imageUrl }]} activeId="tafel" annos={[]} onChange={() => {}}
      building={null} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
      sym={sym} onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={null} />
    const { container, rerender } = render(board('object:A:plan:tafel'))
    fireEvent.click(screen.getByRole('button', { name: 'Notiz' }))
    expect(container.querySelector('.wb-ink')).not.toBeNull()
    // …but the incident's binding arriving for the SAME sheet is no switch (Sol re-check)
    rerender(board('incident:e1:object:A:plan:tafel'))
    expect(container.querySelector('.wb-ink')).not.toBeNull()
    rerender(board('object:B:plan:tafel'))
    expect(container.querySelector('.wb-ink')).toBeNull()
  })

  // lead's check of #891: the binding arriving can pin ANOTHER PDF revision than the one on
  // screen – same sheet key, another drawing: the armed tool must not carry over
  it('a binding that pins another PDF revision of the same sheet puts the armed tool down', () => {
    const board = (georefKey: string, imageUrl: string) => <Whiteboard
      plans={[{ ...tafel, georefKey, imageUrl }]} activeId="tafel" annos={[]} onChange={() => {}}
      building={null} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
      sym={sym} onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={null} />
    const { container, rerender } = render(board('object:A:plan:tafel', '/plans/a-v1.pdf'))
    fireEvent.click(screen.getByRole('button', { name: 'Notiz' }))
    expect(container.querySelector('.wb-ink')).not.toBeNull()
    rerender(board('incident:e1:object:A:plan:tafel', '/plans/a-v2.pdf'))
    expect(container.querySelector('.wb-ink')).toBeNull()
  })

  // State audit 22.12.2026: a Notiz armed on the Plan stayed armed under the Wiedergabe. Its dock
  // was gone, the capture layer was not: a tap wrote a Verlauf row for an object that does not
  // exist and laid an undo step holding the RECORDED sheet – the next ↶ put that over the live one.
  describe('a lock while something is in the hand', () => {
    /** the board, re-rendered with the lock (`locked`) or only parked (`readOnly` alone) */
    const lockable = () => {
      const spies = { onChange: vi.fn(), log: vi.fn(), emit: vi.fn(), setHist: vi.fn(), onCheckpoint: vi.fn() }
      const other: PlanDocument = { ...tafel, id: 'tafel2', title: 'Zweites Blatt' }
      const board = (p: { locked?: boolean; readOnly?: boolean; annos?: BoardAnno[]; activeId?: string } = {}) => <Whiteboard
        plans={[tafel, other]} activeId={p.activeId ?? 'tafel'} annos={p.annos ?? []} readOnly={p.locked || p.readOnly} locked={p.locked} slimTools={!p.locked}
        building={null} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
        sym={sym} onRecent={() => {}} hist={{}} focus={null} planScale={{ tafel: { mPerU: 100, refM: 10, ar: 1.414 } }} {...spies} />
      const { container, rerender } = render(board())
      return { container, ...spies, show: (p?: Parameters<typeof board>[0]) => rerender(board(p)) }
    }

    it.each(['Notiz', 'Linie', 'Fläche', 'Trupp'])('puts «%s» down, and it is not back after the lock', (tool) => {
      const b = lockable()
      fireEvent.click(screen.getByRole('button', { name: tool }))
      expect(ink(b.container)).not.toBeNull()
      b.show({ locked: true, annos: [line] }) // the Wiedergabe: another sheet than the live one
      expect(ink(b.container)).toBeNull()
      tapAt(b.container.querySelector('.wb-canvas')!, 200, 200)
      for (const wrote of [b.onChange, b.log, b.emit, b.setHist, b.onCheckpoint]) expect(wrote).not.toHaveBeenCalled()
      b.show()
      expect(ink(b.container)).toBeNull()
    })

    it('drops an open drawing and says so – nobody is asked what could not be saved', () => {
      const b = lockable()
      drawAreaDraft(b.container)
      b.show({ locked: true })
      expect(ui.confirms).toHaveLength(0)
      expect(ui.toasts.map((t) => t.text)).toEqual([T.draftDiscarded])
      expect(b.onChange).not.toHaveBeenCalled()
      expect(screen.queryByRole('button', { name: W.dragVertex })).toBeNull()
    })

    it('drops it too when the lock takes the sheet away in the same step', () => {
      const b = lockable()
      drawAreaDraft(b.container)
      b.show({ locked: true, activeId: 'tafel2' }) // the Wiedergabe has no page for this photo yet
      expect(ui.toasts.map((t) => t.text)).toEqual([T.draftDiscarded])
      for (const wrote of [b.onChange, b.log, b.emit, b.setHist, b.onCheckpoint]) expect(wrote).not.toHaveBeenCalled()
    })

    it.each([[true, 'Speichern'], [false, 'Weiterzeichnen']] as const)('…and when it came while «noch offen» was asked (%s: %s)', async (picked, _label) => {
      ui.hold = true
      const b = lockable()
      drawAreaDraft(b.container)
      fireEvent.click(screen.getByRole('button', { name: 'Auswahl' }))
      b.show({ locked: true })
      await act(async () => { ui.release!(picked); await Promise.resolve() })
      expect(ui.toasts.map((t) => t.text)).toEqual([T.draftDiscarded])
      for (const wrote of [b.onChange, b.log, b.emit, b.setHist, b.onCheckpoint]) expect(wrote).not.toHaveBeenCalled()
      expect(ink(b.container)).toBeNull()
    })

    it('a plan that is only parked takes no taps, and gives the drawing back', () => {
      const b = lockable()
      drawAreaDraft(b.container)
      b.show({ readOnly: true }) // the phone's Verlauf sheet over the plan
      expect(ink(b.container)).toBeNull()
      b.show()
      expect(ink(b.container)).not.toBeNull()
      expect(screen.getAllByRole('button', { name: W.dragVertex })).toHaveLength(3)
      expect(ui.confirms).toHaveLength(0)
    })

    it('forgets the finger that was on the sheet: the next one places again, it is not a pinch', () => {
      const b = lockable()
      fireEvent.click(screen.getByRole('button', { name: 'Notiz' }))
      fireEvent.pointerDown(ink(b.container)!, { pointerId: 1, pointerType: 'touch', clientX: 200, clientY: 200 })
      b.show({ locked: true }) // its release lands on the sheet, not on the layer
      b.show()
      fireEvent.click(screen.getByRole('button', { name: 'Notiz' }))
      for (const type of ['pointerDown', 'pointerUp'] as const)
        fireEvent[type](ink(b.container)!, { pointerId: 2, pointerType: 'touch', clientX: 300, clientY: 200 })
      expect(b.onChange).toHaveBeenCalledTimes(1)
    })

    it('leaves Messen in the hand: it writes nothing', () => {
      const b = lockable()
      fireEvent.click(screen.getByRole('button', { name: 'Messen' }))
      b.show({ locked: true })
      expect(ink(b.container)).not.toBeNull()
    })
  })

  it('Escape is a leave like any other — it asks too', async () => {
    const { container, onChange } = renderPlan([])
    drawAreaDraft(container)
    await answered('alt', () => fireEvent.keyDown(window, { key: 'Escape' }))
    expect(ui.confirms).toHaveLength(1)
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: W.dragVertex })).toBeNull()
  })

  // 23.12.2026: `Trupp.planId` names the module, which every building fills – on the school's Modul 1
  // a Trupp whose chip stands on the castle's was greyed out as «already here»
  it('the Trupp tool greys out a Trupp only where its chip stands, not on another building’s sheet of that module', () => {
    const at = TRUPPS.map((t) => ({ ...t, planId: 'modul1', annoId: t.id === 't1' ? 'c1' : 'elsewhere' }) as Trupp)
    const { container } = renderPlan([chip], { plans: [{ ...tafel, id: 'modul1' }], activeId: 'modul1', trupps: at })
    fireEvent.click(screen.getAllByRole('button', { name: 'Trupp' })[0])
    tapAt(ink(container), 100, 100)
    const option = (name: string) => screen.getByText(name, { selector: '.wb-trupp-opt b' }).closest('button')!
    expect([option('Trupp 1').disabled, option('Trupp 2').disabled]).toEqual([true, false])
  })

  it('shows no floating ✕ on a selected symbol — Löschen lives in its panel', () => {
    const { container } = renderPlan([{ id: 's1', kind: 'symbol', x: 0.5, y: 0.5, floor: 0, symbol: 'brand', label: 'Brand' }])
    mouseDown(container.querySelector('.wb-symbol')!)
    expect(container.querySelector('.wb-del')).toBeNull()
    // the ContextPanel opened by the same tap carries the delete — «Entfernen» on a symbol since
    // it also offers «Gelöscht / erledigt» (review item 21b)
    expect(screen.getAllByRole('button', { name: appConfig.copy.remove }).length).toBeGreaterThan(0)
  })

  // owner pick M5a A, 18.11.2026: the Trupp form's Ziel picked on the Plan (lib/zielPick)
  it('while the Trupp form\'s Ziel is picked, a symbol tap hands over its name instead of selecting', () => {
    const key = 'atemschutz:trupp:create:new:ziel'
    beginZielPick({ kind: 'form', form: { mode: 'create' }, field: key })
    try {
      const { container } = renderPlan([{ id: 's1', kind: 'symbol', x: 0.5, y: 0.5, floor: 0, symbol: 'brand', label: 'Vollbrand 2. OG' }])
      mouseDown(container.querySelector('.wb-symbol')!)
      expect(readDraft(key, '')).toBe('Vollbrand 2. OG')
      expect(screen.queryByRole('button', { name: appConfig.copy.remove })).toBeNull()
    } finally { endZielPick(); clearDraft(key) }
  })

  // UX sweep 29.11.2026 (add.34): a fresh Notiz typed in its side panel follows its text, as one
  // typed on the sheet does – it kept the empty box's width and wrapped a letter per line
  it('a fresh note typed in its panel widens with its text', () => {
    // a measured viewport, or the sheet has no width to measure the note against
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(800)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null) // lib/notes measures by estimate
    const emit = vi.fn()
    const { container, onChange, remoteWrite } = renderPlan([], { emit })
    fireEvent.click(screen.getByRole('button', { name: 'Notiz' }))
    tapAt(ink(container), 200, 200)
    const placed = (onChange.mock.lastCall![0] as BoardAnno[])[0]
    expect(placed.noteAutoW).toBe(true)
    remoteWrite([placed]) // the saved board comes back as its props
    // the panel's own text field (PlanAnno's inline editor is the desktop double-tap)
    const field = document.querySelector('.ctx-note-input')!
    fireEvent.change(field, { target: { value: 'Sammelplatz Atemschutz beim Haupteingang' } })
    const typed = (onChange.mock.lastCall![0] as BoardAnno[]).find((a) => a.id === placed.id)!
    expect(typed.text).toBe('Sammelplatz Atemschutz beim Haupteingang')
    expect(typed.wN).toBeGreaterThan(placed.wN!)
    // …and the record (the Wiedergabe) gets the width with the text
    remoteWrite([typed])
    fireEvent.blur(document.querySelector('.ctx-note-input')!)
    expect(emit).toHaveBeenCalledWith('board.edit', expect.objectContaining({ id: placed.id, patch: { text: typed.text, wN: typed.wN } }))
  })

  it('opens a note’s panel on a plain TAP — the symbol grammar, no grips row', () => {
    const { container } = renderPlan([{ id: 'n1', kind: 'text', x: 0.5, y: 0.5, floor: 0, text: 'Hallo' }])
    expect(screen.queryByRole('button', { name: appConfig.copy.remove })).toBeNull()
    mouseDown(screen.getByText('Hallo'))
    expect(container.querySelector('.note-grips')).toBeNull()
    expect(screen.getAllByRole('button', { name: appConfig.copy.remove }).length).toBeGreaterThan(0)
  })
})

// ── The Grundriss preset on the Gebäude stack (27.10.2026) ──────────────────────────────────
// The Wand of the Linie is a plain ink with a `role`: drawn in Punkte, snapped (lib/planSnap,
// tested there), and the tool stays armed after each piece.
describe('the Grundriss preset', () => {
  const G = appConfig.copy.whiteboard.grundriss
  beforeEach(() => {
    ui.toasts.length = 0
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect)
    // a measured viewport, or the board has no size and nothing has a pixel to snap in
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(800)
  })
  afterEach(() => { vi.restoreAllMocks() })

  const ink = () => document.querySelector('.wb-ink')!
  const tapAt = (x: number, y: number) => {
    mouseDown(ink(), { clientX: x, clientY: y, pointerId: 1 })
    fireEvent.pointerUp(ink(), { clientX: x, clientY: y, pointerId: 1 })
  }
  const armWand = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Linie' }))
    fireEvent.click(screen.getByRole('button', { name: G.wand }))
  }
  /** the anno each commit added (the board's `annos` prop stays as rendered, so each call is one) */
  const added = (onChange: Mock) => onChange.mock.calls.map((c) => { const list = c[0] as BoardAnno[]; return list[list.length - 1] })

  it('locks a Wand near a right angle, finishes it on its last point, and stays armed', () => {
    const { onChange } = renderBoard('gebaeude', [], false, aBuilding)
    armWand()
    tapAt(150, 150); tapAt(250, 162) // ≈7° off level: the second point runs straight on, y stays the first's
    tapAt(251, 151) // the last point again: finished
    const [wall] = added(onChange)
    expect(wall).toMatchObject({ kind: 'draw', role: 'wand', color: appConfig.drawing.colors[4], width: 2 })
    expect(wall.pts).toHaveLength(2)
    expect(wall.pts![1][1]).toBeCloseTo(wall.pts![0][1], 6)
    // still armed: no selection, the preset still on, and the next tap starts the next piece
    expect(screen.getByRole('button', { name: G.wand }).getAttribute('aria-pressed')).toBe('true')
    tapAt(150, 250)
    expect(screen.getAllByRole('button', { name: appConfig.copy.whiteboard.dragVertex })).toHaveLength(1)
  })

  // round 3 (owner on staging: «dragging → snapping doesn't work yet»): a Wand stays open while it
  // is drawn, so its own nodes are what gets dragged – they snap like a tap, ring and all
  it('a node of the OPEN Wand dragged near another Wand lands on it, level, ring shown while it moves', () => {
    const cross: BoardAnno = { id: 'w9', kind: 'draw', role: 'wand', floor: 0, pts: [[0.6, 0.2, 0], [0.6, 0.8, 0]] }
    const { onChange } = renderBoard('gebaeude', [cross], false, aBuilding)
    armWand()
    tapAt(100, 200); tapAt(180, 200)
    const grip = document.querySelectorAll('.wb-vertex')[1]
    mouseDown(grip, { clientX: 180, clientY: 200, pointerId: 2 })
    fireEvent.pointerMove(grip, { clientX: 210, clientY: 203, pointerId: 2 })
    fireEvent.pointerMove(grip, { clientX: 236, clientY: 204, pointerId: 2 })
    expect(document.querySelector('.wb-snap-ring')).not.toBeNull()
    fireEvent.pointerUp(grip, { clientX: 236, clientY: 204, pointerId: 2 })
    tapAt(240, 200) // its last point again: finished
    const [wall] = added(onChange)
    expect(wall.pts).toHaveLength(2)
    expect(wall.pts![1][0]).toBeCloseTo(0.6, 6)
    expect(wall.pts![1][1]).toBeCloseTo(wall.pts![0][1], 6)
  })

  it('ends the piece where the next point goes straight back along it — one ↶ per piece', () => {
    const { onChange } = renderBoard('gebaeude', [], false, aBuilding)
    armWand()
    tapAt(150, 150); tapAt(250, 150)
    tapAt(200, 150) // back along the piece just drawn: that piece is saved, the next starts here
    expect(added(onChange)).toHaveLength(1)
    tapAt(200, 250); tapAt(200, 250)
    const [first, second] = added(onChange)
    expect(first.pts!.map((p) => p[0])).toEqual([150 / 400, 250 / 400])
    expect(second.pts!.map((p) => p[0])).toEqual([200 / 400, 200 / 400])
  })

  it('asks before a Wand moves to another storey, then starts there', async () => {
    const { onChange } = renderBoard('gebaeude', [], false, { ...aBuilding, floors: [0, 1] })
    armWand()
    tapAt(150, 50); tapAt(250, 50) // the top tile is the 1. OG
    ui.answer = true // «Speichern»
    tapAt(150, 300) // the EG
    await act(async () => { await Promise.resolve() })
    expect(ui.confirms[0].title).toBe(fillTemplate(appConfig.copy.toolDock.openTitle, { name: G.wand }))
    const [wall] = added(onChange)
    expect(wall).toMatchObject({ role: 'wand', floor: 1 })
    // the new piece has its first point on the EG
    expect(screen.getAllByRole('button', { name: appConfig.copy.whiteboard.dragVertex })).toHaveLength(1)
  })
})

// ── A23 · read-only never gets grips ────────────────────────────────────────────────────────
// The Karte states the rule and the reason (MapView · editDraw): «read-only never gets handles —
// grabbable-looking vertices would move under the finger and snap back, the worst kind of 3am
// lie». On the Plan they did more than lie: the surface's readOnly is broader than the write
// guard upstream, so on a phone with the Verlauf open the grips actually wrote.
describe('a locked plan surface hands out no reshape grips', () => {
  const W = appConfig.copy.whiteboard
  // `focus` is the door a read-only surface still has into a selection («Leitung zeigen», the
  // ContextPanel's Verbindungen list) — and it only opens once the board has been measured, so
  // jsdom needs a size for both the viewport (clientWidth) and the sheet (rect).
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(400)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400)
  })
  afterEach(() => { vi.restoreAllMocks() })
  const focused = (annoId: string) => ({ x: 0.5, y: 0.5, floor: 0, annoId, nonce: 1 })

  it('gives the selected Leitung its node grips while the surface is editable', () => {
    const { container } = renderPlan([line], { focus: focused('l1') })
    expect(container.querySelectorAll('.wb-vertex').length).toBeGreaterThan(0)
  })

  it('renders none of them read-only — no node, no «+», no Verlängern', () => {
    const { container } = renderPlan([line], { focus: focused('l1'), readOnly: true })
    expect(container.querySelectorAll('.wb-vertex')).toHaveLength(0)
    expect(container.querySelector('.wb-vins')).toBeNull()
    expect(container.querySelector('.wb-grow')).toBeNull()
  })

  it('writes nothing when a grip is dragged anyway (a stale handle, a synthetic event)', () => {
    const { container, onChange } = renderPlan([line], { focus: focused('l1') })
    const grip = container.querySelector('.wb-vertex')!
    cleanup()
    const locked = renderPlan([line], { focus: focused('l1'), readOnly: true })
    mouseDown(grip, { clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(grip, { clientX: 300, clientY: 300, pointerId: 1 })
    expect(onChange).not.toHaveBeenCalled()
    expect(locked.onChange).not.toHaveBeenCalled()
  })

  it('still opens the read-only editor — the EL may ask how long the Leitung is', () => {
    renderPlan([line], { focus: focused('l1'), readOnly: true })
    expect(screen.getByText(appConfig.copy.drawingEditor.drawing)).toBeTruthy()
    expect(screen.queryByRole('button', { name: W.dragVertex })).toBeNull()
  })
})

// ── A4 · Absperrkreis / Gefahrenradius on the Plan ──────────────────────────────────────────
// The one object type that existed on the Karte and nowhere else. A cordon is a POINT with an
// extent — centre plus a radius stored as a fraction of the plan width (types · BoardAnno.radiusN)
// — so it is placed, moved and sized by the Karte's own gestures, and only its metres wait for
// the sheet's Maßstab.
describe('the Absperrkreis on a plan', () => {
  const W = appConfig.copy.whiteboard
  const C = appConfig.drawing
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(400)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400)
  })
  afterEach(() => { vi.restoreAllMocks() })

  const cordon: BoardAnno = { id: 'k1', kind: 'circle', x: 0.5, y: 0.5, floor: 0, radiusN: 0.2, color: C.circleColor }
  const ink = (c: HTMLElement) => c.querySelector('.wb-ink')!
  const ring = (c: HTMLElement) => c.querySelector('.wb-ink-svg circle[style]')!
  const placed = (onChange: ReturnType<typeof vi.fn>) => onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardAnno[]

  it('is dragged out from its centre, exactly like the Karte’s', () => {
    const { container, onChange } = renderPlan([])
    fireEvent.click(screen.getByRole('button', { name: 'Absperrkreis' }))
    const el = ink(container)
    mouseDown(el, { clientX: 200, clientY: 200, pointerId: 1 })
    fireEvent.pointerMove(el, { clientX: 300, clientY: 200, pointerId: 1 })
    fireEvent.pointerUp(el, { clientX: 300, clientY: 200, pointerId: 1 })
    const [a] = placed(onChange)
    expect(a).toMatchObject({ kind: 'circle', x: 0.5, y: 0.5, floor: 0 })
    expect(a.radiusN).toBeCloseTo(0.25, 6) // 100 of 400 px
  })

  it('drops a real cordon on a tap alone — the tool never does «nothing»', () => {
    const { container, onChange } = renderPlan([])
    fireEvent.click(screen.getByRole('button', { name: 'Absperrkreis' }))
    const el = ink(container)
    mouseDown(el, { clientX: 200, clientY: 200, pointerId: 1 })
    fireEvent.pointerUp(el, { clientX: 200, clientY: 200, pointerId: 1 })
    expect(placed(onChange)[0].radiusN).toBe(C.circleInitialRadiusN)
  })

  it('paints its ring and, once tapped, hands over the radius grip', () => {
    const { container } = renderPlan([cordon])
    expect(container.querySelectorAll('.wb-ink-svg circle').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: W.dragRadius })).toBeNull()
    mouseDown(ring(container), { clientX: 200, clientY: 200, pointerId: 1 })
    expect(screen.getByRole('button', { name: W.dragRadius })).toBeTruthy()
  })

  // a cordon is grabbed anywhere on its face, so the centre follows the DELTA — moving it to the
  // grab point would shift the ring out from under the hand
  it('moves by the pointer’s travel, not to the pointer', () => {
    const { container, onChange } = renderPlan([cordon])
    mouseDown(ring(container), { clientX: 280, clientY: 200, pointerId: 1 })
    fireEvent.pointerMove(ring(container), { clientX: 320, clientY: 200, pointerId: 1 })
    fireEvent.pointerUp(ring(container), { clientX: 320, clientY: 200, pointerId: 1 })
    const [a] = placed(onChange)
    expect(a.x).toBeCloseTo(0.6, 6) // 0.5 + 40/400
    expect(a.y).toBeCloseTo(0.5, 6)
  })

  // ⚠️ 11.10.2026: the demo's 100 m Absperrkreis washed the whole Gebäude storey maroon — the
  // whole sheet inside it, its ring nowhere on the paper, so it said nothing there but the tint
  it('draws nothing of a cordon that holds the whole sheet — no wash, no grab surface, no lock chip', () => {
    const { container } = renderPlan([{ ...cordon, radiusN: 2, locked: true }])
    expect(container.querySelectorAll('.wb-ink-svg circle')).toHaveLength(0)
    expect(container.querySelector('.wb-lock-anchor')).toBeNull()
  })

  it('still draws a cordon whose ring crosses the sheet', () => {
    const { container } = renderPlan([{ ...cordon, radiusN: 0.6, locked: true }])
    expect(container.querySelectorAll('.wb-ink-svg circle').length).toBeGreaterThan(0)
    expect(container.querySelector('.wb-lock-anchor')).not.toBeNull()
  })

  it('states no metres on an uncalibrated sheet — that would be a number nobody measured', () => {
    const { container } = renderPlan([cordon])
    expect(container.querySelector('.wb-line-label')).toBeNull()
  })

  it('states its radius once the sheet is calibrated against its Maßstab', () => {
    // ar matches the landscape A4 the blank Tafel is measured at (1 / (1 / 1.414))
    const { container } = renderPlan([cordon], { planScale: { tafel: { mPerU: 100, refM: 10, ar: 1.414 } } })
    expect(container.querySelector('.wb-line-label')?.textContent).toMatch(/m$/)
  })

  it('never wears vertex grips — it is centre + radius, not a polyline', () => {
    const { container } = renderPlan([cordon])
    mouseDown(ring(container), { clientX: 200, clientY: 200, pointerId: 1 })
    expect(container.querySelectorAll('.wb-vertex')).toHaveLength(1) // the radius grip, nothing else
    expect(container.querySelector('.wb-vins')).toBeNull()
  })
})

// ── A8 · the placement magnet holds the board still ─────────────────────────────────────────
// The Karte pauses dragPan while a claim ring fills, with the reason written out (MapView ·
// placePanPaused): a finger holding still for the dwell wobbles past the pan slop, the pan that
// starts kills the claim AND eats the tap, and the ring can never be ridden to the end on a real
// device. The Plan kept its 8 px tap threshold live through the very same moment.
describe('the Rotation’s placement magnet pauses the board pan', () => {
  const S = appConfig.copy.shapes
  const symApi: SymbolsApi = {
    ready: true, error: false, reload: () => {}, order: ['Gefahren'],
    symbols: [{ cat: 'Gefahren', name: 'VKF Feuer', svg: '<svg viewBox="0 0 10 10"></svg>' }],
    byName: { 'VKF Feuer': '<svg viewBox="0 0 10 10"></svg>' },
  }
  const target: BoardAnno = { id: 's1', kind: 'symbol', x: 0.5, y: 0.5, floor: 0, symbol: 'VKF Feuer' }
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(400)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400)
  })
  afterEach(() => { vi.restoreAllMocks() })

  const armRotation = () => {
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.whiteboard.symbol }))
    fireEvent.click(screen.getByRole('button', { name: S.names.rotation }))
  }
  const shapes = (onChange: ReturnType<typeof vi.fn>) => {
    const last = onChange.mock.calls[onChange.mock.calls.length - 1]
    return ((last?.[0] ?? []) as BoardAnno[]).filter((a) => a.kind === 'shape')
  }

  it('rides a 9 px glove wobble on the target and still lays the point down', () => {
    const { container, onChange } = renderPlan([target], { sym: symApi })
    armRotation()
    const el = container.querySelector('.wb-ink')!
    // dead on the symbol (0.5/0.5 of a 400 px sheet), then the wobble the ring is meant to absorb
    mouseDown(el, { clientX: 200, clientY: 200, pointerId: 1 })
    fireEvent.pointerMove(el, { clientX: 209, clientY: 200, pointerId: 1 })
    fireEvent.pointerUp(el, { clientX: 209, clientY: 200, pointerId: 1 })
    // the second point finishes the run — it only exists if the first tap survived the wobble
    mouseDown(el, { clientX: 340, clientY: 340, pointerId: 1 })
    fireEvent.pointerUp(el, { clientX: 340, clientY: 340, pointerId: 1 })
    expect(shapes(onChange)).toHaveLength(1)
  })

  it('still lets a deliberate drag off the ring pan and lay nothing down', () => {
    const { container, onChange } = renderPlan([target], { sym: symApi })
    armRotation()
    const el = container.querySelector('.wb-ink')!
    mouseDown(el, { clientX: 200, clientY: 200, pointerId: 1 })
    fireEvent.pointerMove(el, { clientX: 380, clientY: 200, pointerId: 1 }) // well out of the ring
    fireEvent.pointerUp(el, { clientX: 380, clientY: 200, pointerId: 1 })
    mouseDown(el, { clientX: 340, clientY: 340, pointerId: 1 })
    fireEvent.pointerUp(el, { clientX: 340, clientY: 340, pointerId: 1 })
    expect(shapes(onChange)).toHaveLength(0) // that second tap is only the FIRST point now
  })

  // review sweep 23.09.2026: the Escape effect did not list `rotStart`, so its handler still saw
  // the null from before the first tap — Escape skipped the half-laid Rotation, and the next tap
  // finished a run the operator had just thrown away.
  it('Escape throws a half-laid Rotation away: the next tap is a FIRST point again', () => {
    const { container, onChange } = renderPlan([], { sym: symApi })
    armRotation()
    const el = container.querySelector('.wb-ink')!
    mouseDown(el, { clientX: 60, clientY: 60, pointerId: 1 })
    fireEvent.pointerUp(el, { clientX: 60, clientY: 60, pointerId: 1 })
    fireEvent.keyDown(window, { key: 'Escape' })
    mouseDown(el, { clientX: 340, clientY: 340, pointerId: 1 })
    fireEvent.pointerUp(el, { clientX: 340, clientY: 340, pointerId: 1 })
    expect(shapes(onChange)).toHaveLength(0)
  })
})

// ── the Rotation on the Kroki ────────────────────────────────────────────────────────────────
// Its box and its chrome, the halves of «Klickfläche wie beim Rechteck» and «gleiche Griffe wie
// bei der Fläche». The pad's own pixels are CSS (03-map.css · .shape-glyph::before, shared with
// the Karte); what the surface owes it is the two-sided box to hug.
describe('a Rotation on the plan sheet', () => {
  const S = appConfig.copy.shapes
  // a run stored the way both surfaces store one (lib/shapes · rotationBox)
  const loop: BoardAnno = { id: 'r1', kind: 'shape', shape: 'rotation', x: 0.5, y: 0.5, sizeN: 0.42, aspect: 0.13, rotation: 25, floor: 0 }
  const rect: BoardAnno = { id: 'q1', kind: 'shape', shape: 'square', x: 0.3, y: 0.3, sizeN: 0.1, floor: 0 }

  beforeEach(() => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(400)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400)
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('draws the same pad host the Rechteck has — its own box, on its own bearing', () => {
    const { container } = renderPlan([rect])
    const sq = container.querySelector<HTMLElement>('.shape-glyph')!
    expect(parseFloat(sq.style.height)).toBeCloseTo(parseFloat(sq.style.width), 6)
    cleanup()
    const { container: c2 } = renderPlan([loop])
    const rot = c2.querySelector<HTMLElement>('.shape-glyph')!
    expect(parseFloat(rot.style.height)).toBeCloseTo(parseFloat(rot.style.width) * 0.13, 3)
    expect(rot.style.transform).toContain('rotate(25deg)')
  })

  // 01.09. vocabulary: on the object itself only GEOMETRY grips, and every one of them blue.
  // A Rotation is its two ends — each sets the run's length AND its bearing — so it carries no
  // rotate knob, no stem and no size grip; moving and turning the whole loop is the fixed bar's.
  it('wears its two end grips and nothing else — no knob, no stem, no size grip', () => {
    const { container } = renderPlan([loop])
    tapOn(container.querySelector('.wb-shape')!)
    const ends = container.querySelectorAll('.handle.shape-end')
    expect(ends).toHaveLength(2)
    for (const g of ends) {
      expect(g.getAttribute('aria-label')).toBe(S.endHint)
      expect(g.hasAttribute('data-holdaction')).toBe(true)
    }
    expect(container.querySelector('.shape-stem')).toBeNull()
    expect(container.querySelector('.shape-rotate')).toBeNull()
    expect(container.querySelector('.shape-resize, .shape-width')).toBeNull()
    // …and no grip paints itself: the blue is the shared .shape-end rule, never an inline fill
    for (const g of ends) expect((g as HTMLElement).style.background).toBe('')
  })

})

// ── the fixed selection bar (components/SelectionBar) ────────────────────────────────────────
// It replaced the group pill AND the map's floating hub on 01.09.: one bar, in one place, for a
// single Linie, an Absperrkreis, a Form and a Mehrfach group alike.
describe('the plan’s selection bar', () => {
  const D = appConfig.copy.drawingEditor
  const R = appConfig.copy.shapes.rotate
  const bar = () => screen.queryByRole('toolbar', { name: D.selectionBar })
  const circle: BoardAnno = { id: 'k1', kind: 'circle', x: 0.5, y: 0.5, radiusN: 0.2, floor: 0 }
  const box: BoardAnno = { id: 'f1', kind: 'shape', shape: 'square', x: 0.3, y: 0.3, sizeN: 0.1, floor: 0, rotation: 10 }

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(400)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400)
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('is absent until something is selected, then carries ✥ · ⟳ · Löschen', () => {
    const { container } = renderPlan([line])
    expect(bar()).toBeNull()
    mouseDown(hitShape(container))
    expect(bar()).toBeTruthy()
    expect(within(bar()!).getByRole('button', { name: D.move })).toBeTruthy()
    expect(within(bar()!).getByRole('button', { name: R })).toBeTruthy()
  })

  it('moves the whole selection by the ✥ drag, in one undo step', () => {
    const { container, onChange } = renderPlan([line])
    mouseDown(hitShape(container))
    const grip = within(bar()!).getByRole('button', { name: D.move })
    mouseDown(grip, { clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(grip, { clientX: 180, clientY: 100, pointerId: 1 }) // +80px of a 400px board
    fireEvent.pointerUp(grip, { clientX: 180, clientY: 100, pointerId: 1 })
    const moved = onChange.mock.calls[onChange.mock.calls.length - 1][0].find((a: BoardAnno) => a.id === 'l1')
    expect(moved.pts[0][0]).toBeCloseTo(0.4) // 0.2 + 80/400
    expect(moved.pts[1][0]).toBeCloseTo(1.0)
    expect(moved.pts[0][1]).toBeCloseTo(0.2) // untouched across
  })

  // ⚠️ post-mortem D2 (23.09.2026 19:00:55): the bar's release sent x/y/floor for a stroke — which
  // has none — so the event named no position and the replay folded nothing
  it('reports a stroke’s release with its POINTS — the frame it ended on — for ✥ and ⟳ alike', () => {
    const emit = vi.fn()
    const { container, onChange } = renderPlan([line], { emit })
    mouseDown(hitShape(container))
    const grip = within(bar()!).getByRole('button', { name: D.move })
    mouseDown(grip, { clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(grip, { clientX: 140, clientY: 100, pointerId: 1 })
    fireEvent.pointerUp(grip, { clientX: 180, clientY: 120, pointerId: 1 }) // the release moves on
    const written = onChange.mock.calls[onChange.mock.calls.length - 1][0].find((a: BoardAnno) => a.id === 'l1')
    const moves = emit.mock.calls.filter(([op]) => op === 'board.move')
    expect(moves).toHaveLength(1)
    expect(moves[0][1]).toEqual({ id: 'l1', pts: written.pts, planId: 'tafel' })
    expect(written.pts[0][0]).toBeCloseTo(0.4) // …the RELEASE frame, not the sample before it
    const dial = within(bar()!).getByRole('button', { name: R })
    mouseDown(dial, { clientX: 200, clientY: 200, pointerId: 1 })
    fireEvent.pointerMove(dial, { clientX: 260, clientY: 200, pointerId: 1 })
    fireEvent.pointerUp(dial, { clientX: 260, clientY: 200, pointerId: 1 })
    const turned = onChange.mock.calls[onChange.mock.calls.length - 1][0].find((a: BoardAnno) => a.id === 'l1')
    const all = emit.mock.calls.filter(([op]) => op === 'board.move')
    const last = all[all.length - 1]
    expect(last[1]).toEqual({ id: 'l1', pts: turned.pts, planId: 'tafel' })
  })

  it('writes a vertex back with the storey it was stored with — `[x, y]` stays `[x, y]`', () => {
    const bare: BoardAnno = { id: 'l1', kind: 'draw', pts: [[0.2, 0.2], [0.8, 0.8]] }
    const { container, onChange } = renderPlan([bare])
    mouseDown(hitShape(container))
    const grip = within(bar()!).getByRole('button', { name: D.move })
    mouseDown(grip, { clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(grip, { clientX: 140, clientY: 100, pointerId: 1 })
    fireEvent.pointerUp(grip, { clientX: 140, clientY: 100, pointerId: 1 })
    const moved = onChange.mock.calls[onChange.mock.calls.length - 1][0].find((a: BoardAnno) => a.id === 'l1')
    expect(moved.pts.map((p: number[]) => p.length)).toEqual([2, 2])
  })

  it('turns a Form about the selection centre and its own bearing with it', () => {
    const { container, onChange } = renderPlan([box])
    tapOn(container.querySelector('.wb-shape')!)
    // the Form keeps its own knob on the glyph; the bar's is the one in the toolbar
    const dialBtn = within(bar()!).getByRole('button', { name: R })
    mouseDown(dialBtn, { clientX: 200, clientY: 200, pointerId: 1 })
    fireEvent.pointerMove(dialBtn, { clientX: 380, clientY: 200, pointerId: 1 }) // 180px = +90°
    fireEvent.pointerUp(dialBtn, { clientX: 380, clientY: 200, pointerId: 1 })
    const turned = onChange.mock.calls[onChange.mock.calls.length - 1][0].find((a: BoardAnno) => a.id === 'f1')
    expect(turned.rotation).toBe(100) // 10° + 90°
    // a single object turns about ITSELF, so it stays where it was
    expect(turned.x).toBeCloseTo(0.3)
    expect(turned.y).toBeCloseTo(0.3)
  })

  /**
   * ⚠️ 02.09., in lockstep with the Karte: a selected Form wears no halo and its body drags
   * nothing. Its grips are the precise ones; moving the whole thing is the bar's ✥, dragged for
   * the small adjustment or armed for the whole sheet. A body drag meant a reach for an end grip
   * that landed a few pixels short pulled the loop away instead.
   */
  it('gives a selected Form no halo, and no body drag either', () => {
    const { container, onChange } = renderPlan([box])
    const glyph = container.querySelector('.wb-shape')!
    mouseDown(glyph, { pointerId: 1, clientX: 100, clientY: 100 })
    expect(container.querySelector('.sel-halo')).toBeNull()
    fireEvent.pointerMove(glyph, { pointerId: 1, clientX: 200, clientY: 180 })
    fireEvent.pointerUp(glyph, { pointerId: 1, clientX: 200, clientY: 180 })
    const out = onChange.mock.calls[onChange.mock.calls.length - 1]?.[0] as BoardAnno[] | undefined
    expect(out?.find((a) => a.id === 'f1')?.x ?? 0.3).toBeCloseTo(0.3)
  })

  it('…while a placed symbol keeps its halo and its body drag', () => {
    const sym: BoardAnno = { id: 'y1', kind: 'symbol', symbol: 'Feuer', x: 0.3, y: 0.3, floor: 0 }
    const { container, onChange } = renderPlan([sym])
    const chip = container.querySelector('.wb-anno')!
    mouseDown(chip, { pointerId: 1, clientX: 100, clientY: 100 })
    expect(container.querySelector('.sel-halo')).toBeTruthy()
    fireEvent.pointerMove(chip, { pointerId: 1, clientX: 200, clientY: 100 })
    fireEvent.pointerUp(chip, { pointerId: 1, clientX: 200, clientY: 100 })
    const out = onChange.mock.calls[onChange.mock.calls.length - 1]?.[0] as BoardAnno[] | undefined
    expect(out?.find((a) => a.id === 'y1')?.x ?? 0.3).toBeGreaterThan(0.3)
  })

  it('offers no ⟳ for an Absperrkreis — a centre and a radius have no angle', () => {
    const { container } = renderPlan([circle])
    mouseDown(container.querySelector('.wb-ink-svg circle[style]')!)
    expect(bar()).toBeTruthy()
    expect(within(bar()!).queryByRole('button', { name: R })).toBeNull()
  })

  // ── ✥ / ⟳ as tap-toggles (02.09.) ───────────────────────────────────────────────────────
  // The bar is pinned bottom-centre, so pulling ✥ DOWN runs the finger off the screen. A tap
  // arms the same writers for the whole sheet instead (lib/useArmedTransform).
  it('arms ✥ on a tap, then moves the selection from a drag on the paper itself', () => {
    const { container, onChange } = renderPlan([line])
    mouseDown(hitShape(container))
    const grip = within(bar()!).getByRole('button', { name: D.move })
    mouseDown(grip, { clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerUp(grip, { clientX: 100, clientY: 100, pointerId: 1 })
    expect(within(bar()!).getByRole('button', { name: D.moveArmed }).getAttribute('aria-pressed')).toBe('true')
    // …now a drag anywhere, including straight DOWN, which the grip had no room for
    const canvas = container.querySelector('.wb-canvas')!
    mouseDown(canvas, { clientX: 40, clientY: 40, pointerId: 2, isPrimary: true })
    fireEvent.pointerMove(window, { clientX: 40, clientY: 160, pointerId: 2 })
    fireEvent.pointerUp(window, { clientX: 40, clientY: 160, pointerId: 2 })
    const moved = onChange.mock.calls[onChange.mock.calls.length - 1][0].find((a: BoardAnno) => a.id === 'l1')
    expect(moved.pts[0][1]).toBeCloseTo(0.5)   // 0.2 + 120/400
    expect(moved.pts[0][0]).toBeCloseTo(0.2)   // untouched across
  })

  it('turns the selection about its centre while ⟳ is armed, following the pointer', () => {
    const { container, onChange } = renderPlan([box])
    tapOn(container.querySelector('.wb-shape')!)
    const dialBtn = within(bar()!).getByRole('button', { name: R })
    mouseDown(dialBtn, { clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerUp(dialBtn, { clientX: 100, clientY: 100, pointerId: 1 })
    // the Form sits at (0.3, 0.3) of a 400px board → its centre is client (120, 120)
    const canvas = container.querySelector('.wb-canvas')!
    mouseDown(canvas, { clientX: 220, clientY: 120, pointerId: 2, isPrimary: true }) // due east
    fireEvent.pointerMove(window, { clientX: 120, clientY: 220, pointerId: 2 })                  // due south
    fireEvent.pointerUp(window, { clientX: 120, clientY: 220, pointerId: 2 })
    const turned = onChange.mock.calls[onChange.mock.calls.length - 1][0].find((a: BoardAnno) => a.id === 'f1')
    expect(turned.rotation).toBe(100)          // 10° + a quarter turn clockwise
  })

  it('keeps the selection under a tap that never travels while armed', () => {
    const { container } = renderPlan([line])
    mouseDown(hitShape(container))
    const grip = within(bar()!).getByRole('button', { name: D.move })
    mouseDown(grip, { clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerUp(grip, { clientX: 100, clientY: 100, pointerId: 1 })
    const canvas = container.querySelector('.wb-canvas')!
    mouseDown(canvas, { clientX: 40, clientY: 40, pointerId: 2, isPrimary: true })
    fireEvent.pointerUp(window, { clientX: 40, clientY: 40, pointerId: 2 })
    fireEvent.click(canvas)
    // an empty-paper press normally clears the selection; while armed it is simply nothing
    expect(bar()).toBeTruthy()
    expect(within(bar()!).getByRole('button', { name: D.moveArmed })).toBeTruthy()
  })

  // M7 C (13.11.2026): ✕ closes, «Fertig» only commits a draft. A single Linie's exit is its editor
  // card's ✕, so the bar has none; a Mehrfach group has no card, so the bar carries the ✕. Neither
  // deletes (A21 below: the Delete key and the editor sheet do).
  const boxGroup = (container: HTMLElement) => {
    armMehrfach()
    const stage = container.querySelector('.wb-stage > div')!
    mouseDown(stage, { clientX: 0, clientY: 0, pointerId: 1 })
    fireEvent.pointerMove(stage, { clientX: 400, clientY: 400, pointerId: 1 })
    fireEvent.pointerUp(stage, { clientX: 400, clientY: 400, pointerId: 1 })
  }
  const closeX = () => within(bar()!).queryByRole('button', { name: appConfig.copy.closeDialog })

  it('gives a single Linie no second exit beside its card, and no trash', () => {
    const { container } = renderPlan([line])
    mouseDown(hitShape(container))
    expect(within(bar()!).queryByRole('button', { name: appConfig.copy.remove })).toBeNull()
    expect(within(bar()!).queryByRole('button', { name: appConfig.copy.done })).toBeNull()
    expect(closeX()).toBeNull()
  })

  it('ends a group\'s editing state on its ✕ — armed mode included — and deletes nothing', () => {
    const { container, onChange } = renderPlan([line, box])
    boxGroup(container)
    const grip = within(bar()!).getByRole('button', { name: D.move })
    mouseDown(grip, { clientX: 100, clientY: 100, pointerId: 2 })
    fireEvent.pointerUp(grip, { clientX: 100, clientY: 100, pointerId: 2 })
    expect(within(bar()!).getByRole('button', { name: D.moveArmed })).toBeTruthy()
    fireEvent.click(closeX()!)
    expect(bar()).toBeNull()
    const out = onChange.mock.calls[onChange.mock.calls.length - 1]?.[0] as BoardAnno[] | undefined
    expect(!out || (out.some((a) => a.id === 'l1') && out.some((a) => a.id === 'f1'))).toBe(true)
    // …and a drag on the sheet is a plain board gesture again, not a move of what was selected
    const canvas = container.querySelector('.wb-canvas')!
    mouseDown(canvas, { clientX: 40, clientY: 40, pointerId: 3, isPrimary: true })
    fireEvent.pointerMove(window, { clientX: 40, clientY: 160, pointerId: 3 })
    fireEvent.pointerUp(window, { clientX: 40, clientY: 160, pointerId: 3 })
    const after = onChange.mock.calls[onChange.mock.calls.length - 1]?.[0] as BoardAnno[] | undefined
    expect(after?.find((a) => a.id === 'l1')?.pts?.[0][1] ?? 0.2).toBeCloseTo(0.2)
  })

  it('is the SAME bar for a Mehrfach group — one drag moves every boxed object', () => {
    const { container, onChange } = renderPlan([line, box])
    armMehrfach()
    const stage = container.querySelector('.wb-stage > div')!
    mouseDown(stage, { clientX: 0, clientY: 0, pointerId: 1 })
    fireEvent.pointerMove(stage, { clientX: 400, clientY: 400, pointerId: 1 })
    fireEvent.pointerUp(stage, { clientX: 400, clientY: 400, pointerId: 1 })
    expect(bar()).toBeTruthy()
    const grip = within(bar()!).getByRole('button', { name: D.move })
    mouseDown(grip, { clientX: 100, clientY: 100, pointerId: 2 })
    fireEvent.pointerMove(grip, { clientX: 100, clientY: 140, pointerId: 2 }) // +40px down of 400
    fireEvent.pointerUp(grip, { clientX: 100, clientY: 140, pointerId: 2 })
    const out = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardAnno[]
    expect(out.find((a) => a.id === 'l1')!.pts![0][1]).toBeCloseTo(0.3) // 0.2 + 40/400
    expect(out.find((a) => a.id === 'f1')!.y).toBeCloseTo(0.4)          // 0.3 + 40/400
  })

  it('hands out no bar at all on a read-only surface', () => {
    renderPlan([line], { readOnly: true, focus: { x: 0.5, y: 0.5, floor: 0, annoId: 'l1', nonce: 1 } })
    expect(bar()).toBeNull()
  })

  // ── A21 · Delete / Backspace ───────────────────────────────────────────────────────────────
  // The Karte has bound the key since the beginning; the Kroki had only Escape. Same semantics,
  // reaching for exactly what the bar's trash reaches for.
  const press = (key: 'Delete' | 'Backspace', target: Element | Window = window) => fireEvent.keyDown(target, { key })
  const survives = (onChange: ReturnType<typeof vi.fn>, id: string) =>
    onChange.mock.calls.length === 0 || onChange.mock.calls[onChange.mock.calls.length - 1][0].some((a: BoardAnno) => a.id === id)

  it('deletes the selection by Delete, and by Backspace', () => {
    for (const key of ['Delete', 'Backspace'] as const) {
      const { container, onChange } = renderPlan([line])
      mouseDown(hitShape(container))
      press(key)
      expect(survives(onChange, 'l1')).toBe(false)
      cleanup()
    }
  })

  it('deletes a whole Mehrfach group by the key, exactly as a single object goes', () => {
    const { container, onChange } = renderPlan([line, box])
    armMehrfach()
    const stage = container.querySelector('.wb-stage > div')!
    mouseDown(stage, { clientX: 0, clientY: 0, pointerId: 1 })
    fireEvent.pointerMove(stage, { clientX: 400, clientY: 400, pointerId: 1 })
    fireEvent.pointerUp(stage, { clientX: 400, clientY: 400, pointerId: 1 })
    press('Delete')
    expect(survives(onChange, 'l1')).toBe(false)
    expect(survives(onChange, 'f1')).toBe(false)
  })

  // ⚠️ The one that matters on a sheet full of Notiz textareas and Trupp names: Backspace in a
  // field is a character, never a delete.
  it('stays out of the way while a field owns the press', () => {
    const { container, onChange } = renderPlan([line])
    mouseDown(hitShape(container))
    const field = document.createElement('input')
    container.appendChild(field)
    press('Backspace', field)
    expect(survives(onChange, 'l1')).toBe(true)
  })

  it('deletes nothing on a read-only surface', () => {
    const { onChange } = renderPlan([line], { readOnly: true, focus: { x: 0.5, y: 0.5, floor: 0, annoId: 'l1', nonce: 1 } })
    press('Delete')
    expect(survives(onChange, 'l1')).toBe(true)
  })

  // ── A22 · Cmd/Ctrl+D ───────────────────────────────────────────────────────────────────────
  // The key resolved on the Plan and then did nothing (lib/hotkeys decodes it surface-agnostically;
  // IncidentWorkspace only dispatched it on the Karte). Same semantics as the map's here.
  type Keys = NonNullable<React.ComponentProps<typeof Whiteboard>['keysRef']>
  const withKeys = (annos: BoardAnno[], extra: Partial<React.ComponentProps<typeof Whiteboard>> = {}) => {
    const keysRef: Keys = { current: null }
    const log = vi.fn()
    return { ...renderPlan(annos, { keysRef, log, ...extra }), keysRef, log }
  }
  const out = (onChange: ReturnType<typeof vi.fn>) => onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardAnno[]

  // a letter under «Ziel» armed the Notiz unseen, and it stood there once the Ziel was answered (22.12.2026)
  it('a key arms on a parked plan only what its rail offers', () => {
    const keysRef: Keys = { current: null }
    const props = { keysRef, readOnly: true, slimTools: false }
    const { container, remoteWrite } = renderPlan([], props)
    const inked = (cmd: 'note' | 'measure') => { act(() => { keysRef.current!.pickTool(cmd) }); return !!container.querySelector('.wb-ink') }
    // behind the phone's Verlauf: no rail, no tool
    expect(inked('note')).toBe(false)
    expect(inked('measure')).toBe(false)
    // the slim rail of the Führungsansicht: Messen, which writes nothing
    props.slimTools = true; remoteWrite([])
    expect(inked('note')).toBe(false)
    expect(inked('measure')).toBe(true)
    act(() => { keysRef.current!.pickTool('select') })
    // free again: nothing pressed meanwhile stands armed, and a key works
    props.readOnly = false; remoteWrite([])
    expect(container.querySelector('.wb-ink')).toBeNull()
    expect(inked('note')).toBe(true)
  })

  it('no key arms a tool while the plan is being georeferenced', () => {
    const { container, keysRef } = withKeys([])
    act(() => { startGeorefMode('tafel', 1.4) })
    act(() => { keysRef.current!.pickTool('line') })
    expect(container.querySelector('.wb-ink')).toBeNull()
    act(() => { resetGeorefMode() })
    act(() => { keysRef.current!.pickTool('line') })
    expect(container.querySelector('.wb-ink')).not.toBeNull()
  })

  it('the tool picked by key after «Symbol» closes the palette', () => {
    const { keysRef } = withKeys([], { sym: { ...sym, ready: true } })
    const palette = () => screen.queryByRole('textbox', { name: appConfig.copy.symbolSearchPlaceholder })
    act(() => { keysRef.current!.pickTool('symbol') })
    expect(palette()).not.toBeNull()
    act(() => { keysRef.current!.pickTool('line') })
    expect(palette()).toBeNull()
  })

  it('duplicates the one selected object a visible nudge away, and selects the copy', () => {
    const { container, onChange, keysRef, log } = withKeys([line])
    mouseDown(hitShape(container))
    act(() => { keysRef.current!.duplicate() })
    const annos = out(onChange)
    expect(annos).toHaveLength(2)
    const copy = annos.find((a) => a.id !== 'l1')!
    expect(copy.kind).toBe('draw')
    expect(copy.pts![0][0]).toBeCloseTo(0.22) // 0.2 + DUP_OFFSET_N
    expect(copy.pts![0][1]).toBeCloseTo(0.22)
    // one «Objekt dupliziert» row, pointing at the COPY — which is also what the selection
    // moved to (setSelId). ⚠️ `annos` is a controlled prop here, so the copy never comes back
    // into this render; the journal row is what says which object the surface handed on to.
    expect(log).toHaveBeenCalledWith('layers', appConfig.copy.log.duplicated, expect.objectContaining({ annoId: copy.id }))
  })

  // «Gelöscht / erledigt» (lib/objectDone) belongs to the thing that is over, never to its copy
  it('never copies «Gelöscht / erledigt» — a duplicated Feuer is a new, burning one', () => {
    const f: BoardAnno = { id: 'f1', kind: 'symbol', x: 0.5, y: 0.5, floor: 0, symbol: 'VKF Feuer', label: 'Feuer', done: { at: '2026-09-23T18:40:00.000Z' } }
    const { container, onChange, keysRef } = withKeys([f])
    mouseDown(container.querySelector('.wb-symbol')!)
    act(() => { keysRef.current!.duplicate() })
    const copy = out(onChange).find((a) => a.id !== 'f1')!
    expect(copy.symbol).toBe('VKF Feuer')
    expect('done' in copy).toBe(false)
  })

  // ⚠️ A recorded track belongs to the Trupp that walked it (`teamLocked` refuses to delete one),
  // so a copy that inherited it would fabricate a movement history AND arrive undeletable.
  it('never copies a Trupp’s recorded trail', () => {
    const trupp: BoardAnno = { id: 'r1', kind: 'resource', x: 0.5, y: 0.5, floor: 0, text: 'A1', trail: [{ x: 0.1, y: 0.1, floor: 0, t: '2026-09-02T08:00:00Z' }] }
    const { container, onChange, keysRef } = withKeys([trupp])
    mouseDown(container.querySelector('.wb-anno')!)
    act(() => { keysRef.current!.duplicate() })
    const copy = out(onChange).find((a) => a.id !== 'r1')!
    expect(copy.trail).toBeUndefined()
  })

  // Sol review round 2, S4: the nudge carried the copy into the next storey drawing with the
  // source drawing's storey
  it('a copy nudged across a storey drawing\'s edge takes that drawing\'s storey', () => {
    const modul6: PlanDocument = { id: 'modul6', code: 'M6', title: 'Modul 6', subtitle: '', imageUrl: '/plans/modul6.pdf', orientation: 'landscape' }
    const sheetFloors = [
      { page: 0, index: 0, name: 'EG', clip: [0, 0, 0.5, 1] as [number, number, number, number] },
      { page: 0, index: 1, name: '1OG', clip: [0.5, 0, 1, 1] as [number, number, number, number] },
    ]
    const f: BoardAnno = { id: 'f1', kind: 'symbol', x: 0.49, y: 0.5, symbol: 'VKF Feuer', label: 'Feuer', storey: 0 }
    const { container, onChange, keysRef } = withKeys([f], { plans: [modul6], activeId: 'modul6', sheetFloors })
    mouseDown(container.querySelector('.wb-symbol')!)
    act(() => { keysRef.current!.duplicate() })
    expect(out(onChange).find((a) => a.id !== 'f1')).toMatchObject({ x: 0.51, storey: 1 })
  })

  // Sol review round 3, S1: the plan loaded (and told its pages once) before the sheet's floor
  // binding came; the binding then arrives with the same PDF URL
  it('a sheet whose floors arrive after its pages were told still knows its storey drawings', () => {
    const modul6: PlanDocument = { id: 'modul6', code: 'M6', title: 'Modul 6', subtitle: '', imageUrl: '/plans/modul6.pdf', orientation: 'landscape' }
    const sheetFloors = [
      { page: 0, index: 0, name: 'EG', clip: [0, 0, 0.5, 1] as [number, number, number, number] },
      { page: 0, index: 1, name: '1OG', clip: [0.5, 0, 1, 1] as [number, number, number, number] },
    ]
    const f: BoardAnno = { id: 'f1', kind: 'symbol', x: 0.49, y: 0.5, symbol: 'VKF Feuer', label: 'Feuer', storey: 0 }
    const keysRef: Keys = { current: null }
    const onChange = vi.fn()
    const board = (floors?: typeof sheetFloors) => <Whiteboard
      plans={[modul6]} activeId="modul6" annos={[f]} onChange={onChange} sheetFloors={floors}
      building={null} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
      sym={sym} onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={null} keysRef={keysRef}
    />
    const { container, rerender } = render(board())
    rerender(board(sheetFloors))
    mouseDown(container.querySelector('.wb-symbol')!)
    act(() => { keysRef.current!.duplicate() })
    expect(out(onChange).find((a) => a.id !== 'f1')).toMatchObject({ x: 0.51, storey: 1 })
  })

  it('stays out of a Mehrfach group and off a read-only sheet — as on the Karte', () => {
    const { container, onChange, keysRef } = withKeys([line, box])
    armMehrfach()
    const stage = container.querySelector('.wb-stage > div')!
    mouseDown(stage, { clientX: 0, clientY: 0, pointerId: 1 })
    fireEvent.pointerMove(stage, { clientX: 400, clientY: 400, pointerId: 1 })
    fireEvent.pointerUp(stage, { clientX: 400, clientY: 400, pointerId: 1 })
    act(() => { keysRef.current!.duplicate() })
    expect(onChange).not.toHaveBeenCalled()

    cleanup()
    const ro = withKeys([line], { readOnly: true, focus: { x: 0.5, y: 0.5, floor: 0, annoId: 'l1', nonce: 1 } })
    act(() => { ro.keysRef.current!.duplicate() })
    expect(ro.onChange).not.toHaveBeenCalled()
  })
})

// The surfaced Einsatzplan can belong to the NEAREST object, not to the Einsatzadresse (14.09.):
// the chip turns amber and a banner says both addresses once per Einsatz and object.
describe('the nearby-object warning', () => {
  const modul: PlanDocument = { id: 'modul2', code: 'M2', title: 'Modul 2', subtitle: '', imageUrl: '', orientation: 'landscape' }
  const renderNearby = (onObjectSwitch?: () => void) => render(<Whiteboard
    plans={[modul, tafel]} activeId="modul2" annos={[]} onChange={() => {}}
    building={null} onSelectBuilding={() => {}} onBuildingFace={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
    slimTools sym={sym} onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={null}
    objectAddress="Hohestrasse 134" objectNearby={{ distanceM: 80, objectId: 'obj1' }}
    incidentId="inc1" incidentAddress="Hohestrasse 136" onObjectSwitch={onObjectSwitch}
  />)

  // jsdom exposes localStorage as a getter-only accessor here – the ErrorBoundary test's stub
  beforeEach(() => {
    const store = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => void store.set(k, String(v)),
        removeItem: (k: string) => void store.delete(k),
        clear: () => store.clear(),
        key: (i: number) => [...store.keys()][i] ?? null,
        get length() { return store.size },
      } as Storage,
    })
  })

  it('shows the amber chip with the distance and the banner with both addresses', () => {
    const onObjectSwitch = vi.fn()
    renderNearby(onObjectSwitch)
    const chip = screen.getByRole('button', { name: /Nächstes Objekt in 80 m – nicht die Einsatzadresse/ })
    expect(chip.className).toContain('wb-object-nearby')
    expect(chip.textContent).toContain('Hohestrasse 134 · 80 m entfernt')
    const banner = screen.getByRole('status')
    expect(banner.textContent).toContain('Einsatz: Hohestrasse 136 · Plan: Hohestrasse 134 (80 m)')
    fireEvent.click(within(banner).getByRole('button', { name: 'Anderes Objekt wählen' }))
    expect(onObjectSwitch).toHaveBeenCalled()
  })

  it('✕ dismisses the banner for this Einsatz and object – the chip stays', () => {
    const { unmount } = renderNearby()
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Schliessen' }))
    expect(screen.queryByRole('status')).toBeNull()
    // with no sheet and no picker behind it the chip is a read-out (ELEM.3), and it stays
    expect(screen.getByLabelText(/Nächstes Objekt in 80 m/).tagName).toBe('SPAN')
    unmount()
    renderNearby()
    expect(screen.queryByRole('status')).toBeNull()
  })
})

// A Geschossplan lies on its page the way the architect's sheet happened to lie. Since 16.09.2026
// it turns like a picked outline does – same dial, same popover, same re-glue of the ink.
describe('drehen · Gebäude aus Geschossplänen', () => {
  const packBuilding: BuildingDoc = { ...aBuilding, ring: [], rings: [], ringAspect: 0.4, floors: [0, 1], pack: { aspect: 1.4 } }

  // the north dial is the one door to the popover (the rail's tile went 29.09.2026, sweep K6)
  const turn = () => screen.getByRole('button', { name: 'Gebäude drehen' })

  it('offers the turn control on a pack, where a plain outline has nothing to straighten', () => {
    renderBoard('gebaeude', [], false, packBuilding)
    expect(turn()).toBeTruthy()
  })

  // ⚠️ honesty: the page's bearing is only known from an approved map fit. Without one the dial
  // must not point anywhere — it wears the turn arrow and says why.
  it('claims no north while the pack is not linked to the map', () => {
    renderBoard('gebaeude', [], false, packBuilding)
    fireEvent.click(turn())
    expect(screen.getByRole('button', { name: 'Wie gezeichnet' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Norden oben' })).toBeNull()
  })

  it('a footprint stack keeps «Norden oben» and never offers «Wie gezeichnet»', () => {
    renderBoard('gebaeude', [], false, { ...aBuilding, src: [[[0, 0], [1, 0], [1, 0.3], [0, 0.3]]], orientDeg: 30, viewDeg: 30 })
    fireEvent.click(turn())
    expect(screen.getByRole('button', { name: 'Norden oben' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Wie gezeichnet' })).toBeNull()
  })
})

// Field report 24.09.2026 (iPad): «clicking the north indicator in Gebäude doesn't always toggle
// the rotation – in fact pretty rarely». The dial sat INSIDE the board's canvas then (it is in the
// rail's footer since 20.10.2026, and these presses still have to hold), and the canvas
// answers every pointerdown with a one-finger pan that takes pointer capture — so the release,
// and with it the click, landed on the canvas and never on the dial (nor, through the portal's
// React bubbling, on the popover's «Norden oben»). jsdom neither captures nor retargets, so
// `press` does what a browser does: whoever took capture receives the up, and the click goes to
// the nearest common ancestor of the down and up targets (UI Events) — for a mouse that is Blink's
// behaviour in the probe, and the iPad showed the same for taps. A touch that travels is no tap.
describe('the Gebäude north dial answers one tap, every time', () => {
  const footprint: BuildingDoc = { ...aBuilding, src: [[[0, 0], [1, 0], [1, 0.3], [0, 0.3]]], orientDeg: 30, viewDeg: 30 }
  const TURN = appConfig.copy.whiteboard.orientMenuTitle

  beforeEach(() => {
    // a measured viewport, or the board has no size and a turn has nothing to re-glue into
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(800)
  })
  afterEach(() => { vi.restoreAllMocks() })

  const renderStack = () => {
    const onReorient = vi.fn()
    const { container } = render(<Whiteboard
      plans={[umrisse, gebaeudeDoc, tafel]} activeId="gebaeude" annos={[]} onChange={() => {}}
      building={footprint} onSelectBuilding={() => {}} onBuildingFace={() => {}} onReorient={onReorient}
      onAddFloor={() => {}} onRemoveFloor={() => {}} slimTools sym={sym} onRecent={() => {}} log={() => {}}
      hist={{}} setHist={() => {}} focus={null}
    />)
    const canvas = container.querySelector('.wb-canvas')!
    // the dial, in the rail's view bar (UX sweep M7, 20.10.2026 – it was on the canvas, top-right;
    // the rail's footer until the bar took the view controls, staging review 06.11.2026)
    const dial = () => within(container.querySelector('.view-bar') as HTMLElement).getByRole('button', { name: TURN })
    return { onReorient, canvas, dial }
  }
  const isOpen = (dial: HTMLElement) => dial.getAttribute('aria-expanded') === 'true'

  // sweep K6 (29.09.2026): a second compass tile opened the same popover a second way. Since
  // 20.10.2026 (M7) the one door sits where the Karte's compass does – in the rail's view bar – and
  // the viewport's corner is empty.
  it('is the ONLY door, in the view bar like the Karte’s compass', () => {
    const { dial, canvas } = renderStack()
    expect(dial().closest('.view-bar')).toBeTruthy()
    // …with the rest of the Plan's view controls, none of them left in the tool rail
    const bar = within(document.querySelector('.view-bar') as HTMLElement)
    for (const name of [appConfig.copy.nav.fit, appConfig.copy.nav.zoomOut, appConfig.copy.nav.zoomIn]) expect(bar.getByRole('button', { name })).toBeTruthy()
    expect(document.querySelector('.wb-tools .vrail-nbtn')).toBeNull()
    // Einpassen wears its key, as the rail's tools wear theirs (lib/hotkeys · FIT_KEY)
    expect(bar.getByRole('button', { name: appConfig.copy.nav.fit }).querySelector('.rail-key')?.textContent).toBe('0')
    expect(screen.getAllByRole('button', { name: TURN })).toHaveLength(1)
    expect(within(canvas as HTMLElement).queryByRole('img', { name: appConfig.copy.whiteboard.northTitle })).toBeNull()
  })

  // …and a plan with no rail at all (a replay) keeps the SAME view bar in the same corner, the dial
  // a read-out in it beside «Einpassen» (owner, Üben feedback 27.11.2026: «every UI has the core
  // elements at the same place» – they floated top right, the dial a chip under them)
  it('without a rail (a replay) it stays a read-out, in the same view bar', () => {
    const { container } = render(<Whiteboard
      plans={[umrisse, gebaeudeDoc, tafel]} activeId="gebaeude" annos={[]} onChange={() => {}}
      building={footprint} onSelectBuilding={() => {}} onBuildingFace={() => {}} onReorient={() => {}}
      onAddFloor={() => {}} onRemoveFloor={() => {}} readOnly sym={sym} onRecent={() => {}} log={() => {}}
      hist={{}} setHist={() => {}} focus={null}
    />)
    expect(container.querySelector('.wb-tools')).toBeNull()
    const bar = within(container.querySelector('.view-bar') as HTMLElement)
    expect(bar.getByRole('img', { name: appConfig.copy.whiteboard.northTitle })).toBeTruthy()
    expect(bar.getByRole('button', { name: appConfig.copy.nav.fit })).toBeTruthy()
    // + − stay on touch here (no .vrail-zoom, which hides them on a coarse pointer): the Karte &
    // Objekte plan reader keeps «Einpassen + −» (owner pick 25.11.2026)
    for (const name of [appConfig.copy.nav.zoomIn, appConfig.copy.nav.zoomOut]) {
      expect(bar.getByRole('button', { name }).classList.contains('vrail-zoom')).toBe(false)
    }
    // …beside the rail's, never in the canvas: a press there bubbles into the board's pan, which
    // captures the pointer and takes the click from «Einpassen»
    expect(container.querySelector('.wb-canvas .view-bar')).toBeNull()
    expect(screen.queryByRole('button', { name: TURN })).toBeNull()
  })

  const commonAncestor = (a: Element, b: Element) => {
    let n: Element | null = a
    while (n && !n.contains(b)) n = n.parentElement
    return n ?? document.body
  }
  /** One press as a browser delivers it. `upOn` is where a mouse is released; `travel` px of
   *  movement between down and up (a touch past the tap slop fires no click at all). */
  const press = (down: Element, pointerType: 'touch' | 'mouse', { upOn = down, travel = 0 }: { upOn?: Element; travel?: number } = {}) => {
    const cap: { el: Element | null } = { el: null }
    const spy = vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(function (this: Element) { cap.el = this })
    try {
      const at = { pointerId: 7, pointerType, isPrimary: true, button: 0, clientY: 100 }
      mouseDown(down, { ...at, clientX: 100 })
      if (travel) fireEvent.pointerMove(cap.el ?? down, { ...at, clientX: 100 + travel })
      // a touch is implicitly captured by what it went down on; a mouse lands where it is released
      const up = cap.el ?? (pointerType === 'touch' ? down : upOn)
      fireEvent.pointerUp(up, { ...at, clientX: 100 + travel })
      if (pointerType === 'touch' && travel > 10) return
      fireEvent.click(commonAncestor(down, up), { button: 0, detail: 1 })
    } finally { spy.mockRestore() }
  }
  // the needle inside the button is what a finger actually lands on
  const glyph = (dial: HTMLElement) => dial.querySelector('path') ?? dial

  it('opens on a touch tap and closes on the next', () => {
    const { dial } = renderStack()
    press(glyph(dial()), 'touch')
    expect(isOpen(dial())).toBe(true)
    expect(screen.getByRole('button', { name: 'Norden oben' })).toBeTruthy()
    press(glyph(dial()), 'touch')
    expect(isOpen(dial())).toBe(false)
  })

  it('opens on a mouse click and closes on the next', () => {
    const { dial } = renderStack()
    press(glyph(dial()), 'mouse')
    expect(isOpen(dial())).toBe(true)
    press(glyph(dial()), 'mouse')
    expect(isOpen(dial())).toBe(false)
  })

  it('20 rapid taps, touch and mouse alternating, toggle 20 times and end closed', () => {
    const { dial } = renderStack()
    for (let i = 0; i < 20; i++) {
      press(glyph(dial()), i % 2 ? 'mouse' : 'touch')
      expect(isOpen(dial())).toBe(i % 2 === 0)
    }
    expect(isOpen(dial())).toBe(false)
  })

  // the actual turn lives one tap further in — the popover is portalled, but its presses bubble
  // through the React tree to the same canvas
  it.each(['touch', 'mouse'] as const)('«Norden oben» turns the building on a %s press', (how) => {
    const { dial, onReorient } = renderStack()
    press(glyph(dial()), how)
    press(screen.getByRole('button', { name: 'Norden oben' }), how)
    expect(onReorient).toHaveBeenCalledOnce()
    expect(onReorient.mock.calls[0][0]).toMatchObject({ viewDeg: 0, northUp: true })
  })

  // hunt 24.11.2026, frontend-state F3: the re-glued marks and the turned footprint were two ↶
  // steps, so one ↶ put the footprint back under marks still turned for the new view
  it('a turn writes its re-glued marks and the footprint inside ONE history group', () => {
    const order: string[] = []
    const mark: BoardAnno = { id: 'n1', kind: 'text', x: 0.2, y: 0.1, floor: 0, text: 'Hier' }
    render(<Whiteboard
      plans={[umrisse, gebaeudeDoc, tafel]} activeId="gebaeude" annos={[mark]} onChange={() => { order.push('marks') }}
      building={footprint} onSelectBuilding={() => {}} onBuildingFace={() => {}} onReorient={() => { order.push('footprint') }}
      historyGroup={() => { order.push('open'); return () => { order.push('close') } }}
      onAddFloor={() => {}} onRemoveFloor={() => {}} slimTools sym={sym} onRecent={() => {}} log={() => {}}
      hist={{}} setHist={() => {}} focus={null}
    />)
    const dial = within(document.querySelector('.view-bar') as HTMLElement).getByRole('button', { name: TURN })
    press(glyph(dial), 'mouse')
    press(screen.getByRole('button', { name: 'Norden oben' }), 'mouse')
    expect(order).toEqual(['open', 'marks', 'footprint', 'close'])
  })

  it('a drag that starts on the dial is no tap: it neither opens nor closes the popover', () => {
    const { dial, canvas } = renderStack()
    press(glyph(dial()), 'touch', { travel: 40 })
    expect(isOpen(dial())).toBe(false)
    press(glyph(dial()), 'mouse', { upOn: canvas, travel: 40 })
    expect(isOpen(dial())).toBe(false)
    // …and an open popover is not closed by one either
    press(glyph(dial()), 'touch')
    press(glyph(dial()), 'touch', { travel: 40 })
    expect(isOpen(dial())).toBe(true)
  })
})

// ⚠️ A Leitung drawn on the stack stamps its storey into EVERY VERTEX (pts[i][2]), and the
// renderer reads the point before the anno — so the detail sheet's «Geschoss» stepper, which
// patched `anno.floor` alone, moved nothing at all (Bastian, 17.09.2026).
describe('das Geschoss einer Leitung ändern', () => {
  const hose = (floor: number): BoardAnno => ({
    id: 'l1', kind: 'draw', color: '#1f6feb', width: 5, floor,
    pts: [[0.3, 0.4, floor], [0.6, 0.5, floor]],
  })
  const stepUp = () => {
    const step = screen.getByRole('group', { name: appConfig.copy.drawingEditor.floorTag })
    // ⚠️ the stepper repeats on HOLD, so its ± are pointer buttons, not click handlers
    const more = within(step).getByRole('button', { name: appConfig.copy.stepper.more })
    mouseDown(more, { pointerId: 1 })
    fireEvent.pointerUp(more, { pointerId: 1 })
  }
  // ⚠️ a line whose vertices sit on different storeys is drawn as one run PER storey, and a run
  // of a single vertex is a dot — so the tappable ink is a circle there, not a polyline
  const select = () => {
    const hit = document.querySelector('.wb-ink-svg polyline[style], .wb-ink-svg circle[style]')!
    mouseDown(hit, { pointerId: 1, clientX: 10, clientY: 10 })
  }

  it('moves every vertex, so the hose actually changes storey', () => {
    const { onChange } = renderBoard('gebaeude', [hose(0)], false, { ...aBuilding, floors: [0, 1, 2], pack: { aspect: 1 } })
    select()
    stepUp()

    const saved = onChange.mock.lastCall?.[0]?.find((a: BoardAnno) => a.id === 'l1')
    expect(saved?.pts?.map((p: number[]) => p[2])).toEqual([1, 1])
    expect(saved?.floor).toBe(1)
  })

  // …and a Leitung that climbs keeps its climb: both ends move by the same step
  it('shifts a storey-crossing line instead of flattening it', () => {
    const climbing: BoardAnno = { ...hose(0), pts: [[0.3, 0.4, 0], [0.6, 0.5, 1]] }
    const { onChange } = renderBoard('gebaeude', [climbing], false, { ...aBuilding, floors: [0, 1, 2], pack: { aspect: 1 } })
    select()
    stepUp()

    const saved = onChange.mock.lastCall?.[0]?.find((a: BoardAnno) => a.id === 'l1')
    expect(saved?.pts?.map((p: number[]) => p[2])).toEqual([1, 2])
  })
})

// The stack draws its symbols on the Lage's floor (lib/mapView · SYM_MIN): the board slider's 0.7
// default is sized for Modul sheets and took them to ~20 px, under their own caption plates.
describe('symbol size on the Gebäude stack', () => {
  const pin: BoardAnno = { id: 's1', kind: 'symbol', symbol: 'P', x: 0.5, y: 0.5, floor: 0 }
  const drawnPx = (symMul: number) => {
    const { container } = render(<Whiteboard
      plans={[gebaeudeDoc]} activeId="gebaeude" annos={[pin]} onChange={() => {}} symMul={symMul}
      building={aBuilding} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
      sym={sym} onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={null}
    />)
    const px = parseFloat(container.querySelector<HTMLElement>('.ts-plan')!.style.width)
    cleanup()
    return px
  }

  it('never draws under the Lage floor, and still grows with the slider', () => {
    expect(drawnPx(0.7)).toBe(28)
    expect(drawnPx(1.5)).toBe(42)
  })
})

// Folding a storey away is a way of LOOKING at the stack (16.09.2026): it never touches the
// document, so it is offered on prepared packs and on read-only surfaces too — and the strip it
// leaves behind is the whole way back.
describe('ein Geschoss ausblenden', () => {
  const tiles = () => document.querySelectorAll('.wb-floor')
  // the storey's acts live in its LABEL's menu since 29.09.2026 (sweep K5) — no eye on the canvas
  const labelOf = (tile: Element) => within(tile as HTMLElement).queryByRole('button', { name: /ausblenden/ })
  const eyeOf = (tile: Element) => {
    fireEvent.click(labelOf(tile)!)
    return screen.getByRole('menuitem', { name: appConfig.copy.whiteboard.floorHideShort })
  }

  it('folds the tapped storey into a strip and brings it back from there', () => {
    renderBoard('gebaeude', [], false, { ...aBuilding, floors: [-1, 0, 1], pack: { aspect: 1 } })
    expect(tiles()).toHaveLength(3)

    fireEvent.click(eyeOf(tiles()[0])) // top tile = the highest storey
    expect(tiles()).toHaveLength(2)
    const strip = document.querySelector('.wb-floor-folded')!
    expect(strip.textContent).toContain('ausgeblendet')

    fireEvent.click(strip)
    expect(tiles()).toHaveLength(3)
    expect(document.querySelector('.wb-floor-folded')).toBeNull()
  })

  // no height to spare for them above and below (lib/whiteboard · besideInsets)
  it('stands «+ OG» and «+ UG» beside the stack on a phone held sideways, not in the Wiedergabe', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }))
    const adds = (extra: Partial<React.ComponentProps<typeof Whiteboard>>) => {
      const { container, unmount } = renderPlan([], { plans: [gebaeudeDoc], activeId: 'gebaeude', building: { ...aBuilding, floors: [0, 1] }, ...extra })
      const seen = [...container.querySelectorAll('.wb-floor-add')].map((b) => b.classList.contains('wb-floor-beside'))
      unmount()
      return seen
    }
    const seen = { sideways: adds({ planHead: true }), replay: adds({ planHead: true, replay: true }) }
    vi.unstubAllGlobals()
    expect(seen).toEqual({ sideways: [true, true], replay: [false, false] })
  })

  it('comes back when a Trupp is set onto the folded storey, not for one that stood there, nor in the Wiedergabe', () => {
    const chip = (id: string): BoardAnno => ({ id, kind: 'resource', text: id, x: 0.5, y: 0.5, floor: 0 })
    const board = (annos: BoardAnno[], replay = false) => (
      <Whiteboard plans={[gebaeudeDoc]} activeId="gebaeude" annos={annos} onChange={() => {}} building={{ ...aBuilding, floors: [0, 1] }}
        onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}} sym={sym} onRecent={() => {}} log={() => {}}
        hist={{}} setHist={() => {}} focus={null} replay={replay} incidentId="unfold" />
    )
    saveHiddenFloors('unfold', [0])
    const { rerender } = render(board([chip('a')], true))
    expect(tiles()).toHaveLength(1)
    rerender(board([chip('a'), chip('b')], true))
    expect(tiles()).toHaveLength(1)
    // leaving the Wiedergabe only takes the first look
    rerender(board([chip('a'), chip('b')]))
    expect(tiles()).toHaveLength(1)
    rerender(board([chip('a'), chip('b'), chip('c')]))
    expect(tiles()).toHaveLength(2)
    expect(loadHiddenFloors('unfold')).toEqual([])
  })

  // ⚠️ the guard: a stack with no tile has nothing left to tap, and the way back would be gone
  it('refuses to fold the last visible storey away', () => {
    renderBoard('gebaeude', [], false, aBuilding) // one storey
    expect(tiles()).toHaveLength(1)
    expect(labelOf(tiles()[0])).toBeNull()
  })

  it('the label shows the word only, and brings the signed chip back only for a custom name', () => {
    renderBoard('gebaeude', [], false, { ...aBuilding, floors: [0, 1, 2], floorNames: { '2': 'Hauptebene' } })
    const [top, mid] = [...tiles()] as HTMLElement[]
    expect(top.querySelector('.wb-floor-label')!.textContent).toBe('+2Hauptebene')
    expect(mid.querySelector('.wb-floor-label')!.textContent).toBe('1. OG')
    // no bin and no eye on the canvas — the delete is the menu's danger row
    expect(document.querySelector('.wb-floor-x, .wb-floor-eye')).toBeNull()
    fireEvent.click(labelOf(mid)!)
    const del = screen.getByRole('menuitem', { name: appConfig.copy.whiteboard.removeFloor })
    expect(del.className).toContain('ui-menu-danger')
  })

  it('is offered on a read-only surface as well — it changes nothing about the Einsatz', () => {
    renderBoard('gebaeude', [], true, { ...aBuilding, floors: [0, 1], pack: { aspect: 1 } })
    expect(eyeOf(tiles()[0])).toBeTruthy()
  })

  // ⚠️ on a narrow tile (a zoomed-out stack on a phone) the container query in 09-whiteboard.css
  // drops BOTH eye affordances — the headers' «Geschoss ausblenden» and the strip's «einblenden»
  // word — so the way back is the strip itself. It is therefore one button over the whole row,
  // named after the storey it restores; nothing inside it may be the only target.
  it('the whole strip is the button back, and it names the storey it brings back', () => {
    renderBoard('gebaeude', [], false, { ...aBuilding, floors: [-1, 0, 1], pack: { aspect: 1 } })
    fireEvent.click(eyeOf(tiles()[0])) // fold the highest storey away

    const strip = screen.getByRole('button', { name: `1. OG ${appConfig.copy.whiteboard.floorShow}` })
    expect(strip.classList.contains('wb-floor-folded')).toBe(true)
    expect(within(strip).queryAllByRole('button')).toHaveLength(0)

    fireEvent.click(strip)
    expect(tiles()).toHaveLength(3)
  })
})

describe('prepared Gebäude floors and shared symbol instances', () => {
  it('prepared floors expose no add or delete controls', () => {
    renderBoard('gebaeude', [], false, { ...aBuilding, floors: [-1, 0, 1], pack: { aspect: 1 } })
    expect(document.querySelector('.wb-floor-x')).toBeNull()
    expect(document.querySelector('.wb-floor-add')).toBeNull()
  })
  it('every instance is fully selectable and none is rendered outside its range', () => {
    renderBoard('gebaeude', [{ id: 'fire', kind: 'symbol', symbol: 'VKF Feuer', x: .5, y: .5, floor: 0, floorFrom: 1, floorTo: 2 }], false, { ...aBuilding, floors: [0, 1, 2] })
    const instances = document.querySelectorAll('.wb-anno.wb-symbol')
    expect(instances).toHaveLength(2)
    for (const instance of instances) {
      expect(instance.getAttribute('aria-hidden')).not.toBe('true')
      mouseDown(instance, { pointerId: 1, clientX: 100, clientY: 100 })
      expect(instance.classList.contains('sel')).toBe(true)
    }
    expect(document.querySelector('.wb-span-copy')).toBeNull()
  })
})

// ── One gesture, one step: the vertex, grow, climb and rotor gestures (23.09.2026) ─────────
// Pinned before those handlers leave this file for their own hooks (useWbVertexEdit ·
// useWbRotor): the contract is what a gesture WRITES — how many undo steps (a pushPast is one
// `onCheckpoint`), how many audit events, and the exact numbers the maths lands on for a fixed
// pointer path. A CONTROLLED harness, so the board reads back what it wrote exactly as it does
// under IncidentWorkspace — and the one ↶ is proven by pressing it.
describe('gesture contracts of the plan surface', () => {
  const W = appConfig.copy.whiteboard
  beforeEach(() => {
    ui.toasts.length = 0
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(400)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400)
  })
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

  type Fn = (...args: unknown[]) => void
  type Spies = { onChange: Mock<Fn>; onCheckpoint: Mock<Fn>; emit: Mock<Fn> }
  const history = { current: null as { undo: (expect?: string) => boolean; redo: (expect?: string) => boolean } | null }
  const latest = { annos: [] as BoardAnno[] }
  function Controlled({ initial, spies, extra }: { initial: BoardAnno[]; spies: Spies; extra: Partial<React.ComponentProps<typeof Whiteboard>> }) {
    const [annos, setAnnos] = useState(initial)
    const [hist, setHist] = useState({})
    latest.annos = annos
    return <Whiteboard
      plans={[tafel, gebaeudeDoc]} activeId="tafel" annos={annos}
      onChange={(n) => { spies.onChange(n); setAnnos(n) }}
      building={null} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
      sym={sym} onRecent={() => {}} log={() => {}} hist={hist} setHist={setHist} focus={null}
      onCheckpoint={spies.onCheckpoint} emit={spies.emit} historyRef={history}
      {...extra}
    />
  }
  const mount = (initial: BoardAnno[], extra: Partial<React.ComponentProps<typeof Whiteboard>> = {}) => {
    const spies: Spies = { onChange: vi.fn<Fn>(), onCheckpoint: vi.fn<Fn>(), emit: vi.fn<Fn>() }
    const utils = render(<Controlled initial={initial} spies={spies} extra={extra} />)
    return { ...utils, ...spies }
  }
  const focused = (annoId: string) => ({ x: 0.5, y: 0.5, floor: 0, annoId, nonce: 1 })
  const edits = (emit: Mock<Fn>) => emit.mock.calls.filter((c) => c[0] === 'board.edit')
  const find = (id: string) => latest.annos.find((a) => a.id === id)!
  const drag = (el: Element, path: [number, number][]) => {
    const [first, ...rest] = path
    mouseDown(el, { clientX: first[0], clientY: first[1], pointerId: 1 })
    for (const [x, y] of rest) fireEvent.pointerMove(el, { clientX: x, clientY: y, pointerId: 1 })
    const last = path[path.length - 1]
    fireEvent.pointerUp(el, { clientX: last[0], clientY: last[1], pointerId: 1 })
  }

  const three: BoardAnno = { id: 'l1', kind: 'draw', pts: [[0.2, 0.2, 0], [0.5, 0.5, 0], [0.8, 0.8, 0]], floor: 0 }

  it('a vertex drag is ONE undo step and ONE board.edit, carrying the final points', () => {
    const { container, onCheckpoint, emit } = mount([three], { focus: focused('l1') })
    const grip = container.querySelectorAll('.wb-vertex')[1]
    drag(grip, [[200, 200], [220, 200], [240, 180], [260, 160]])
    expect(onCheckpoint).toHaveBeenCalledTimes(1)
    expect(edits(emit)).toHaveLength(1)
    expect(find('l1').pts![1][0]).toBeCloseTo(0.65, 6)
    expect(find('l1').pts![1][1]).toBeCloseTo(0.4, 6)
    expect(edits(emit)[0][1]).toEqual({ id: 'l1', planId: 'tafel', patch: { pts: find('l1').pts } })
    act(() => history.current!.undo())
    expect(find('l1').pts).toEqual(three.pts)
  })

  it('an endpoint drag that docks on nothing is one step too — the magnetic path', () => {
    const { container, onCheckpoint, emit } = mount([three], { focus: focused('l1') })
    const grip = container.querySelectorAll('.wb-vertex')[0]
    drag(grip, [[80, 80], [60, 80], [40, 80]])
    expect(onCheckpoint).toHaveBeenCalledTimes(1)
    expect(edits(emit)).toHaveLength(1)
    expect(find('l1').pts![0].slice(0, 2)).toEqual([0.1, 0.2])
    expect(find('l1').startAttachment).toBeUndefined()
  })

  it('«+» inserts at idx + 1 and the same press drags it — one step, one board.edit', () => {
    const { container, onCheckpoint, emit } = mount([three], { focus: focused('l1') })
    const plus = container.querySelectorAll('.wb-vins')[0]
    drag(plus, [[140, 140], [140, 100], [120, 100]])
    expect(onCheckpoint).toHaveBeenCalledTimes(1)
    expect(edits(emit)).toHaveLength(1)
    const pts = find('l1').pts!
    expect(pts).toHaveLength(4)
    expect(pts[1][0]).toBeCloseTo(0.3, 6)
    expect(pts[1][1]).toBeCloseTo(0.25, 6)
    expect(pts[1][2]).toBe(0)
    act(() => history.current!.undo())
    expect(find('l1').pts).toEqual(three.pts)
  })

  it('a vertex delete refuses at the minimum — a Linie keeps 2 points', () => {
    const { container, onChange } = mount([line], { focus: focused('l1') })
    fireEvent.contextMenu(container.querySelectorAll('.wb-vertex')[0])
    expect(onChange).not.toHaveBeenCalled()
  })

  it('a vertex delete refuses at the minimum — a Fläche keeps 3 points', () => {
    const area: BoardAnno = { id: 'a1', kind: 'area', pts: [[0.2, 0.2, 0], [0.8, 0.2, 0], [0.5, 0.8, 0]], floor: 0 }
    const { container, onChange } = mount([area], { focus: focused('a1') })
    fireEvent.contextMenu(container.querySelectorAll('.wb-vertex')[0])
    expect(onChange).not.toHaveBeenCalled()
  })

  it('a held vertex above the minimum goes — one commit, one step', () => {
    vi.useFakeTimers()
    const { container, onCheckpoint } = mount([three], { focus: focused('l1') })
    const grip = container.querySelectorAll('.wb-vertex')[1]
    mouseDown(grip, { clientX: 200, clientY: 200, pointerId: 1 })
    act(() => { vi.advanceTimersByTime(NODE_HOLD_FIRE_MS + 50) })
    fireEvent.pointerUp(grip, { clientX: 200, clientY: 200, pointerId: 1 })
    expect(find('l1').pts).toEqual([[0.2, 0.2, 0], [0.8, 0.8, 0]])
    expect(onCheckpoint).toHaveBeenCalledTimes(1)
  })

  // ── the Gebäude Grundriss (27.10.2026, lib/grundriss): a Durchgang rides on its Wand, a stroke
  // dropped on another storey tile goes there, «Kopieren nach …» – each ONE step
  describe('Grundriss on the storey stack', () => {
    const twoStoreys = { activeId: 'gebaeude', plans: [tafel, gebaeudeDoc], building: { ...aBuilding, floors: [0, 1] } }
    // the board is 400 × 400: storey 1 is the top tile (y 0–200), the EG the bottom one (200–400)
    const wand: BoardAnno = { id: 'w1', kind: 'draw', role: 'wand', floor: 0, pts: [[0.2, 0.5], [0.8, 0.5]] }
    const tuer: BoardAnno = { id: 'd1', kind: 'symbol', symbol: 'GB Ture Durchgang', x: 0.4, y: 0.5, floor: 0, rotation: 0, onWall: 'w1' }

    it('a Wand dragged onto the storey above goes there with its Durchgang – one step', () => {
      const { container, onCheckpoint } = mount([wand, tuer], twoStoreys)
      const hit = container.querySelector('polyline[stroke="transparent"]')!
      // +0.2 across: both ends land well clear of the building outline (≈19 board px on the
      // ~94 px wide stack this canvas fits, past the 14 px pull), so nothing snaps (round 3) and
      // the drop is exact
      drag(hit, [[200, 300], [200, 250], [280, 100]])
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
      expect(find('w1').floor).toBe(1)
      expect(find('w1').pts![0][0]).toBeCloseTo(0.4, 6)
      expect(find('w1').pts![0][1]).toBeCloseTo(0.5, 6)
      expect(find('d1')).toMatchObject({ floor: 1, onWall: 'w1' })
      expect(find('d1').x).toBeCloseTo(0.6, 6)
      act(() => history.current!.undo())
      expect(find('w1')).toEqual(wand)
      expect(find('d1')).toEqual(tuer)
    })

    // third review of #904 (29.11.2026): the moves add up (Whiteboard · showDrag), and each one
    // compared its storey with the last RENDER – a Wand dragged upstairs and back before React drew
    // the crossing kept the 1. OG: its points back on the EG, its floor and its board.move upstairs
    it('a Wand dragged onto the storey above and back before a render lands on its own storey', () => {
      const { container, emit } = mount([wand], twoStoreys)
      const hit = container.querySelector('polyline[stroke="transparent"]')!
      mouseDown(hit, { clientX: 200, clientY: 300, pointerId: 1 })
      fireEvent.pointerMove(hit, { clientX: 200, clientY: 250, pointerId: 1 })
      act(() => {
        fireEvent.pointerMove(hit, { clientX: 280, clientY: 100, pointerId: 1 }) // the 1. OG's tile
        fireEvent.pointerMove(hit, { clientX: 280, clientY: 300, pointerId: 1 }) // back on the EG's
        fireEvent.pointerUp(hit, { clientX: 280, clientY: 300, pointerId: 1 })
      })
      expect(find('w1').floor).toBe(0)
      expect(find('w1').pts![0][1]).toBeCloseTo(0.5, 6)
      expect(emit.mock.calls.find(([op]) => op === 'board.move')?.[1]).toMatchObject({ id: 'w1', floor: 0 })
    })

    it('reshaping a Wand re-seats its Durchgang and logs the seat for the replay', () => {
      const { container, onCheckpoint, emit } = mount([wand, tuer], { ...twoStoreys, focus: focused('w1') })
      drag(container.querySelectorAll('.wb-vertex')[0], [[80, 300], [80, 320], [80, 340]])
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
      expect(find('d1').rotation).not.toBe(0)
      expect(edits(emit).map((c) => (c[1] as { id: string }).id)).toEqual(['w1', 'd1'])
      expect(edits(emit)[1][1]).toMatchObject({ patch: { x: find('d1').x, y: find('d1').y, rotation: find('d1').rotation } })
    })

    // round 3: a Wand MOVED whole lands on what it is moved next to – rigidly, ring shown
    it('a Wand moved whole next to another Wand lands on it, shape kept, ring shown while it moves', () => {
      const short: BoardAnno = { id: 'w1', kind: 'draw', role: 'wand', floor: 0, pts: [[0.2, 0.5, 0], [0.4, 0.5, 0]] }
      const cross: BoardAnno = { id: 'w3', kind: 'draw', role: 'wand', floor: 0, pts: [[0.6, 0.2, 0], [0.6, 0.8, 0]] }
      const { container } = mount([short, cross], twoStoreys)
      const hit = container.querySelector('polyline[stroke="transparent"]')!
      mouseDown(hit, { clientX: 120, clientY: 300, pointerId: 1 })
      fireEvent.pointerMove(hit, { clientX: 160, clientY: 302, pointerId: 1 })
      fireEvent.pointerMove(hit, { clientX: 194, clientY: 303, pointerId: 1 }) // right end 6 px short of w3
      expect(container.querySelector('.wb-snap-ring')).not.toBeNull()
      fireEvent.pointerUp(hit, { clientX: 194, clientY: 303, pointerId: 1 })
      const [a, b] = find('w1').pts!
      expect(b[0]).toBeCloseTo(0.6, 6)
      expect(b[0] - a[0]).toBeCloseTo(0.2, 6)
      expect(b[1]).toBeCloseTo(a[1], 6)
      expect(container.querySelector('.wb-snap-ring, .wb-snap-free')).toBeNull()
    })

    it('a Wand corner dragged near another Wand lands on it, level with its neighbour, ring shown while it moves', () => {
      const short: BoardAnno = { id: 'w1', kind: 'draw', role: 'wand', floor: 0, pts: [[0.2, 0.5, 0], [0.4, 0.5, 0]] }
      const cross: BoardAnno = { id: 'w3', kind: 'draw', role: 'wand', floor: 0, pts: [[0.6, 0.2, 0], [0.6, 0.8, 0]] }
      const { container } = mount([short, cross], { ...twoStoreys, focus: focused('w1') })
      const grip = container.querySelectorAll('.wb-vertex')[1]
      mouseDown(grip, { clientX: 160, clientY: 300, pointerId: 1 })
      fireEvent.pointerMove(grip, { clientX: 200, clientY: 302, pointerId: 1 })
      fireEvent.pointerMove(grip, { clientX: 236, clientY: 303, pointerId: 1 })
      expect(container.querySelector('.wb-snap-ring')).not.toBeNull()
      fireEvent.pointerUp(grip, { clientX: 236, clientY: 303, pointerId: 1 })
      const [x, y, f] = find('w1').pts![1]
      expect(x).toBeCloseTo(0.6, 6); expect(y).toBeCloseTo(0.5, 6); expect(f).toBe(0)
      expect(container.querySelector('.wb-snap-ring, .wb-snap-free')).toBeNull()
    })

    it('a Wand in the Grundriss dark is drawn in the theme ink, a recoloured one in its own colour', () => {
      const red: BoardAnno = { ...wand, id: 'w2', color: '#e8392b', pts: [[0.2, 0.3], [0.8, 0.3]] }
      const { container } = mount([{ ...wand, color: appConfig.drawing.colors[4], width: 3 }, red], twoStoreys)
      const strokes = [...container.querySelectorAll('polyline')].map((p) => p.getAttribute('stroke'))
      expect(strokes).toContain('var(--ink-dim)')
      expect(strokes).toContain('#e8392b')
      expect(strokes).not.toContain(appConfig.drawing.colors[4])
    })

    it('a selected Wand has no stair-climb grips – a plain Linie on the stack still does', () => {
      const leitung: BoardAnno = { id: 'l9', kind: 'draw', floor: 0, pts: [[0.1, 0.2], [0.9, 0.2]] }
      const { container } = mount([wand, leitung], { ...twoStoreys, focus: focused('l9') })
      expect(container.querySelectorAll('.wb-climb').length).toBeGreaterThan(0)
      cleanup()
      const again = mount([wand, leitung], { ...twoStoreys, focus: focused('w1') })
      expect(again.container.querySelectorAll('.wb-climb')).toHaveLength(0)
    })

    it('a selected Wand offers no hose fields (Leitung Nr., Typ) – a plain Linie still does', () => {
      const lineNo = appConfig.copy.drawingEditor.lineNo
      const leitung: BoardAnno = { id: 'l9', kind: 'draw', floor: 0, pts: [[0.1, 0.2], [0.9, 0.2]] }
      mount([wand, leitung], { ...twoStoreys, focus: focused('l9') })
      expect(screen.queryAllByText(lineNo).length).toBeGreaterThan(0)
      cleanup()
      mount([wand, leitung], { ...twoStoreys, focus: focused('w1') })
      expect(screen.queryAllByText(lineNo)).toHaveLength(0)
    })

    // round 2 (27.10.2026): «Mehrere platzieren» is the Durchgang's default here, so it stays armed
    // after every tap – Escape and its dock's ✕ must put it down (the Plan's Escape never did)
    it.each(['Escape', '✕'])('%s stops placing Durchgänge', (how) => {
      const gb = { ...sym, ready: true, order: ['Gebäude'], byName: { 'GB Ture Durchgang': '<svg/>' }, symbols: [{ name: 'GB Ture Durchgang', cat: 'Gebäude', svg: '<svg/>' }] }
      const { container } = mount([], { ...twoStoreys, sym: gb })
      fireEvent.click(screen.getByRole('button', { name: 'Symbol' }))
      fireEvent.click(screen.getAllByRole('button', { name: /Durchgang/ })[0])
      expect(screen.getByRole('button', { name: appConfig.copy.keepPlacing }).getAttribute('aria-pressed')).toBe('true')
      if (how === 'Escape') fireEvent.keyDown(window, { key: 'Escape' })
      else fireEvent.click(within(container.querySelector('.wb-dock')!).getByRole('button', { name: appConfig.copy.cancel }))
      expect(container.querySelector('.wb-dock')).toBeNull()
      expect(container.querySelector('.wb-ink')).toBeNull()
    })

    it('deleting a Wand leaves its Durchgang standing free', () => {
      mount([wand, tuer], { ...twoStoreys, focus: focused('w1') })
      fireEvent.keyDown(window, { key: 'Delete' })
      expect(latest.annos.map((a) => a.id)).toEqual(['d1'])
      expect(find('d1').onWall).toBeUndefined()
    })

    it('«Kopieren nach …» copies the storey\'s Grundriss in one step, which ↶ takes back – no toast', async () => {
      const leitung: BoardAnno = { id: 'l9', kind: 'draw', floor: 0, pts: [[0.1, 0.1], [0.9, 0.9]] }
      const gb = { ...sym, symbols: [{ name: 'GB Ture Durchgang', cat: 'Gebäude', svg: '' }] }
      const { container, onCheckpoint } = mount([wand, tuer, leitung], { ...twoStoreys, sym: gb })
      const eg = container.querySelectorAll('.wb-floor')[1]
      fireEvent.click(eg.querySelector('.wb-floor-label')!)
      fireEvent.click(await screen.findByRole('menuitem', { name: appConfig.copy.whiteboard.storeyCopy.menu }))
      fireEvent.click(await screen.findByRole('checkbox', { name: /1\. OG/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Auf 1. OG kopieren' }))
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
      const copies = latest.annos.filter((a) => a.floor === 1)
      expect(copies.map((a) => a.role ?? a.symbol).sort()).toEqual(['GB Ture Durchgang', 'wand'])
      expect(copies.find((a) => a.symbol)!.onWall).toBe(copies.find((a) => a.role)!.id)
      expect(ui.toasts).toEqual([])
      act(() => history.current!.undo())
      expect(latest.annos.filter((a) => a.floor === 1)).toEqual([])
    })

    // round 3: «Art: Linie | Wand» in the line editor
    const art = () => within(screen.getByRole('group', { name: appConfig.copy.drawingEditor.kind }))

    it('«Art: Linie» turns a Wand into a Linie and frees its Durchgang – one step, one board.edit', () => {
      const { onCheckpoint, emit } = mount([{ ...wand, color: appConfig.drawing.colors[4], width: 2 }, tuer], { ...twoStoreys, focus: focused('w1') })
      fireEvent.click(art().getByRole('button', { name: appConfig.copy.drawingEditor.kindLine }))
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
      expect(edits(emit)).toHaveLength(1)
      // the default ink's width back (lead call 28.10.2026) – the Wand's 2 px is no Linie width
      expect(find('w1')).toMatchObject({ role: undefined, color: appConfig.drawing.defaultColor, width: 5, pts: wand.pts })
      expect(find('d1')).toMatchObject({ x: tuer.x, y: tuer.y, onWall: undefined })
      expect(screen.queryAllByText(appConfig.copy.drawingEditor.lineNo).length).toBeGreaterThan(0)
      act(() => history.current!.undo())
      expect(find('w1').role).toBe('wand')
      expect(find('d1').onWall).toBe('w1')
    })

    it('«Wand» is off for a Linie a Trupp is on', () => {
      const leitung: BoardAnno = { id: 'l9', kind: 'draw', floor: 0, pts: [[0.1, 0.2], [0.9, 0.2]], truppId: 't1' }
      const { onChange } = mount([leitung], { ...twoStoreys, focus: focused('l9'), trupps: TRUPPS })
      const toWand = art().getByRole('button', { name: new RegExp(`^${appConfig.copy.drawingEditor.kindWand}`) }) as HTMLButtonElement
      expect(toWand.disabled).toBe(true)
      expect(screen.getByText(appConfig.copy.drawingEditor.kindWandBlocked)).toBeTruthy()
      fireEvent.click(toWand)
      expect(onChange).not.toHaveBeenCalled()
    })
  })

  describe('Verlängern docks only on a closed ring', () => {
    const short: BoardAnno = { id: 'l1', kind: 'draw', pts: [[0.2, 0.2, 0], [0.5, 0.2, 0]], floor: 0 }
    const truck: BoardAnno = { id: 's1', kind: 'symbol', symbol: 'VKF Fahrzeug', x: 0.8, y: 0.2, floor: 0 }
    const growEnd = (c: HTMLElement) => c.querySelectorAll('.wb-grow')[1]

    it('released before the ring closes: the line grows, nothing attaches', () => {
      vi.useFakeTimers()
      const { container, onCheckpoint, emit } = mount([short, truck], { focus: focused('l1') })
      const g = growEnd(container)
      mouseDown(g, { clientX: 230, clientY: 80, pointerId: 1 })
      fireEvent.pointerMove(g, { clientX: 318, clientY: 80, pointerId: 1 })
      act(() => { vi.advanceTimersByTime(100) })
      fireEvent.pointerUp(g, { clientX: 318, clientY: 80, pointerId: 1 })
      const l = find('l1')
      expect(l.pts).toHaveLength(3)
      expect(l.endAttachment).toBeUndefined()
      expect(l.pts![2][0]).toBeCloseTo(318 / 400, 6)
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
      expect(edits(emit)).toHaveLength(1)
    })

    it('held until the ring closes: the new end docks onto the Fahrzeug, still ONE step', () => {
      vi.useFakeTimers()
      const { container, onCheckpoint, emit } = mount([short, truck], { focus: focused('l1') })
      const g = growEnd(container)
      mouseDown(g, { clientX: 230, clientY: 80, pointerId: 1 })
      fireEvent.pointerMove(g, { clientX: 318, clientY: 80, pointerId: 1 })
      act(() => { vi.advanceTimersByTime(1000) })
      fireEvent.pointerUp(g, { clientX: 318, clientY: 80, pointerId: 1 })
      const l = find('l1')
      expect(l.pts).toHaveLength(3)
      expect(l.endAttachment?.target).toEqual({ kind: 'object', id: 's1' })
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
      expect(edits(emit)).toHaveLength(1)
      act(() => history.current!.undo())
      expect(find('l1').pts).toEqual(short.pts)
      expect(find('l1').endAttachment).toBeUndefined()
    })
  })

  describe('the staircase (climbLine)', () => {
    const building: BuildingDoc = { ...aBuilding, floors: [0, 1], pack: { aspect: 1 } }
    const onStack = (annos: BoardAnno[]) => mount(annos, { activeId: 'gebaeude', building, focus: focused('l1') })

    it('a climb adds ONE vertex at the same spot one storey up, as one step', () => {
      const { onCheckpoint } = onStack([{ id: 'l1', kind: 'draw', pts: [[0.3, 0.4, 0], [0.6, 0.5, 0]], floor: 0 }])
      fireEvent.click(screen.getAllByRole('button', { name: W.climbUp })[1])
      expect(find('l1').pts).toEqual([[0.3, 0.4, 0], [0.6, 0.5, 0], [0.6, 0.5, 1]])
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
    })

    it('the way back drops the end instead of laying a second flight', () => {
      const climbed: BoardAnno = { id: 'l1', kind: 'draw', pts: [[0.3, 0.4, 0], [0.6, 0.5, 0], [0.6, 0.5, 1]], floor: 0 }
      onStack([climbed])
      // the ↓ at the climbed end reads «Zurück auf …» — the tap that retreats
      const back = document.querySelector('.wb-climb.back')!
      expect(back.getAttribute('aria-label')).toContain(W.climbBack.split('{')[0].trim())
      fireEvent.click(back)
      expect(find('l1').pts).toEqual([[0.3, 0.4, 0], [0.6, 0.5, 0]])
    })
  })

  // perf sweep 26.11.2026: an Absperrkreis and a label move their own nodes while the finger is
  // down; the board (and with it the whole workspace) is written once, on release
  describe('a body drag writes the board once', () => {
    const cordon: BoardAnno = { id: 'k1', kind: 'circle', x: 0.5, y: 0.5, floor: 0, radiusN: 0.2 }
    const ring = (c: HTMLElement) => c.querySelector('.wb-ink-svg circle[style]')!
    const board = () => document.querySelector('.wb-canvas')!
    /** 40 pointer moves from (200, 200) to (280, 240) on the 400 px board */
    const forty = (el: Element, target: Element) => {
      mouseDown(el, { clientX: 200, clientY: 200, pointerId: 1 })
      for (let i = 1; i <= 40; i++) fireEvent.pointerMove(target, { pointerType: 'mouse', clientX: 200 + 2 * i, clientY: 200 + i, pointerId: 1 })
    }

    it('drags an Absperrkreis through 40 moves with ONE store write and ONE step, on release', () => {
      const { container, onChange, onCheckpoint, emit } = mount([cordon])
      forty(ring(container), board())
      expect(onChange).toHaveBeenCalledTimes(0)
      const node = container.querySelector('[data-circle-id="k1"]')!
      expect(node.getAttribute('transform')).toMatch(/^translate\(/)
      // the radius grip the press's selection mounted rides along
      const grip = screen.getByRole('button', { name: appConfig.copy.whiteboard.dragRadius })
      expect(grip.style.translate).toMatch(/px/)
      fireEvent.pointerUp(board(), { pointerType: 'mouse', clientX: 280, clientY: 240, pointerId: 1 })
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
      expect(find('k1').x).toBeCloseTo(0.7, 6)
      expect(find('k1').y).toBeCloseTo(0.6, 6)
      expect(node.getAttribute('transform')).toBeNull()
      expect(grip.style.translate).toBe('')
      // the audit row names the point the drag ended on
      expect(emit.mock.calls.filter((c) => c[0] === 'board.move')).toEqual([['board.move', { id: 'k1', x: find('k1').x, y: find('k1').y, floor: 0, planId: 'tafel' }]])
      act(() => { history.current!.undo() })
      expect(find('k1')).toMatchObject({ x: 0.5, y: 0.5 })
    })

    it('a press that stays inside the dead zone writes nothing and lays no step', () => {
      const { container, onChange, onCheckpoint, emit } = mount([cordon])
      mouseDown(ring(container), { clientX: 200, clientY: 200, pointerId: 1 })
      fireEvent.pointerMove(board(), { pointerType: 'mouse', clientX: 202, clientY: 201, pointerId: 1 })
      fireEvent.pointerUp(board(), { pointerType: 'mouse', clientX: 202, clientY: 201, pointerId: 1 })
      expect(onChange).not.toHaveBeenCalled()
      expect(onCheckpoint).not.toHaveBeenCalled()
      expect(emit.mock.calls.filter((c) => c[0] === 'board.move')).toEqual([])
    })

    it('a cancelled drag ends where the circle lies, as a release does', () => {
      const { container, onChange } = mount([cordon])
      forty(ring(container), board())
      fireEvent.pointerCancel(board(), { pointerType: 'mouse', pointerId: 1 })
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(find('k1').x).toBeCloseTo(0.7, 6)
      expect(container.querySelector('[data-circle-id="k1"]')!.getAttribute('transform')).toBeNull()
    })

    it('names the floor as stored: a cordon on a flat sheet without one stays without one', () => {
      const { id, kind, x, y, radiusN } = cordon
      const { container, emit } = mount([{ id, kind, x, y, radiusN }])
      forty(ring(container), board())
      fireEvent.pointerUp(board(), { pointerType: 'mouse', clientX: 280, clientY: 240, pointerId: 1 })
      expect(find('k1').floor).toBeUndefined()
      expect(emit.mock.calls.find((c) => c[0] === 'board.move')?.[1]).toMatchObject({ id: 'k1', floor: undefined })
    })

    // on the Gebäude stack the ring is clipped to its storey, so it cannot be translated: the board
    // DRAWS it per move from its live layer (Whiteboard · showDrag, KP phone 29.11.2026) and still
    // writes once – and a drag across the tiles leaves it on the sheet it was drawn on
    it('on the Gebäude stack: drawn per move, written once, and the cordon stays on its storey', () => {
      const building: BuildingDoc = { ...aBuilding, floors: [0, 1], pack: { aspect: 1 } }
      const upstairs: BoardAnno = { ...cordon, floor: 1 }
      const { container, onChange, onCheckpoint, emit } = mount([upstairs], { activeId: 'gebaeude', building })
      mouseDown(ring(container), { clientX: 100, clientY: 100, pointerId: 1 })
      const before = ring(container).getAttribute('cy')
      for (let i = 1; i <= 10; i++) fireEvent.pointerMove(board(), { pointerType: 'mouse', clientX: 100, clientY: 100 + 25 * i, pointerId: 1 })
      expect(onChange).not.toHaveBeenCalled()
      expect(ring(container).getAttribute('cy')).not.toBe(before)
      fireEvent.pointerUp(board(), { pointerType: 'mouse', clientX: 100, clientY: 350, pointerId: 1 })
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(find('k1').floor).toBe(1)
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
      expect(emit.mock.calls.filter((c) => c[0] === 'board.move')).toEqual([['board.move', { id: 'k1', x: find('k1').x, y: find('k1').y, floor: 1, planId: 'gebaeude' }]])
    })

    // third review of #904 (29.11.2026): the stacked release logged its board.move whatever
    // `land` wrote – here nothing, the cordon was removed by another device before that rendered
    it('on the Gebäude stack: a cordon another device removed before the release rendered is logged nowhere', () => {
      const building: BuildingDoc = { ...aBuilding, floors: [0, 1], pack: { aspect: 1 } }
      const upstairs: BoardAnno = { ...cordon, floor: 1 }
      let now = [upstairs]
      const { container, onChange, emit } = mount([upstairs], { activeId: 'gebaeude', building, sheetNow: () => now })
      mouseDown(ring(container), { clientX: 100, clientY: 100, pointerId: 1 })
      for (let i = 1; i <= 10; i++) fireEvent.pointerMove(board(), { pointerType: 'mouse', clientX: 100, clientY: 100 + 5 * i, pointerId: 1 })
      now = [] // the store has the removal; this render does not
      fireEvent.pointerUp(board(), { pointerType: 'mouse', clientX: 100, clientY: 150, pointerId: 1 })
      expect(onChange.mock.calls.flatMap(([n]) => n as BoardAnno[]).filter((a) => a.id === 'k1')).toEqual([])
      expect(emit.mock.calls.filter((c) => c[0] === 'board.move')).toEqual([])
    })

    it('drags a Fläche’s label through 40 moves with ONE store write, carrying its offset', () => {
      const area: BoardAnno = { id: 'a1', kind: 'area', pts: [[0.3, 0.3, 0], [0.7, 0.3, 0], [0.7, 0.7, 0], [0.3, 0.7, 0]], floor: 0, label: 'Sektor' }
      const { onChange, onCheckpoint, emit } = mount([area])
      const label = screen.getByText('Sektor').closest('.wb-line-label')! as HTMLElement
      forty(label, label)
      expect(onChange).toHaveBeenCalledTimes(0)
      expect(label.style.translate).toMatch(/px/)
      fireEvent.pointerUp(label, { pointerType: 'mouse', clientX: 280, clientY: 240, pointerId: 1 })
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
      expect(find('a1').labelDx).toBeCloseTo(0.2, 6)
      expect(find('a1').labelDy).toBeCloseTo(0.1, 6)
      expect(label.style.translate).toBe('')
      expect(edits(emit)).toEqual([['board.edit', { id: 'a1', planId: 'tafel', patch: { labelDx: find('a1').labelDx, labelDy: find('a1').labelDy } }]])
    })

    it('a second finger on the label ends its drag where it lies – it is the pinch’s, not a new drag', () => {
      vi.useFakeTimers()
      const area: BoardAnno = { id: 'a1', kind: 'area', pts: [[0.3, 0.3, 0], [0.7, 0.3, 0], [0.7, 0.7, 0], [0.3, 0.7, 0]], floor: 0, label: 'Sektor' }
      const { onChange, onCheckpoint } = mount([area])
      const label = screen.getByText('Sektor').closest('.wb-line-label')! as HTMLElement
      const touch = { pointerType: 'touch', pointerId: 1, isPrimary: true }
      fireEvent.pointerDown(label, { ...touch, clientX: 200, clientY: 200 })
      act(() => { vi.advanceTimersByTime(HOLD_DRAG_MS + 20) })
      fireEvent.pointerMove(label, { ...touch, clientX: 240, clientY: 220 })
      fireEvent.pointerDown(label, { pointerType: 'touch', pointerId: 2, isPrimary: false, clientX: 300, clientY: 300 })
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
      expect(find('a1').labelDx).toBeCloseTo(0.1, 6)
      expect(label.style.translate).toBe('')
      // …and the second finger's moves drag nothing
      fireEvent.pointerMove(label, { pointerType: 'touch', pointerId: 2, isPrimary: false, clientX: 340, clientY: 300 })
      expect(label.style.translate).toBe('')
      expect(onChange).toHaveBeenCalledTimes(1)
    })
  })

  // GESTURES.1 (owner, 17.11.2026): the Lage's rule on the Plan – a finger on an object that is
  // not selected pans; a tap selects on release; only a still hold (HOLD_DRAG_MS) or a selection
  // lets it move. The FU who pans the Gebäude with the finger on a Trupp no longer moves the Trupp
  // nor stamps it a new time.
  describe('a finger on a plan object', () => {
    const touch = { pointerType: 'touch', isPrimary: true, pointerId: 1 }
    // the press lands on the object; its moves and release go to the board, which took the pointer
    // (useBoardGestures · panFrom) – jsdom has no pointer capture, so the test sends them there
    const finger = (el: Element, path: [number, number][], holdMs = 0) => {
      const [first, ...rest] = path
      const board = document.querySelector('.wb-canvas')!
      fireEvent.pointerDown(el, { ...touch, clientX: first[0], clientY: first[1] })
      if (holdMs) act(() => { vi.advanceTimersByTime(holdMs) })
      for (const [x, y] of rest) fireEvent.pointerMove(board, { ...touch, clientX: x, clientY: y })
      const last = path[path.length - 1]
      fireEvent.pointerUp(board, { ...touch, clientX: last[0], clientY: last[1] })
    }
    const moves = (emit: Mock<Fn>) => emit.mock.calls.filter((c) => c[0] === 'board.move')

    it('pans from an unselected Trupp chip: the chip stays, its time stays, nothing is selected', () => {
      vi.useFakeTimers()
      const { emit } = mount([chip])
      finger(screen.getByText('Trupp 1'), [[200, 200], [240, 230], [300, 280]])
      expect(find('c1')).toMatchObject({ x: 0.5, y: 0.5, t: STAMP })
      expect(moves(emit)).toEqual([])
      expect(screen.queryByRole('button', { name: appConfig.copy.whiteboard.markPosition })).toBeNull()
    })

    it('lifts the chip after a still hold, and moves it with one board.move', () => {
      vi.useFakeTimers()
      const { emit } = mount([chip])
      finger(screen.getByText('Trupp 1'), [[200, 200], [240, 230], [300, 280]], HOLD_DRAG_MS + 20)
      expect(find('c1').x).not.toBe(0.5)
      expect(moves(emit)).toHaveLength(1)
    })

    // design pass 18.11.2026 B7: the chip's own node follows the finger; the board (and with it the
    // whole surface and the workspace) is written once, on release – one undo step, time included
    it('moves the chip\'s node while it drags and writes the board once, on release', () => {
      vi.useFakeTimers()
      const { container, onChange, onCheckpoint } = mount([chip])
      const node = container.querySelector('[data-chip-id="c1"]') as HTMLElement
      const board = document.querySelector('.wb-canvas')!
      fireEvent.pointerDown(screen.getByText('Trupp 1'), { ...touch, clientX: 200, clientY: 200 })
      act(() => { vi.advanceTimersByTime(HOLD_DRAG_MS + 20) })
      fireEvent.pointerMove(board, { ...touch, clientX: 240, clientY: 230 })
      fireEvent.pointerMove(board, { ...touch, clientX: 300, clientY: 280 })
      expect(onChange).not.toHaveBeenCalled()
      expect(node.style.translate).toMatch(/^[\d.]+px [\d.]+px$/) // (the mocked rect is not the sheet's size)
      fireEvent.pointerUp(board, { ...touch, clientX: 300, clientY: 280 })
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
      expect(find('c1')).toMatchObject({ x: 0.75, y: 0.7 })
      expect(find('c1').t).not.toBe(STAMP)
      expect(node.style.translate).toBe('')
      act(() => history.current!.undo())
      expect(find('c1')).toMatchObject({ x: 0.5, y: 0.5, t: STAMP })
    })

    // GESTURES.13: a right press on an object is never a left one – no select, no drag
    it('ignores a right press on a chip', () => {
      const { container, emit } = mount([chip])
      const el = screen.getByText('Trupp 1')
      mouseDown(el, { button: 2, clientX: 200, clientY: 200, pointerId: 1 })
      fireEvent.pointerMove(document.querySelector('.wb-canvas')!, { pointerType: 'mouse', clientX: 260, clientY: 260, pointerId: 1 })
      fireEvent.pointerUp(document.querySelector('.wb-canvas')!, { pointerType: 'mouse', clientX: 260, clientY: 260, pointerId: 1 })
      expect(find('c1')).toMatchObject({ x: 0.5, y: 0.5 })
      expect(moves(emit)).toEqual([])
      expect(container.querySelector('[data-chip-id="c1"]')!.className).not.toContain('sel')
    })

    // GESTURES.9: a pile under the finger fans out like the Lage's, and the next tap is the answer
    it('fans out a pile of Trupp chips, and the tap on one selects exactly that one', () => {
      const two: BoardAnno = { ...chip, id: 'c2', x: 0.52, text: 'Trupp 2' }
      const { container } = mount([chip, two])
      finger(screen.getByText('Trupp 2'), [[208, 200], [208, 200]])
      expect(container.querySelectorAll('.wb-anno.fanned')).toHaveLength(2)
      expect(container.querySelector('.wb-anno.sel')).toBeNull() // asked, not guessed
      finger(screen.getByText('Trupp 1'), [[180, 170], [180, 170]])
      expect(container.querySelectorAll('.wb-anno.fanned')).toHaveLength(0)
      expect(container.querySelector('[data-chip-id="c1"]')!.className).toContain('sel')
    })

    it('folds a fanned pile on Escape, and the one press does nothing else', () => {
      const two: BoardAnno = { ...chip, id: 'c2', x: 0.52, text: 'Trupp 2' }
      const onKey = vi.fn()
      window.addEventListener('keydown', onKey)
      const { container } = mount([chip, two])
      finger(screen.getByText('Trupp 2'), [[208, 200], [208, 200]])
      expect(container.querySelectorAll('.wb-anno.fanned')).toHaveLength(2)
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(container.querySelectorAll('.wb-anno.fanned')).toHaveLength(0)
      expect(onKey).not.toHaveBeenCalled() // taken alone: no ladder under it peels too
      window.removeEventListener('keydown', onKey)
    })

    it('pans from an unselected Linie too – its body moves only once it is selected', () => {
      vi.useFakeTimers()
      const { container, emit } = mount([line])
      finger(hitShape(container), [[200, 200], [260, 260]])
      expect(find('l1').pts).toEqual(line.pts)
      finger(hitShape(container), [[200, 200], [200, 200]]) // a tap selects it
      // …and now the same finger drags it (pressed a way off the tap, or it is a double tap's zoom)
      finger(hitShape(container), [[300, 300], [340, 340]])
      expect(find('l1').pts).not.toEqual(line.pts)
      expect(moves(emit)).toHaveLength(1)
    })
  })

  // ENT.6 (17.11.2026): the Plan's symbol sheet has the Karte's rows – «Zentrieren», the
  // connected lines named by what tells them apart, and a live vehicle answers a tap
  describe('the Plan’s symbol sheet, the Karte’s rows', () => {
    const P = appConfig.copy.contextPanel
    const tlf: BoardAnno = { id: 's1', kind: 'symbol', symbol: 'VKF Fahrzeug', label: 'TLF', x: 0.3, y: 0.3, floor: 0 }
    const hyd: BoardAnno = { id: 's2', kind: 'symbol', symbol: 'FW Hydrant', label: 'H-142', x: 0.7, y: 0.7, floor: 0 }
    const hose: BoardAnno = { id: 'l9', kind: 'draw', pts: [[0.3, 0.3, 0], [0.7, 0.7, 0]], floor: 0,
      startAttachment: { target: { kind: 'object', id: 's1' } }, endAttachment: { target: { kind: 'object', id: 's2' } } } as BoardAnno

    it('offers «Zentrieren» and names a hose by its far end, not a bare «Linie»', () => {
      const { container } = mount([tlf, hyd, hose])
      mouseDown(container.querySelectorAll('.wb-symbol')[0])
      expect(screen.getAllByRole('button', { name: new RegExp(P.center) }).length).toBeGreaterThan(0)
      expect(screen.getAllByText(/→ H-142/).length).toBeGreaterThan(0)
    })

    it('opens a live vehicle’s read-only sheet on a tap', () => {
      vi.useFakeTimers()
      const car = { id: 'v-1', kind: 'symbol', layer: 'lage', coord: [7.6, 47.5], label: 'TLF 21', symbol: appConfig.symbols.vehicleName, live: true }
      mount([], { live: [{ id: 'v-1', pt: { x: 0.5, y: 0.5 }, entity: car as never, rotationDeg: 0 }], liveFacts: () => ({ driver: 'Muster Anna' }) })
      const mark = screen.getByLabelText(new RegExp('TLF 21'))
      fireEvent.pointerDown(mark, { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: 200, clientY: 200 })
      fireEvent.pointerUp(document.querySelector('.wb-canvas')!, { pointerType: 'touch', pointerId: 1, clientX: 200, clientY: 200 })
      expect(screen.getAllByText('Muster Anna').length).toBeGreaterThan(0)
    })
  })

  describe('rotor · cage · Rotation end — golden numbers for a fixed pointer path', () => {
    // every glyph rect is the mocked 400×400 board, so each gesture pivots on (200, 200)
    it('a directional symbol turns to the pointer bearing + 90°, one step, one board.edit', () => {
      const sperre: BoardAnno = { id: 's1', kind: 'symbol', symbol: 'FW Absperrung', x: 0.5, y: 0.5, floor: 0 }
      const { container, onCheckpoint, emit } = mount([sperre])
      tapOn(container.querySelector('.wb-symbol')!)
      const knob = container.querySelector('.shape-rotate')!
      drag(knob, [[200, 100], [300, 200], [200, 300]])
      expect(find('s1').rotation).toBe(180)
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
      expect(edits(emit).map((c) => c[1])).toEqual([{ id: 's1', patch: { rotation: 180 }, planId: 'tafel' }])
    })

    it('a Hubretter cage sets the boom bearing and reach from one handle', () => {
      const hub: BoardAnno = { id: 'h1', kind: 'symbol', symbol: 'VKF Hubretter', x: 0.5, y: 0.5, floor: 0 }
      const { container, onCheckpoint, emit } = mount([hub])
      tapOn(container.querySelector('.wb-symbol')!)
      const cage = container.querySelector('.shape-cage')!
      drag(cage, [[250, 200], [260, 280]])
      const h = find('h1')
      expect(h.rotation2).toBe(53)
      // 100 px of travel over the fitted sheet's 220 px width
      expect(h.reachN).toBeCloseTo(100 / 220, 9)
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
      expect(edits(emit).map((c) => (c[1] as { patch: unknown }).patch)).toEqual([{ rotation2: 53, reachN: h.reachN }])
    })

    it('a Rotation end pins the other end and sets position, run, bearing and width at once', () => {
      const loop: BoardAnno = { id: 'r1', kind: 'shape', shape: 'rotation', x: 0.5, y: 0.5, sizeN: 0.42, aspect: 0.13, rotation: 25, floor: 0 }
      const { container, onCheckpoint, emit } = mount([loop])
      tapOn(container.querySelector('.wb-shape')!)
      const [, endB] = container.querySelectorAll('.handle.shape-end')
      drag(endB, [[300, 250], [340, 300]])
      const r = find('r1')
      // exact on purpose: a pure move of this maths must land on the same bits
      expect({ x: r.x, y: r.y, rotation: r.rotation, sizeN: r.sizeN, aspect: r.aspect }).toEqual({
        x: 0.6086229370502754, y: 0.5899466702759255, rotation: 34, sizeN: 0.9212922304076605, aspect: 0.054,
      })
      expect(onCheckpoint).toHaveBeenCalledTimes(1)
      expect(edits(emit)).toHaveLength(1)
    })
  })
})

/* ── «Gelöscht / erledigt» statt löschen (review item 21b, 24.09.2026) ────────────────────────
 * The Übung's EG Feuer was DELETED when it was out, and the plan wrote no row for it. The symbol
 * now stays (greyed, with the time) and «Entfernen» — the mistake door — writes the Karte's row.
 */
describe('«Gelöscht / erledigt» on the plan', () => {
  const O = appConfig.copy.objectDone
  const lastSaved = (fn: Mock): BoardAnno[] => fn.mock.calls[fn.mock.calls.length - 1][0] as BoardAnno[]
  const feuer: BoardAnno = { id: 'f1', kind: 'symbol', x: 0.5, y: 0.5, floor: 0, symbol: 'VKF Feuer', label: 'Feuer', storey: 0 }
  const open = (annos: BoardAnno[], extra: Partial<React.ComponentProps<typeof Whiteboard>> = {}) => {
    const log = vi.fn()
    const emit = vi.fn()
    const utils = renderPlan(annos, { log, emit, authorName: 'Muster Anna', ...extra })
    tapOn(utils.container.querySelector('.wb-symbol')!)
    return { ...utils, log, emit }
  }

  it('offers the row at the top of the symbol’s panel and keeps the symbol — greyed, with the time', () => {
    const { onChange, log, emit } = open([feuer])
    fireEvent.click(screen.getAllByRole('button', { name: fillTemplate(O.stateDoneHint, { word: O.word.fire.title }) })[0])
    const saved = lastSaved(onChange)
    expect(saved).toHaveLength(1) // still there
    expect(saved[0].done?.at).toBeTruthy()
    expect(saved[0].done?.by).toBe('Muster Anna')
    // ONE row, naming what and where (the row's own timestamp says when) — «Feuer EG gelöscht»
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][1]).toBe('Feuer EG gelöscht')
    expect(log.mock.calls[0][2]).toMatchObject({ annoId: 'f1' })
    expect(emit).toHaveBeenCalledWith('board.edit', expect.objectContaining({ id: 'f1', patch: { done: saved[0].done } }))
    // …and the Karte's view of the same object, so the replay's map view greys it too
    expect(emit).toHaveBeenCalledWith('entity.edit', { id: 'f1', patch: { done: saved[0].done } })
  })

  it('states a set one and «Brennt» in its Zustand row takes it back – a row, and `done: null` for the replay', () => {
    const done = { at: '2026-09-23T18:40:00.000Z' }
    const { onChange, log, emit, container } = open([{ ...feuer, done }])
    // greyed on the board, the time in its corner
    expect(container.querySelector('.ts.ts-done .sym-done')?.textContent).toMatch(/^\d\d:\d\d$/)
    expect(screen.getAllByText(new RegExp(`^${O.word.fire.inline} \\d\\d:\\d\\d$`)).length).toBeGreaterThan(0)
    fireEvent.click(screen.getAllByRole('button', { name: O.stateActive.fire, pressed: false })[0])
    expect(lastSaved(onChange)[0].done).toBeUndefined()
    expect(log.mock.calls[0][1]).toBe('Feuer EG wieder aktiv')
    expect(emit).toHaveBeenCalledWith('board.edit', expect.objectContaining({ id: 'f1', patch: { done: null } }))
    expect(emit).toHaveBeenCalledWith('entity.edit', { id: 'f1', patch: { done: null } })
  })

  it('«Entfernen» writes the same removal row the Karte writes — once, about the object', async () => {
    const { onChange, log } = open([feuer])
    // beside «Erledigt» its name carries its hold sentence (audit A1): «Entfernen – nur bei …»
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: new RegExp(`^${appConfig.copy.remove}`) })[0]) })
    expect(lastSaved(onChange)).toEqual([])
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][1]).toBe(fillTemplate(appConfig.copy.log.objectDeleted, { name: 'Feuer' }))
    // the subject, never a jump target: the object is gone
    expect(log.mock.calls[0][2]).toEqual({ subjectId: 'f1' })
  })

  it('the Delete key writes the same removal row as the panel’s «Entfernen»', async () => {
    const { onChange, log } = open([feuer])
    await act(async () => { fireEvent.keyDown(window, { key: 'Delete' }) })
    expect(lastSaved(onChange)).toEqual([])
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][1]).toBe('Feuer entfernt')
    expect(log.mock.calls[0][2]).toEqual({ subjectId: 'f1' })
  })

  // owner's sign-off on #226: «we don't need "erledigt" for cars»
  it('offers no row on a Fahrzeug — its editor has only «Entfernen»', () => {
    const car: BoardAnno = { id: 'v1', kind: 'symbol', x: 0.5, y: 0.5, floor: 0, symbol: 'VKF Fahrzeug', label: 'TLF' }
    open([car])
    expect(screen.queryByRole('group', { name: O.stateLabel })).toBeNull()
    expect(screen.getAllByRole('button', { name: appConfig.copy.remove }).length).toBeGreaterThan(0)
  })

  it('…but a Fahrzeug that already carries `done` (an older record) can still be reopened', () => {
    const car: BoardAnno = { id: 'v1', kind: 'symbol', x: 0.5, y: 0.5, floor: 0, symbol: 'VKF Fahrzeug', label: 'TLF', done: { at: '2026-09-23T18:40:00.000Z' } }
    const { onChange } = open([car])
    fireEvent.click(screen.getAllByRole('button', { name: O.stateActive.other, pressed: false })[0])
    expect(lastSaved(onChange)[0].done).toBeUndefined()
  })

  it('offers nothing on a read-only board — but still states that it is done', () => {
    open([{ ...feuer, done: { at: '2026-09-23T18:40:00.000Z' } }], { readOnly: true })
    expect(screen.queryByRole('group', { name: O.stateLabel })).toBeNull()
    expect(screen.getAllByText(new RegExp(`^${O.word.fire.inline} \\d\\d:\\d\\d$`)).length).toBeGreaterThan(0)
  })
})

// UX sweep M9 (20.10.2026): the Karte's Trupp dock had «Trupp finden», the Plan's only ✕ and ⓘ —
// a Zugführer working on a plan could not find a Trupp from there.
describe('the plan’s Trupp dock finds a Trupp, like the Karte’s', () => {
  const arm = () => fireEvent.click(screen.getByRole('button', { name: appConfig.copy.whiteboard.team }))

  it('opens the shared finder from the dock', () => {
    const open = vi.fn()
    renderPlan([], { truppFinder: { open, disabled: false } })
    arm()
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.truppFinder.title }))
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('stays on the dock, disabled, while no Trupp is placed anywhere', () => {
    renderPlan([], { truppFinder: { open: vi.fn(), disabled: true } })
    arm()
    expect((screen.getByRole('button', { name: appConfig.copy.truppFinder.title }) as HTMLButtonElement).disabled).toBe(true)
  })
})

// UX sweep M4 (owner 20./21.10.2026: a double tap is «a map function … definitely not for
// finishing something», and an armed tool owns its taps): a Punkte draft finishes on ✓ only.
describe('a double tap on a Punkte draft finishes nothing', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect)
  })
  afterEach(() => { vi.restoreAllMocks() })
  const W = appConfig.copy.whiteboard
  const tapAt = (el: Element, x: number, y: number) => {
    mouseDown(el, { clientX: x, clientY: y, pointerId: 1, pointerType: 'touch' })
    fireEvent.pointerUp(el, { clientX: x, clientY: y, pointerId: 1, pointerType: 'touch' })
  }
  const corners = (c: HTMLElement) => {
    fireEvent.click(screen.getByRole('button', { name: 'Fläche' }))
    const ink = c.querySelector('.wb-ink')!
    tapAt(ink, 100, 100); tapAt(ink, 300, 100); tapAt(ink, 200, 300)
    return ink
  }

  it('closes no Fläche – its second tap lands on the grip the first just laid and adds no corner', () => {
    const { container, onChange } = renderPlan([])
    const ink = corners(container)
    tapAt(ink, 100, 300)
    const grips = screen.getAllByRole('button', { name: W.dragVertex })
    tapAt(grips[grips.length - 1], 101, 300)
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getAllByRole('button', { name: W.dragVertex })).toHaveLength(4)
  })

  it('✓ is the way to finish', () => {
    const { container, onChange } = renderPlan([])
    corners(container)
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.done }))
    expect(onChange.mock.calls[0][0][0].kind).toBe('area')
  })

  // ENT.8: the Plan's row is the Karte's row for the same act, plus where it happened
  it('writes the Karte’s «Fläche gezeichnet», on the Plan', () => {
    const log = vi.fn()
    const { container } = renderPlan([], { log })
    corners(container)
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.done }))
    expect(log.mock.calls.map((c) => c[1])).toContain(fillTemplate(W.drawnOnPlan, { name: appConfig.copy.log.drawKinds.area }))
  })
})

// Taking the «E» off a Teilstück lets go of every line end hanging on it, where the E stood. A line
// with BOTH ends on that E used to go out as two `board.edit`s, each from the line's ORIGINAL
// points — so replay folded the second over the first and put the first end back (Lage twin #492).
describe('the Abschluss «Keiner» on a Teilstück (changePlanEnding)', () => {
  it('sends ONE board.edit per hanging line, with both ends where the E stood', async () => {
    const onE = { target: { kind: 'line' as const, id: 't1', endpoint: 'end' as const }, routing: 'direct' as const }
    const teil: BoardAnno = { id: 't1', kind: 'draw', pts: [[0.2, 0.2, 0], [0.8, 0.8, 0]], floor: 0, teilstueck: true }
    const loop: BoardAnno = { id: 'h1', kind: 'draw', pts: [[0.1, 0.9, 0], [0.5, 0.5, 0], [0.9, 0.1, 0]], floor: 0, startAttachment: onE, endAttachment: onE }
    const emit = vi.fn()
    ui.answer = true
    const { container } = renderPlan([teil, loop], { emit })
    openHose(container)
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: appConfig.copy.drawingEditor.endingNoneWhat })[0]) })
    const edits = emit.mock.calls.filter(([op, p]) => op === 'board.edit' && p?.id === 'h1')
    expect(edits).toHaveLength(1)
    const pts = edits[0][1].patch.pts as number[][]
    expect(pts[0]).toEqual([0.8, 0.8, 0])
    expect(pts[pts.length - 1]).toEqual([0.8, 0.8, 0])
  })
})

// The Plan's twins of the replay rules: a cleared line end travels as `null` (lineAttachments ·
// wireFreed), so the replayed sheet hangs the line on nothing the live sheet doesn't.
describe('Plan line ends in replay', () => {
  const onChip = { target: { kind: 'object' as const, id: 'c1' }, routing: 'direct' as const }

  it('«Umkehren»: an end that is free after the swap is free in replay', async () => {
    const coupled: BoardAnno = { ...line, endAttachment: onChip }
    const emit = vi.fn()
    const { container } = renderPlan([coupled], { emit })
    openHose(container)
    fireEvent.click(screen.getAllByRole('button', { name: new RegExp(appConfig.copy.drawingEditor.reverse) })[0])
    const { board } = await replayEmits({ board: { tafel: [coupled] } }, emit.mock.calls)
    expect(board.tafel[0].startAttachment?.target).toEqual(onChip.target)
    expect(board.tafel[0]).not.toHaveProperty('endAttachment')
  })

  // hunt 24.11.2026, frontend-state F8: the detach went out as the live `undefined` patch, which
  // JSON drops — replay kept the old coupling (the Lage's `draw.detach` always cleared it)
  it('«Verbindung lösen»: a detached end is free in replay', async () => {
    const coupled: BoardAnno = { ...line, endAttachment: onChip }
    const emit = vi.fn()
    const { container } = renderPlan([chip, coupled], { emit })
    openHose(container)
    fireEvent.click(screen.getAllByRole('button', { name: appConfig.copy.drawingEditor.detachConnection })[0])
    const wire = JSON.parse(JSON.stringify(emit.mock.calls)) as typeof emit.mock.calls
    const { board } = await replayEmits({ board: { tafel: [chip, coupled] } }, wire)
    expect(board.tafel.find((a) => a.id === 'l1')).not.toHaveProperty('endAttachment')
  })

  it('deleting what a line hangs on leaves the line free in replay', async () => {
    const target: BoardAnno = { id: 't1', kind: 'draw', pts: [[0.6, 0.1, 0], [0.9, 0.1, 0]], floor: 0 }
    const hanging: BoardAnno = { ...line, endAttachment: { target: { kind: 'line', id: 't1', endpoint: 'start' }, routing: 'direct' } }
    const emit = vi.fn()
    ui.answer = true
    const { container } = renderPlan([target, hanging], { emit })
    mouseDown(hitShape(container))
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: new RegExp(appConfig.copy.remove) })[0]) })
    expect(emit.mock.calls.some(([op]) => op === 'board.delete')).toBe(true)
    const { board } = await replayEmits({ board: { tafel: [target, hanging] } }, emit.mock.calls)
    expect(board.tafel.find((a) => a.id === 'l1')).not.toHaveProperty('endAttachment')
  })
})

// The Plan's Abschluss as the audit stream carries it (lib/drawingEdit · endingWireFlags, the
// Lage's twin): a flag switched OFF went out as `undefined`, which JSON drops, so replay kept it.
describe('the Plan\'s Abschluss in replay', () => {
  it('«Keiner» on an arrow line replays as no Abschluss', async () => {
    const arrowLine: BoardAnno = { ...line, arrow: true, arrowStop: true }
    const emit = vi.fn()
    const { container } = renderPlan([arrowLine], { emit })
    mouseDown(hitShape(container))
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: appConfig.copy.drawingEditor.endingNoneWhat })[0]) })
    const { board } = await replayEmits({ board: { tafel: [arrowLine] } }, emit.mock.calls)
    expect(endingOf(board.tafel[0])).toBe('none')
  })
})

// owner pick 18 (button round, 17.11.2026): every phone plan shows the same floating row – the
// Gebäude-Info tile beside the Objekt tile, not only on the Gebäude stack (the 09.10. rule fell)
describe('a single Objekt plan on a phone', () => {
  const eg: PlanDocument = { id: 'eg', code: 'EG', title: 'Erdgeschoss', subtitle: '', imageUrl: '/eg.png', orientation: 'landscape' }
  const info: BuildingInfo = {
    registers: 'on', egid: '1', address: 'Schlossgasse 9, 4104 Oberwil', gwr: null, gwr_status: 'ok', plants: [], pv_status: 'ok',
    registers_fetched_at: null, visit: null,
    object: { id: 'o', name: 'Gewerbehaus', address_match: true, distance_m: 0, measures: 'Gashaupthahn schliessen', remarks: null, measures_source: null, updated_at: null },
  }
  afterEach(() => vi.unstubAllGlobals())

  it('shows the Gebäude-Info tile beside the Objekt tile', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }))
    const { container } = render(<Whiteboard plans={[eg]} activeId="eg" annos={[]} onChange={() => {}} building={null}
      onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}} sym={sym} onRecent={() => {}} log={() => {}}
      hist={{}} setHist={() => {}} focus={null} objectAddress="Schlossgasse 9" buildingInfo={info} />)
    const row = container.querySelector('.wb-botleft')!
    expect(within(row as HTMLElement).getByRole('button', { name: /^Gebäude/ })).toBeTruthy()
  })
})

// the scrubber stands on the plan's bottom row (Backlog L261): the chips give way, as on the Karte
describe('the bottom row in the Wiedergabe', () => {
  const eg: PlanDocument = { id: 'eg', code: 'EG', title: 'Erdgeschoss', subtitle: '', imageUrl: '/eg.png', orientation: 'landscape' }
  const rowOf = (extra: Partial<React.ComponentProps<typeof Whiteboard>>) => {
    const { container, unmount } = renderPlan([], { objectAddress: 'Schlossgasse 9', readOnly: true, ...extra })
    const row = container.querySelector('.wb-botleft')
    const seen = { row: !!row, object: !!row?.querySelector('.wb-object'), pages: !!row?.querySelector('[data-testid="tafel-strip"]') }
    unmount()
    return seen
  }

  it('drops the object chips and the row with them, and keeps the Tafel pages', () => {
    const plan = { plans: [eg], activeId: 'eg' }
    expect(rowOf(plan)).toEqual({ row: true, object: true, pages: false })
    expect(rowOf({ ...plan, replay: true })).toEqual({ row: false, object: false, pages: false })
    expect(rowOf({ tafel: { seed: () => ({}) }, incidentId: 'inc', replay: true })).toEqual({ row: true, object: false, pages: true })
  })

  // a phone held sideways: the bar stands left of the plan (ReplayBar.module.css), so the canvas
  // ends at the nav bar – 312px down on 844×390, under a head of 62px
  it('gives the sheet the whole height beside the bar, and keeps the row of a Tafel free', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }))
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(460)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(312)
    saveHiddenFloors('folded', [0])
    const heightOf = (extra: Partial<React.ComponentProps<typeof Whiteboard>>) => {
      const { container, unmount } = renderPlan([], { planHead: true, readOnly: true, replay: true, ...extra })
      const h = container.querySelector<HTMLElement>('.wb-board')?.style.height
      unmount()
      return h
    }
    const seen = {
      plan: heightOf({ plans: [eg], activeId: 'eg' }),
      stack: heightOf({ plans: [gebaeudeDoc], activeId: 'gebaeude', building: { ...aBuilding, floors: [0, 1, 2] } }),
      folded: heightOf({ plans: [gebaeudeDoc], activeId: 'gebaeude', building: { ...aBuilding, floors: [0, 1, 2] }, incidentId: 'folded' }),
      tafel: heightOf({ tafel: { seed: () => ({}) }, incidentId: 'inc' }),
    }
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    expect(seen).toEqual({ plan: '250px', stack: '238px', folded: '202px', tafel: '184px' })
  })

  it('keeps the way from the picker back to the stack', () => {
    renderPlan([], { plans: [umrisse], activeId: 'osm', building: aBuilding, onBuildingFace: () => {}, objectAddress: 'Schlossgasse 9', readOnly: true, replay: true })
    expect(screen.getByRole('button', { name: appConfig.copy.whiteboard.backToBuilding })).toBeTruthy()
    expect(document.querySelector('.wb-object')).toBeNull()
  })
})

// sweep 25.11.2026 #12: the Lage's seed rule (MapView · relationship, 15.09.) – a selected Trupp
// chip lit the water source at the far end of its hose, which read as «that is selected too»
describe('the relationship halo on the Plan', () => {
  const hyd: BoardAnno = { id: 's2', kind: 'symbol', symbol: 'FW Hydrant', label: 'H-142', x: 0.8, y: 0.8, floor: 0 }
  const hose = { id: 'l9', kind: 'draw', pts: [[0.5, 0.5, 0], [0.8, 0.8, 0]], floor: 0,
    startAttachment: { target: { kind: 'object', id: 'c1' } }, endAttachment: { target: { kind: 'object', id: 's2' } } } as BoardAnno

  it('is not seeded from a selected Trupp chip', () => {
    const { container } = renderPlan([chip, hyd, hose])
    mouseDown(screen.getByText('Trupp 1'))
    expect(container.querySelectorAll('.network-halo')).toHaveLength(0)
    expect(container.querySelectorAll('.wb-anno.network')).toHaveLength(0)
  })

  it('…while a selected symbol still lights its hose and what hangs on it', () => {
    const { container } = renderPlan([chip, hyd, hose])
    mouseDown(container.querySelector('.wb-symbol')!)
    // the halo sits on a networked object that is NOT the selected one: the chip at the far end
    expect(container.querySelectorAll('.wb-resource.network .network-halo')).toHaveLength(1)
  })
})

// A drag on the sheet writes it ONCE, on release (Whiteboard · showDrag / landDrag, KP phone
// 29.11.2026): a write per move rendered the whole workspace and fed the sync a sample per frame.
// The moves are drawn from the board's own live layer, so the ink still follows the finger.
describe('a drag on the plan writes the sheet once', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(400)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400)
  })
  afterEach(() => { vi.restoreAllMocks() })
  const MOVES = 40
  const lastWrite = (onChange: ReturnType<typeof vi.fn>, id: string) =>
    (onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardAnno[]).find((a) => a.id === id)
  /** `MOVES` pointer moves on `el`, +1px each from (x, y), then the release one px further */
  const drag = (el: Element, x: number, y: number) => {
    mouseDown(el, { clientX: x, clientY: y, pointerId: 1 })
    for (let k = 1; k <= MOVES; k++) fireEvent.pointerMove(el, { clientX: x + k, clientY: y, pointerId: 1 })
  }
  const release = (el: Element, x: number, y: number) => fireEvent.pointerUp(el, { clientX: x + MOVES + 1, clientY: y, pointerId: 1 })

  it('a mouse drags a Leitung that is not selected, by the whole way from the press', () => {
    const { container, onChange } = renderPlan([{ ...line, lineNo: 1 }])
    const hit = hitShape(container)
    drag(hit, 200, 200)
    release(hit, 200, 200)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(lastWrite(onChange, 'l1')?.pts?.[0][0]).toBeCloseTo(0.2 + MOVES / 400)
    expect(container.querySelector('.wb-follow')).toBeNull()
  })

  it('a flicked label of a Leitung that is not selected moves, though the mouse left it with the first move', () => {
    const { container, onChange } = renderPlan([{ ...line, lineNo: 1, label: 'Nordseite' }])
    const label = screen.getByText('Nordseite')
    mouseDown(label, { clientX: 200, clientY: 200, pointerId: 1 })
    fireEvent.pointerMove(container.querySelector('.wb-canvas')!, { clientX: 300, clientY: 200, pointerId: 1 })
    release(label, 300, 200)
    expect(lastWrite(onChange, 'l1')?.labelDx).toBeCloseTo(100 / 400)
  })

  it('a Linie vertex: 40 moves are drawn, ONE write and ONE board.edit on release', () => {
    const bent: BoardAnno = { id: 'l1', kind: 'draw', pts: [[0.2, 0.2, 0], [0.5, 0.5, 0], [0.8, 0.8, 0]], floor: 0 }
    const emit = vi.fn()
    const { container, onChange } = renderPlan([bent], { emit, focus: { x: 0.5, y: 0.5, floor: 0, annoId: 'l1', nonce: 1 } })
    const grip = container.querySelectorAll('.wb-vertex')[1]
    const drawn = () => container.querySelector('.wb-ink-svg polyline')?.getAttribute('points')
    const before = drawn()
    onChange.mockClear()
    drag(grip, 200, 200)
    expect(onChange).not.toHaveBeenCalled()
    // …and the node is drawn where the finger is
    expect(drawn()).not.toBe(before)
    release(grip, 200, 200)
    expect(onChange).toHaveBeenCalledTimes(1)
    const pts = lastWrite(onChange, 'l1')?.pts
    expect(pts?.[1][0]).toBeCloseTo(0.5 + (MOVES + 1) / 400)
    expect(emit.mock.calls.filter(([op]) => op === 'board.edit')).toEqual([['board.edit', { id: 'l1', planId: 'tafel', patch: { pts } }]])
  })

  it('an Absperrkreis radius grip: 40 moves are drawn, ONE write and ONE board.edit on release', () => {
    const cordon: BoardAnno = { id: 'k1', kind: 'circle', x: 0.5, y: 0.5, floor: 0, radiusN: 0.2 }
    const emit = vi.fn()
    const { container, onChange } = renderPlan([cordon], { emit })
    mouseDown(container.querySelector('.wb-ink-svg circle[style]')!, { clientX: 200, clientY: 200, pointerId: 1 })
    fireEvent.pointerUp(container.querySelector('.wb-ink-svg circle[style]')!, { clientX: 200, clientY: 200, pointerId: 1 })
    const grip = screen.getByRole('button', { name: appConfig.copy.whiteboard.dragRadius })
    const ringR = () => container.querySelector('.wb-ink-svg circle')?.getAttribute('r')
    const before = ringR()
    onChange.mockClear()
    drag(grip, 300, 200)
    expect(onChange).not.toHaveBeenCalled()
    expect(ringR()).not.toBe(before)
    release(grip, 300, 200)
    expect(onChange).toHaveBeenCalledTimes(1)
    // the radius is the pointer’s distance from the centre at x 200: 141 px of a 400 px sheet
    const radiusN = lastWrite(onChange, 'k1')?.radiusN
    expect(radiusN).toBeCloseTo((100 + MOVES + 1) / 400)
    expect(emit.mock.calls.filter(([op]) => op === 'board.edit')).toEqual([['board.edit', { id: 'k1', planId: 'tafel', patch: { radiusN } }]])
  })

  it('a stroke body drag: 40 moves are drawn, ONE write and ONE board.move on release', () => {
    const emit = vi.fn()
    const { container, onChange } = renderPlan([line], { emit })
    const hit = hitShape(container)
    const drawn = () => container.querySelector('.wb-ink-svg polyline')?.getAttribute('points')
    const before = drawn()
    onChange.mockClear()
    drag(hit, 100, 100)
    expect(onChange).not.toHaveBeenCalled()
    expect(drawn()).not.toBe(before)
    release(hit, 100, 100)
    expect(onChange).toHaveBeenCalledTimes(1)
    const pts = lastWrite(onChange, 'l1')?.pts
    expect(pts?.[0][0]).toBeCloseTo(0.2 + (MOVES + 1) / 400)
    expect(emit.mock.calls.filter(([op]) => op === 'board.move')).toEqual([['board.move', { id: 'l1', pts, planId: 'tafel' }]])
  })

  it('the selection bar ✥: 40 moves are drawn, ONE write and ONE board.move per member on release', () => {
    const box: BoardAnno = { id: 'f1', kind: 'shape', shape: 'square', x: 0.3, y: 0.3, sizeN: 0.1, floor: 0 }
    const emit = vi.fn()
    const { container, onChange } = renderPlan([line, box], { emit })
    mouseDown(hitShape(container))
    fireEvent.pointerUp(hitShape(container), { pointerType: 'mouse' })
    const grip = within(screen.getByRole('toolbar', { name: appConfig.copy.drawingEditor.selectionBar })).getByRole('button', { name: appConfig.copy.drawingEditor.move })
    const drawn = () => container.querySelector('.wb-ink-svg polyline')?.getAttribute('points')
    const before = drawn()
    onChange.mockClear()
    drag(grip, 100, 100)
    expect(onChange).not.toHaveBeenCalled()
    expect(drawn()).not.toBe(before)
    release(grip, 100, 100)
    expect(onChange).toHaveBeenCalledTimes(1)
    const pts = lastWrite(onChange, 'l1')?.pts
    expect(pts?.[0][0]).toBeCloseTo(0.2 + (MOVES + 1) / 400)
    // the Form beside it was not in the selection
    expect(lastWrite(onChange, 'f1')).toBe(box)
    expect(emit.mock.calls.filter(([op]) => op === 'board.move')).toEqual([['board.move', { id: 'l1', pts, planId: 'tafel' }]])
  })

  /** select `id` by a tap on its ink and hand back the selection bar's ✥ */
  const barMoveOf = (container: HTMLElement) => {
    mouseDown(hitShape(container))
    fireEvent.pointerUp(hitShape(container), { pointerType: 'mouse' })
    return within(screen.getByRole('toolbar', { name: appConfig.copy.drawingEditor.selectionBar })).getByRole('button', { name: appConfig.copy.drawingEditor.move })
  }

  // review of #904 (29.11.2026): the drag held a whole copy of each member, so the release put the
  // old name back over the one another device had given it meanwhile
  it('the selection bar ✥: a field another device changed during the drag survives the release', () => {
    const blue: BoardAnno = { ...line, color: '#1f6feb' }
    const { container, onChange, remoteWrite } = renderPlan([blue])
    const grip = barMoveOf(container)
    onChange.mockClear()
    drag(grip, 100, 100)
    remoteWrite([{ ...blue, color: '#e8392b' }])
    for (let k = 1; k <= 5; k++) fireEvent.pointerMove(grip, { clientX: 100 + MOVES + k, clientY: 100, pointerId: 1 })
    release(grip, 100 + 5, 100)
    expect(onChange).toHaveBeenCalledTimes(1)
    const written = lastWrite(onChange, 'l1')
    expect(written?.color).toBe('#e8392b')
    expect(written?.pts?.[0][0]).toBeCloseTo(0.2 + (MOVES + 6) / 400)
  })

  // third review of #904 (29.11.2026): the release laid the drag on this RENDER's sheet, so a
  // member another device removed – in the store, not yet rendered – was written back, with a row
  it('the selection bar ✥ on a group: a member another device removed before the release rendered stays removed, no row', () => {
    const box: BoardAnno = { id: 'f1', kind: 'shape', shape: 'square', x: 0.3, y: 0.3, sizeN: 0.1, floor: 0 }
    const emit = vi.fn()
    let now = [line, box]
    const { container, onChange } = renderPlan([line, box], { emit, sheetNow: () => now })
    armMehrfach()
    const stage = container.querySelector('.wb-stage > div')!
    mouseDown(stage, { clientX: 0, clientY: 0, pointerId: 9 })
    fireEvent.pointerMove(stage, { clientX: 400, clientY: 400, pointerId: 9 })
    fireEvent.pointerUp(stage, { clientX: 400, clientY: 400, pointerId: 9 })
    const grip = within(screen.getByRole('toolbar', { name: appConfig.copy.drawingEditor.selectionBar })).getByRole('button', { name: appConfig.copy.drawingEditor.move })
    onChange.mockClear()
    drag(grip, 100, 100)
    now = [line] // the store has the removal; this render does not
    release(grip, 100, 100)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(lastWrite(onChange, 'f1')).toBeUndefined()
    expect(lastWrite(onChange, 'l1')?.pts?.[0][0]).toBeCloseTo(0.2 + (MOVES + 1) / 400)
    expect(emit.mock.calls.filter(([op]) => op === 'board.move').map(([, p]) => (p as { id: string }).id)).toEqual(['l1'])
  })

  it('a stroke body drag: a stroke another device removed before the release rendered stays removed, no row', () => {
    const emit = vi.fn()
    let now = [line]
    const { container, onChange } = renderPlan([line], { emit, sheetNow: () => now })
    onChange.mockClear()
    drag(hitShape(container), 100, 100)
    now = []
    release(hitShape(container), 100, 100)
    expect(onChange.mock.calls.flatMap(([n]) => n as BoardAnno[]).filter((a) => a.id === 'l1')).toEqual([])
    expect(emit.mock.calls.filter(([op]) => op === 'board.move')).toEqual([])
  })

  // …and the Durchgang on a moved Wand is logged where the release seated it: the release frame is
  // shown and landed in one go, before any render, so the last rendered frame is one move behind
  it('the selection bar ✥ on a Wand: the Durchgang’s board.edit names the seat the sheet stores', () => {
    const wand: BoardAnno = { id: 'l1', kind: 'draw', role: 'wand', floor: 0, pts: [[0.2, 0.5, 0], [0.8, 0.5, 0]] }
    const tuer: BoardAnno = { id: 'd1', kind: 'symbol', symbol: 'GB Ture Durchgang', x: 0.4, y: 0.5, floor: 0, rotation: 0, onWall: 'l1' }
    const emit = vi.fn()
    const { container, onChange } = renderPlan([wand, tuer], { emit })
    const grip = barMoveOf(container)
    onChange.mockClear()
    drag(grip, 100, 100)
    release(grip, 100 + 20, 100)
    const seated = lastWrite(onChange, 'd1')
    expect(seated?.x).toBeCloseTo(0.4 + (MOVES + 21) / 400)
    expect(emit.mock.calls.filter(([op, p]) => op === 'board.edit' && (p as { id: string }).id === 'd1'))
      .toEqual([['board.edit', { id: 'd1', patch: { x: seated?.x, y: seated?.y, floor: seated?.floor, rotation: seated?.rotation }, planId: 'tafel' }]])
  })

  // review of #904: an Absperrkreis or Form resize closed the plan step BEFORE it wrote, so a Karte
  // twin's write – taken by the store's own stack – left the plan's step behind (two ↶)
  it('a turn / size grip writes before its step closes', () => {
    const cordon: BoardAnno = { id: 'k1', kind: 'circle', x: 0.5, y: 0.5, floor: 0, radiusN: 0.2 }
    const onStepEnd = vi.fn()
    const { container, onChange } = renderPlan([cordon], { onStepEnd })
    mouseDown(container.querySelector('.wb-ink-svg circle[style]')!, { clientX: 200, clientY: 200, pointerId: 1 })
    fireEvent.pointerUp(container.querySelector('.wb-ink-svg circle[style]')!, { clientX: 200, clientY: 200, pointerId: 1 })
    const grip = screen.getByRole('button', { name: appConfig.copy.whiteboard.dragRadius })
    onChange.mockClear()
    onStepEnd.mockClear()
    drag(grip, 300, 200)
    release(grip, 300, 200)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onStepEnd).toHaveBeenCalled()
    expect(onChange.mock.invocationCallOrder[0]).toBeLessThan(onStepEnd.mock.invocationCallOrder[0])
  })

  // review of #904: the sheet unmounting mid-drag (the Karte/Plan switch) dropped the move the user
  // saw and left its undo step empty – it is written as shown
  it('a drag the sheet unmounts under is written as it was shown', () => {
    const { container, onChange, unmount } = renderPlan([line])
    onChange.mockClear()
    drag(hitShape(container), 100, 100)
    expect(onChange).not.toHaveBeenCalled()
    unmount()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(lastWrite(onChange, 'l1')?.pts?.[0][0]).toBeCloseTo(0.2 + MOVES / 400)
  })

  // second review of #904 (29.11.2026): the armed ⟳'s gesture closes in a PASSIVE cleanup, after
  // the sheet's layout cleanup wrote the drag – it wrote it again, with its audit rows
  it('an armed turn the sheet unmounts under is written once, and logs nothing', () => {
    const emit = vi.fn()
    const onStepEnd = vi.fn()
    const { container, onChange, unmount } = renderPlan([line], { emit, onStepEnd })
    tapOn(hitShape(container))
    tapOn(within(screen.getByRole('toolbar', { name: appConfig.copy.drawingEditor.selectionBar })).getByRole('button', { name: appConfig.copy.shapes.rotate }))
    const canvas = container.querySelector('.wb-canvas')!
    onChange.mockClear()
    emit.mockClear()
    onStepEnd.mockClear()
    mouseDown(canvas, { clientX: 300, clientY: 100, pointerId: 3 })
    for (let k = 1; k <= MOVES; k++) fireEvent.pointerMove(window, { clientX: 300, clientY: 100 + k * 3, pointerId: 3 })
    expect(onChange).not.toHaveBeenCalled()
    unmount()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(emit.mock.calls.filter(([op]) => op === 'board.move')).toEqual([])
    expect(onStepEnd).not.toHaveBeenCalled()
  })

  describe('a group moved on a sheet with storey drawings (Modul 6)', () => {
    const modul6: PlanDocument = { id: 'modul6', code: 'M6', title: 'Modul 6', subtitle: '', imageUrl: '/plans/modul6.pdf', orientation: 'landscape' }
    const sheetFloors = [
      { page: 0, index: 0, name: 'EG', clip: [0, 0, 0.5, 1] as [number, number, number, number] },
      { page: 0, index: 1, name: '1OG', clip: [0.5, 0, 1, 1] as [number, number, number, number] },
    ]
    /** a Treppe on the EG drawing over EG–1. OG, and a Linie beside it, both selected (Mehrfach) */
    const treppe: BoardAnno = { id: 's1', kind: 'symbol', symbol: 'VKF Feuer', label: 'Treppe', x: 0.3, y: 0.5, floorFrom: 0, floorTo: 1 }
    const groupGrip = (annos: BoardAnno[]) => {
      const emit = vi.fn()
      const r = renderPlan(annos, { emit, plans: [modul6], activeId: 'modul6', sheetFloors })
      armMehrfach()
      const stage = r.container.querySelector('.wb-stage > div')!
      mouseDown(stage, { clientX: 0, clientY: 0, pointerId: 9 })
      fireEvent.pointerMove(stage, { clientX: 400, clientY: 400, pointerId: 9 })
      fireEvent.pointerUp(stage, { clientX: 400, clientY: 400, pointerId: 9 })
      const grip = within(screen.getByRole('toolbar', { name: appConfig.copy.drawingEditor.selectionBar })).getByRole('button', { name: appConfig.copy.drawingEditor.move })
      r.onChange.mockClear()
      return { ...r, emit, grip }
    }

    // the move compared each frame with the last render, so it put the press's Von/Bis back over
    // the ones another device set during the drag
    it('a move inside its own drawing keeps the Von/Bis another device set during the drag', () => {
      const { grip, onChange, remoteWrite, emit } = groupGrip([treppe, line])
      mouseDown(grip, { clientX: 100, clientY: 100, pointerId: 1 })
      fireEvent.pointerMove(grip, { clientX: 110, clientY: 100, pointerId: 1 })
      remoteWrite([{ ...treppe, floorTo: 2 }, line])
      fireEvent.pointerMove(grip, { clientX: 120, clientY: 100, pointerId: 1 })
      fireEvent.pointerUp(grip, { clientX: 120, clientY: 100, pointerId: 1 })
      expect(onChange).toHaveBeenCalledTimes(1)
      const written = lastWrite(onChange, 's1')
      expect(written).toMatchObject({ x: 0.35, floorFrom: 0, floorTo: 2 })
      expect(written?.storey).toBeUndefined()
      // …and the Verlauf replays what the sheet stores
      expect(emit.mock.calls.find(([op, q]) => op === 'board.move' && (q as { id: string }).id === 's1')?.[1])
        .toMatchObject({ floorFrom: 0, floorTo: 2, storey: null })
    })

    // dragged into the 1. OG's drawing and released back in its own before React rendered the
    // crossing: the release frame was compared with the OLD render, so the crossing's storey (and
    // its removal of Von/Bis) rode along to the write
    it('a symbol dragged into the next drawing and back before a render lands on its own storey, Von/Bis kept', () => {
      const { grip, onChange } = groupGrip([treppe, line])
      mouseDown(grip, { clientX: 100, clientY: 100, pointerId: 1 })
      fireEvent.pointerMove(grip, { clientX: 110, clientY: 100, pointerId: 1 })
      act(() => {
        fireEvent.pointerMove(grip, { clientX: 200, clientY: 100, pointerId: 1 }) // x 0.55: the 1. OG drawing
        fireEvent.pointerUp(grip, { clientX: 120, clientY: 100, pointerId: 1 }) // x 0.35: back in the EG's
      })
      expect(onChange).toHaveBeenCalledTimes(1)
      const written = lastWrite(onChange, 's1')
      expect(written).toMatchObject({ x: 0.35, floorFrom: 0, floorTo: 1 })
      expect(written?.storey).toBeUndefined()
    })

    // …and a release in the next drawing still takes its storey: the span steps with it
    it('a release in the next drawing steps the span to its storey', () => {
      const { grip, onChange } = groupGrip([treppe, line])
      mouseDown(grip, { clientX: 100, clientY: 100, pointerId: 1 })
      fireEvent.pointerMove(grip, { clientX: 110, clientY: 100, pointerId: 1 })
      fireEvent.pointerMove(grip, { clientX: 200, clientY: 100, pointerId: 1 })
      fireEvent.pointerUp(grip, { clientX: 200, clientY: 100, pointerId: 1 })
      expect(lastWrite(onChange, 's1')).toMatchObject({ x: 0.55, floorFrom: 1, floorTo: 2 })
    })
  })
})

// UX sweep 29.11.2026 – one selection rule with the Lage (blocks 2, 11, 17): a doc change keeps
// the selection while its object exists (lib/pruneSelection), arming a tool ends it, and
// «Leitung zeigen»'s flash ends an earlier one
describe('the Plan selection, by the Lage rule', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(400)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400)
  })
  afterEach(() => { vi.restoreAllMocks() })

  const brand: BoardAnno = { id: 's1', kind: 'symbol', x: 0.5, y: 0.5, floor: 0, symbol: 'brand', label: 'Brand' }
  const selected = () => screen.queryAllByRole('button', { name: appConfig.copy.remove }).length > 0
  const pickBrand = (c: HTMLElement) => mouseDown(c.querySelector('.wb-symbol')!)
  type Focus = React.ComponentProps<typeof Whiteboard>['focus']
  const history = { current: null as { undo: (expect?: string) => boolean; redo: (expect?: string) => boolean } | null }
  function Controlled({ initial, focus }: { initial: BoardAnno[]; focus: Focus }) {
    const [annos, setAnnos] = useState(initial)
    const [hist, setHist] = useState({})
    return <Whiteboard
      plans={[tafel]} activeId="tafel" annos={annos} onChange={setAnnos}
      building={null} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
      sym={sym} onRecent={() => {}} log={() => {}} hist={hist} setHist={setHist} focus={focus} historyRef={history}
    />
  }

  it('↶ and ↷ keep the selection while its object stays on the sheet', () => {
    const { container } = render(<Controlled initial={[brand]} focus={null} />)
    const el = container.querySelector('.wb-symbol')!
    mouseDown(el, { clientX: 200, clientY: 200, pointerId: 1 })
    fireEvent.pointerMove(el, { clientX: 260, clientY: 240, pointerId: 1 })
    fireEvent.pointerUp(el, { clientX: 260, clientY: 240, pointerId: 1 })
    expect(selected()).toBe(true)
    act(() => { history.current!.undo() })
    expect(selected()).toBe(true)
    act(() => { history.current!.redo() })
    expect(selected()).toBe(true)
  })

  it('a merge that takes the object drops the selection – it does not come back with the object', () => {
    const { container, remoteWrite } = renderPlan([brand])
    pickBrand(container)
    remoteWrite([])
    remoteWrite([brand])
    expect(selected()).toBe(false)
  })

  it('a Mehrfach group a merge leaves with one member becomes that member\'s selection', () => {
    const { container, remoteWrite } = renderPlan([brand, { ...brand, id: 's2', x: 0.6, y: 0.6, label: 'Rauch' }])
    armMehrfach()
    const stage = container.querySelector('.wb-stage > div')!
    mouseDown(stage, { clientX: 0, clientY: 0, pointerId: 1 })
    fireEvent.pointerMove(stage, { clientX: 400, clientY: 400, pointerId: 1 })
    fireEvent.pointerUp(stage, { clientX: 400, clientY: 400, pointerId: 1 })
    expect(selected()).toBe(false) // a group has the bar, not a panel
    remoteWrite([brand])
    expect(selected()).toBe(true)
  })

  it('arming a tool ends the selection: no panel after ✕, and Delete removes nothing', () => {
    const { container, onChange } = renderPlan([brand])
    pickBrand(container)
    fireEvent.click(screen.getByRole('button', { name: 'Fläche' }))
    fireEvent.keyDown(window, { key: 'Delete' })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Fläche' }))
    expect(selected()).toBe(false)
  })

  // lead's Sol check of #888: a finger resting on a chip while a tool is armed (by a key) – its
  // release must not select under the tool, and Delete must not reach what it would have selected
  it('a tool armed under a resting finger drops the press: nothing selected, Delete removes nothing', () => {
    const { container, onChange } = renderPlan([brand])
    fireEvent.pointerDown(container.querySelector('.wb-symbol')!, { pointerType: 'touch', isPrimary: true, pointerId: 5, clientX: 200, clientY: 200 })
    fireEvent.click(screen.getByRole('button', { name: 'Fläche' }))
    act(() => { window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 5, clientX: 200, clientY: 200 })) })
    fireEvent.keyDown(window, { key: 'Delete' })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Fläche' }))
    expect(selected()).toBe(false)
  })

  it('the Mehrfach toggle ends it too', () => {
    const { container } = renderPlan([brand])
    pickBrand(container)
    armMehrfach()
    fireEvent.click(screen.getByRole('button', { name: 'Mehrfach' }))
    expect(selected()).toBe(false)
  })

  it('«Leitung zeigen» flashes the line and ends an earlier selection', () => {
    const { container, rerender } = render(<Controlled initial={[brand, line]} focus={null} />)
    pickBrand(container)
    expect(selected()).toBe(true)
    rerender(<Controlled initial={[brand, line]} focus={{ x: 0.5, y: 0.5, floor: 0, annoId: 'l1', flash: true, nonce: 2 }} />)
    expect(selected()).toBe(false)
    // shown, not opened: the line wears the flash outline (WbInkLayer · flashId) and no grips
    expect(container.querySelector('.wb-ink-svg polyline[stroke-opacity="0.3"]')).not.toBeNull()
    expect(container.querySelectorAll('.wb-vertex')).toHaveLength(0)
  })
})

// lead's Sol check of #888: a Messpunkt picked from the Gebäude's readings list selects it and
// leaves an armed tool (and its draft) as it is – main's behaviour; the Delete gate keeps the
// hidden selection harmless
describe('the Gebäude readings list', () => {
  it('a pick keeps the armed tool', () => {
    const mp: BoardAnno = { id: 'm1', kind: 'symbol', symbol: 'FW Messpunkt', x: 0.5, y: 0.5, floor: 0, fields: { Raum: 'Gang', CO: '40' } }
    const { container } = render(<Whiteboard
      plans={[gebaeudeDoc]} activeId="gebaeude" annos={[mp]} onChange={() => {}}
      building={aBuilding} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
      sym={sym} onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={null}
    />)
    fireEvent.click(screen.getByRole('button', { name: 'Linie' }))
    expect(container.querySelector('.wb-ink')).not.toBeNull()
    fireEvent.click(within(container.querySelector('.wb-readings')!).getByText('Gang'))
    expect(container.querySelector('.wb-ink')).not.toBeNull()
  })
})
