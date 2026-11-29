// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { createRef, useImperativeHandle, useRef, useState, type ComponentProps, type RefObject } from 'react'
import { appConfig } from '../config/appConfig'
import { fillTemplate } from '../lib/format'
import { TYPED_IDLE_MS, landTyped } from '../lib/liveText'
import { createUndoTimeline, type UndoTimeline } from '../lib/undoTimeline'
import { useUndoableDoc, type UndoableDoc } from '../lib/useUndoableDoc'
import type { Doc } from '../lib/workspace'
import type { SymbolsApi } from '../lib/useSymbols'
import type { BoardAnno, Entity, PlanDocument } from '../types'
import { MapDetailPanels, type MapDetailPanelsProps } from '../workspace/MapDetailPanels'
import { Whiteboard, type PlanLogExtra } from './Whiteboard'
import type { BoardHistory } from './useBoardDoc'
import type { ContextPanel as RealPanel } from './ContextPanel'

/* A Notiz whose text field goes away while it still has the caret – ✕, «Entfernen», ✓ on the
   sheet, a tap elsewhere – gets no blur. Its typing step stayed open, and the NEXT act's ↶ took the
   Notiz edit back with it (sweep 26.11.2026, found in #792). The Notiz panel and the Plan's editor
   on the sheet here are the real ones; the symbol's panel is a stand-in that hands the test its
   write door, so a rename is one call. */
type PanelProps = ComponentProps<typeof RealPanel>
const symbolPanel = vi.hoisted(() => ({ props: null as PanelProps | null }))
vi.mock('./ContextPanel', async (importOriginal) => {
  const real = await importOriginal<typeof import('./ContextPanel')>()
  return {
    ...real,
    ContextPanel: (p: PanelProps) => {
      if (p.subject === 'note') return <real.ContextPanel {...p} />
      symbolPanel.props = p
      return null
    },
  }
})

class RO { observe() {} unobserve() {} disconnect() {} }
beforeAll(() => {
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= RO
  const el = Element.prototype as unknown as Record<string, unknown>
  el.setPointerCapture ??= () => {}
  el.releasePointerCapture ??= () => {}
  el.hasPointerCapture ??= () => false
})
afterEach(() => { cleanup(); symbolPanel.props = null })

const N = appConfig.copy
/** the Verlauf row of a Notiz that now says `value` (lib/entityEdit, the Lage's wording) */
const written = (value: string) => fillTemplate(N.log.noteWritten, { value })
/** type into the open Notiz panel with the caret in it, and leave it there */
const typeNote = (text: string) => {
  const field = document.querySelector<HTMLTextAreaElement>('.ctx-note-input')!
  act(() => { field.focus() })
  fireEvent.change(field, { target: { value: text } })
}
const closeNote = () => fireEvent.click(screen.getByRole('button', { name: N.closeDialog }))
const removeNote = () => fireEvent.click(screen.getAllByRole('button', { name: N.remove })[0])
/** the Fahrzeug's name typed and taken in its panel, as the name list does it */
const rename = (label: string) => {
  act(() => { symbolPanel.props!.onPatch({ label }, 'typing') })
  act(() => { symbolPanel.props!.onPatch({ label }, 'commit') })
}

const vehicle = { id: 'v1', kind: 'symbol', symbol: appConfig.symbols.vehicleName, label: 'TLF' } as const

/* ── the Lage ─────────────────────────────────────────────────────────────────────────────────── */

type Open = 'note' | 'symbol' | null
/** The Lage's two panels over the Karte's own history; every step it lays is a timeline entry, as
 *  IncidentWorkspace records them. `show` picks the panel; `noteTextLive` / `noteTextEnd` are
 *  IncidentWorkspace's, minus the auto-width (the workspace itself: harness.writes › (n)). */
function LageRig({ entities, timeline, karte, show }: { entities: Entity[]; timeline: UndoTimeline; karte: RefObject<UndoableDoc<Doc> | null>; show: RefObject<((open: Open) => void) | null> }) {
  const kd = useUndoableDoc<Doc>({ entities, drawings: [] }, false, (step) => {
    timeline.push({ domain: 'karte', label: 'Karte', undo: () => karte.current?.undo(step), redo: () => karte.current?.redo(step) })
  })
  useImperativeHandle(karte, () => kd)
  const [open, setOpen] = useState<Open>(null)
  useImperativeHandle(show, () => setOpen)
  const titleLiveRef = useRef(false)
  const patchEntity = (id: string, p: Partial<Entity>) => kd.commit((d) => ({ ...d, entities: d.entities.map((e) => (e.id === id ? { ...e, ...p } : e)) }))
  const byId = (id: string) => kd.doc.entities.find((e) => e.id === id) ?? null
  const given: Partial<MapDetailPanelsProps> = {
    detailSlotFree: true, tacticalLocked: false, readOnly: false, tool: 'select',
    selected: open === 'symbol' ? byId('v1') : null, noteEntity: open === 'note' ? byId('n1') : null,
    selectedDrawing: null, selectedDrawingId: null, drawings: [], entities: kd.doc.entities, effTrupps: [], rosterNames: [],
    pickablePersonnel: [], objects: [], timeline: [], titleLiveRef, entityTypedAt: { current: new Map() },
    sym: { byName: {}, symbols: [] } as unknown as MapDetailPanelsProps['sym'], doc: kd.doc,
    rosterFieldHints: () => undefined, personStatus: () => undefined, rosterRank: {}, isVisible: () => true,
    vehicleOverrides: {}, layers: [], emit: () => {}, commitEntityFields: vi.fn(), linkRosterFields: () => {},
    beginDrag: kd.beginDrag, endDrag: kd.endDrag, setDocRaw: kd.setDocRaw, patchEntity,
    undoGroup: () => timeline.group(), notePlacedId: null, setNoteDefaults: () => {},
    setNotePanelId: () => setOpen(null),
    noteTextLive: (id, v) => {
      if (!titleLiveRef.current) { titleLiveRef.current = true; kd.beginDrag() }
      kd.setDocRaw((d) => ({ ...d, entities: d.entities.map((e) => (e.id === id ? { ...e, label: v } : e)) }))
    },
    noteTextEnd: (id, v) => {
      const live = titleLiveRef.current
      titleLiveRef.current = false
      const note = kd.current().entities.find((e) => e.id === id)
      if (live) { if (note) kd.endDrag(); return }
      if (note && (note.label ?? '') !== v) patchEntity(id, { label: v })
    },
    deleteEntity: async (id) => { kd.commit((d) => ({ ...d, entities: d.entities.filter((e) => e.id !== id) })); return true },
  }
  return <MapDetailPanels {...given as MapDetailPanelsProps} />
}

describe('a Notiz panel that goes without a blur ends its typing step – on the Lage', () => {
  const where = { coord: [7.6, 47.5] as [number, number], layer: 'lage' as const }
  const note: Entity = { id: 'n1', kind: 'note', label: 'Alt', ...where }
  const mount = () => {
    const timeline = createUndoTimeline()
    const karte = createRef<UndoableDoc<Doc>>()
    const show = createRef<(open: Open) => void>()
    render(<LageRig entities={[{ ...vehicle, ...where }, note]} timeline={timeline} karte={karte} show={show} />)
    const now = () => {
      const es = karte.current!.current().entities
      return { vehicle: es.find((e) => e.id === 'v1')?.label, note: es.find((e) => e.id === 'n1')?.label }
    }
    return { timeline, now, open: (o: Open) => act(() => show.current!(o)) }
  }

  it('closed: the next rename’s ↶ gives back the name and leaves the Notiz text', () => {
    const { timeline, now, open } = mount()
    open('note')
    typeNote('Wasser ab 14:20')
    closeNote()
    open('symbol')
    rename('TLF 2')
    act(() => { timeline.undo() })
    expect(now()).toEqual({ vehicle: 'TLF', note: 'Wasser ab 14:20' })
  })

  it('removed: the next rename’s ↶ does not bring the Notiz back', async () => {
    const { timeline, now, open } = mount()
    open('note')
    typeNote('Wasser ab 14:20')
    await act(async () => { removeNote() })
    open('symbol')
    rename('TLF 2')
    act(() => { timeline.undo() })
    expect(now()).toEqual({ vehicle: 'TLF', note: undefined })
    // …the ↶ after it gives the Notiz back as it was removed, with what was typed, and the
    // typing is a step of its own: the next ↶ takes back only that
    act(() => { timeline.undo() })
    expect(now()).toEqual({ vehicle: 'TLF', note: 'Wasser ab 14:20' })
    act(() => { timeline.undo() })
    expect(now()).toEqual({ vehicle: 'TLF', note: 'Alt' })
  })
})

/* ── the Plan ─────────────────────────────────────────────────────────────────────────────────── */

const tafel: PlanDocument = { id: 'tafel', code: 'Tafel', title: 'Leeres Blatt', subtitle: '', imageUrl: '', orientation: 'landscape' }
const modul2: PlanDocument = { id: 'modul2', code: 'M2', title: 'Modul 2', subtitle: '', imageUrl: '', orientation: 'landscape' }
const sym: SymbolsApi = { ready: false, error: false, reload: () => {}, order: [], symbols: [], byName: {} }

type PlanHistory = { undo: (expect?: string) => boolean; redo: (expect?: string) => boolean }
/** what a test does to the rig from outside: another device's write lands, the sheet switches */
type PlanDrive = { setAnnos: (annos: BoardAnno[]) => void; show: (planId: string) => void }
/** The Plan's board over its own per-sheet history; every step it lays is a timeline entry, as
 *  workspace/usePlanStacks records them. `seen` gets the sheet after every write; `seed` is the
 *  history the sheet starts with, stepped through `history`. Both sheets show the same annos – a
 *  Notiz the Karte lends to two sheets. */
function PlanRig({ annos: start, timeline, seen, seed = {}, history, emit, log = () => {}, drive }: { annos: BoardAnno[]; timeline: UndoTimeline; seen: (annos: BoardAnno[]) => void; seed?: BoardHistory; history?: RefObject<PlanHistory | null>; emit?: (op: string, payload?: Record<string, unknown>) => void; log?: (icon: string, text: string, extra?: PlanLogExtra) => void; drive?: RefObject<PlanDrive | null> }) {
  // every sheet as the store holds it NOW, as PlansSurface hands it over (Whiteboard · liveAnnos);
  // `setAnnos` is the shown sheet's
  const [sheets, setSheets] = useState<Record<string, BoardAnno[]>>({ tafel: start })
  const [activeId, setActive] = useState('tafel')
  const now = useRef(sheets)
  const shown = useRef(activeId)
  const put = (planId: string, next: BoardAnno[]) => { now.current = { ...now.current, [planId]: next }; setSheets(now.current) }
  const setAnnos = (next: BoardAnno[]) => put(shown.current, next)
  const show = (planId: string) => { shown.current = planId; setActive(planId) }
  const annos = sheets[activeId] ?? []
  useImperativeHandle(drive, () => ({ setAnnos, show }))
  const own = useRef<PlanHistory | null>(null)
  const historyRef = history ?? own
  const [hist, setHist] = useState(seed)
  return <Whiteboard
    plans={[tafel, modul2]} activeId={activeId} annos={annos} onChange={(next, opts) => { put(opts?.planId ?? activeId, next); seen(next) }} liveAnnos={(planId) => now.current[planId] ?? []}
    building={null} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
    sym={sym} onRecent={() => {}} log={log} focus={null} emit={emit}
    hist={hist} setHist={setHist} historyRef={historyRef}
    onCheckpoint={(_plan, step) => timeline.push({ domain: 'plan', label: 'Plan', undo: () => historyRef.current!.undo(step), redo: () => historyRef.current!.redo(step) })}
    undoGroup={() => timeline.group()}
  />
}

describe('a Notiz panel that goes without a blur ends its typing step – on the Plan', () => {
  const at = { x: 0.5, y: 0.5, floor: 0 }
  // the Plan lays the Notiz's step at its first keystroke, so the fault shows on the NEXT Notiz
  // edit: it folded into whatever step came last – here the rename
  it('closed, then a rename, then typed again: ↶ takes back only the new text', () => {
    const timeline = createUndoTimeline()
    let sheet: BoardAnno[] = []
    const { container } = render(<PlanRig annos={[{ ...vehicle, ...at }, { id: 'n1', kind: 'text', x: 0.3, y: 0.3, floor: 0, text: 'Alt' }]} timeline={timeline} seen={(a) => { sheet = a }} />)
    const now = () => ({ vehicle: sheet.find((a) => a.id === 'v1')?.label, note: sheet.find((a) => a.id === 'n1')?.text })
    const tap = (el: Element) => fireEvent.pointerDown(el, { pointerType: 'mouse', isPrimary: true })
    tap(screen.getByText('Alt'))
    typeNote('Wasser ab 14:20')
    closeNote()
    tap(container.querySelector('.wb-symbol')!)
    rename('TLF 2')
    tap(screen.getByText('Wasser ab 14:20'))
    typeNote('Wasser ab 14:30')
    act(() => { timeline.undo() })
    expect(now()).toEqual({ vehicle: 'TLF 2', note: 'Wasser ab 14:20' })
  })
})

describe('a Notiz typed in the editor on the plan, which goes without a blur', () => {
  const at = { x: 0.5, y: 0.5, floor: 0 }
  const tap = (el: Element) => fireEvent.pointerDown(el, { pointerType: 'mouse', isPrimary: true })
  const typeOnSheet = (text: string) => fireEvent.change(document.querySelector('.wb-text-input')!, { target: { value: text } })
  const done = () => fireEvent.pointerDown(screen.getByRole('button', { name: N.notes.done }))
  /** `placed`: the sheet holds that anno as just put down – its placing is the step on the stack */
  const mount = (annos: BoardAnno[], placed?: string) => {
    const timeline = createUndoTimeline()
    let sheet: BoardAnno[] = annos
    const history = createRef<PlanHistory>()
    const seed: BoardHistory = placed ? { tafel: { past: [{ id: 'placed', snap: annos.filter((a) => a.id !== placed) }], future: [] } } : {}
    if (placed) timeline.push({ domain: 'plan', label: 'Plan', undo: () => history.current!.undo('placed'), redo: () => history.current!.redo('placed') })
    const emit = vi.fn()
    const log = vi.fn<(icon: string, text: string, extra?: PlanLogExtra) => void>()
    const drive = createRef<PlanDrive>()
    const utils = render(<PlanRig annos={annos} timeline={timeline} seen={(a) => { sheet = a }} seed={seed} history={history} emit={emit} log={log} drive={drive} />)
    const now = () => ({ vehicle: sheet.find((a) => a.id === 'v1')?.label, note: sheet.find((a) => a.id === 'n1')?.text })
    /** the audit's edit rows for the Notiz: the text each records, and the sheet */
    const noteEdits = () => emit.mock.calls.filter(([op, p]) => op === 'board.edit' && p?.id === 'n1').map(([, p]) => (p as { patch: { text?: string } }).patch.text)
    const noteEditSheets = () => emit.mock.calls.filter(([op, p]) => op === 'board.edit' && p?.id === 'n1').map(([, p]) => (p as { planId: string }).planId)
    /** the Verlauf rows the board wrote, and the sheet each names (none: the one shown) */
    const rows = () => log.mock.calls.map(([, text]) => text)
    const rowSheets = () => log.mock.calls.map(([, , extra]) => extra?.planId)
    return { ...utils, timeline, now, noteEdits, noteEditSheets, rows, rowSheets, drive: () => drive.current!, sheet: () => sheet }
  }

  // ✓ ends the editor with no blur; its typing marker stayed set, and the next typing in that
  // Notiz folded into the step laid last – here the rename
  it('✓, then a rename, then typed again: ↶ takes back only the new text', () => {
    const { container, timeline, now } = mount([{ ...vehicle, ...at }, { id: 'n1', kind: 'text', x: 0.3, y: 0.3, floor: 0, text: 'Alt' }])
    fireEvent.doubleClick(screen.getByText('Alt'))
    typeOnSheet('Wasser ab 14:20')
    done()
    tap(container.querySelector('.wb-symbol')!)
    rename('TLF 2')
    fireEvent.doubleClick(screen.getByText('Wasser ab 14:20'))
    typeOnSheet('Wasser ab 14:30')
    done()
    act(() => { timeline.undo() })
    expect(now()).toEqual({ vehicle: 'TLF 2', note: 'Wasser ab 14:20' })
  })

  it('↶ until the Notiz is gone: ↷ brings it back with what was typed', () => {
    const { timeline, now, noteEdits } = mount([{ ...vehicle, ...at }, { id: 'n1', kind: 'text', x: 0.3, y: 0.3, floor: 0, text: '' }], 'n1')
    fireEvent.doubleClick(document.querySelector('.wb-text-label')!)
    typeOnSheet('Wasser ab 14:20')
    act(() => { timeline.undo() })
    act(() => { timeline.undo() })
    expect(now().note).toBeUndefined()
    // the typing the ↶ took back leaves no audit row with its text
    expect(noteEdits()).toEqual([])
    act(() => { timeline.redo() })
    act(() => { timeline.redo() })
    expect(now()).toEqual({ vehicle: 'TLF', note: 'Wasser ab 14:20' })
  })

  it('another device removes it while it is typed: no row for the Notiz that is gone', () => {
    const start: BoardAnno[] = [{ ...vehicle, ...at }, { id: 'n1', kind: 'text', x: 0.3, y: 0.3, floor: 0, text: 'Alt' }]
    const { noteEdits, drive } = mount(start)
    fireEvent.doubleClick(screen.getByText('Alt'))
    typeOnSheet('Wasser ab 14:20')
    act(() => drive().setAnnos(start.filter((a) => a.id !== 'n1')))
    expect(noteEdits()).toEqual([])
  })

  // a Notiz the Karte lends to the sheet: its ↶ is the Karte's, which hands the sheet the old text
  // back from outside (no board onRestore). The store lands the drafts before it steps
  // (useObjectStore · undo), so that ↶ meets the typed text as when each key was written.
  it('the Karte’s ↶ gives a projected Notiz its old text back while it is typed: ✓ writes no row', () => {
    const start: BoardAnno[] = [{ ...vehicle, ...at }, { id: 'n1', kind: 'text', x: 0.3, y: 0.3, floor: 0, text: 'Alt' }]
    const { noteEdits, drive } = mount(start)
    fireEvent.doubleClick(screen.getByText('Alt'))
    typeOnSheet('Wasser ab 14:20')
    act(() => { landTyped(); drive().setAnnos(start) })
    done()
    expect(noteEdits()).toEqual([])
  })

  it('a sheet switch while it is typed ends the edit on the sheet it was typed on', () => {
    const { noteEditSheets, rows, rowSheets, drive } = mount([{ ...vehicle, ...at }, { id: 'n1', kind: 'text', x: 0.3, y: 0.3, floor: 0, text: 'Alt' }])
    fireEvent.doubleClick(screen.getByText('Alt'))
    typeOnSheet('Wasser ab 14:20')
    act(() => drive().show('modul2'))
    expect(noteEditSheets()).toEqual(['tafel'])
    expect(rows()).toEqual([written('Wasser ab 14:20')])
    expect(rowSheets()).toEqual(['tafel'])
  })

  it('the board closing while it is typed ends the edit: its one row', () => {
    const { noteEdits, rows, unmount } = mount([{ ...vehicle, ...at }, { id: 'n1', kind: 'text', x: 0.3, y: 0.3, floor: 0, text: 'Alt' }])
    fireEvent.doubleClick(screen.getByText('Alt'))
    typeOnSheet('Wasser ab 14:20')
    unmount()
    expect(noteEdits()).toEqual(['Wasser ab 14:20'])
    expect(rows()).toEqual([written('Wasser ab 14:20')])
  })
})

/* A Notiz written on the Plan reached the audit but never the Verlauf: the session's end compared
   the text with itself (sweep 25.11.2026). One row per editing session, against the text it began
   with – the Lage's wording and rules. */
describe('a Notiz typed on the plan writes its Verlauf row', () => {
  const at = { x: 0.5, y: 0.5, floor: 0 }
  const typeOnSheet = (text: string) => fireEvent.change(document.querySelector('.wb-text-input')!, { target: { value: text } })
  const done = () => fireEvent.pointerDown(screen.getByRole('button', { name: N.notes.done }))
  const blur = () => fireEvent.blur(document.querySelector('.wb-text-input')!)
  const mount = (text = 'Alt') => {
    const log = vi.fn<(icon: string, text: string) => void>()
    const timeline = createUndoTimeline()
    let sheet: BoardAnno[] = []
    render(<PlanRig annos={[{ ...vehicle, ...at }, { id: 'n1', kind: 'text', x: 0.3, y: 0.3, floor: 0, text }]} timeline={timeline} seen={(a) => { sheet = a }} log={log} />)
    const open = () => fireEvent.doubleClick(document.querySelector('.wb-text-label')!)
    return { timeline, open, rows: () => log.mock.calls.map(([, t]) => t), note: () => sheet.find((a) => a.id === 'n1')?.text }
  }

  it('typed, the field blurred: one row with the text', () => {
    const { open, rows } = mount()
    open()
    typeOnSheet('Wasser ab 14:20')
    blur()
    expect(rows()).toEqual([written('Wasser ab 14:20')])
  })

  it('typed, ✓ (no blur): one row with the text', () => {
    const { open, rows } = mount()
    open()
    typeOnSheet('Wasser ab 14:20')
    done()
    expect(rows()).toEqual([written('Wasser ab 14:20')])
  })

  it('opened and closed with no change, or typed back to its text: no row', () => {
    const { open, rows } = mount()
    open()
    done()
    open()
    typeOnSheet('Altx')
    typeOnSheet('Alt')
    blur()
    expect(rows()).toEqual([])
  })

  it('emptied: the cleared wording', () => {
    const { open, rows } = mount()
    open()
    typeOnSheet('')
    blur()
    expect(rows()).toEqual([N.log.notesCleared])
  })

  it('many keys in one session: one row; a second session: a second row', () => {
    const { open, rows } = mount('')
    open()
    for (const t of ['W', 'Wa', 'Was', 'Wass', 'Wasser']) typeOnSheet(t)
    done()
    open()
    typeOnSheet('Wasser ab 14:20')
    blur()
    expect(rows()).toEqual([written('Wasser'), written('Wasser ab 14:20')])
  })

  // the sheet's own removal of the selected Notiz (usePlanRemoval · Delete), the field going with it
  it('typed, then removed in the same session: no «written» row', () => {
    const { open, rows, note } = mount()
    open()
    typeOnSheet('Wasser ab 14:20')
    fireEvent.keyDown(window, { key: 'Delete' })
    expect(note()).toBeUndefined()
    expect(rows()).not.toContain(written('Wasser ab 14:20'))
  })

  it('typed, then ↶ in the same session: no row; ↶ after the session keeps its row', () => {
    const { open, rows, timeline, note } = mount()
    open()
    typeOnSheet('Wasser ab 14:20')
    act(() => { timeline.undo() })
    expect(note()).toBe('Alt')
    expect(rows()).toEqual([])
    open()
    typeOnSheet('Wasser ab 14:30')
    done()
    act(() => { timeline.undo() })
    expect(note()).toBe('Alt')
    // the Verlauf is append-only: the ↶ takes back the text, never the row
    expect(rows()).toEqual([written('Wasser ab 14:30')])
  })
})

/* …and one typed in its panel on the Plan: the panel's blur wrote only the audit row (sweep
   25.11.2026, Notiz Verlauf round). The same row and rules as the sheet's editor above, written
   when the session ends (Whiteboard · endNoteTyping). */
describe('a Notiz typed in its panel on the plan writes its Verlauf row', () => {
  const at = { x: 0.5, y: 0.5, floor: 0 }
  const field = () => document.querySelector<HTMLTextAreaElement>('.ctx-note-input')!
  const blurNote = () => fireEvent.blur(field())
  /** the panel's «Entfernen» – it draws its actions twice (inline and as the footer, by layout) */
  const removeButton = () => screen.getAllByRole('button', { name: N.remove })[0]
  const mount = () => {
    const log = vi.fn<(icon: string, text: string, extra?: PlanLogExtra) => void>()
    const timeline = createUndoTimeline()
    let sheet: BoardAnno[] = []
    const drive = createRef<PlanDrive>()
    render(<PlanRig annos={[{ ...vehicle, ...at }, { id: 'n1', kind: 'text', x: 0.3, y: 0.3, floor: 0, text: 'Alt' }]} timeline={timeline} seen={(a) => { sheet = a }} log={log} drive={drive} />)
    const open = () => fireEvent.pointerDown(document.querySelector('.wb-text-label')!, { pointerType: 'mouse', isPrimary: true })
    return {
      timeline, open, drive: () => drive.current!, note: () => sheet.find((a) => a.id === 'n1')?.text,
      rows: () => log.mock.calls.map(([, t]) => t),
      /** each row with the sheet it names */
      sheetRows: () => log.mock.calls.map(([, t, extra]) => [t, extra?.planId]),
    }
  }

  it('typed, the field blurred: one row with the text, on its sheet', () => {
    const { open, sheetRows } = mount()
    open()
    typeNote('Wasser ab 14:20')
    blurNote()
    expect(sheetRows()).toEqual([[written('Wasser ab 14:20'), 'tafel']])
  })

  it('opened and closed with no change: no row', () => {
    const { open, rows } = mount()
    open()
    closeNote()
    expect(rows()).toEqual([])
  })

  it('emptied: the cleared wording', () => {
    const { open, rows } = mount()
    open()
    typeNote('')
    closeNote()
    expect(rows()).toEqual([N.log.notesCleared])
  })

  it('many keys in one session: one row; a second session: a second row', () => {
    const { open, rows } = mount()
    open()
    for (const t of ['W', 'Wa', 'Was', 'Wass', 'Wasser']) typeNote(t)
    blurNote()
    typeNote('Wasser ab 14:20')
    closeNote()
    expect(rows()).toEqual([written('Wasser'), written('Wasser ab 14:20')])
  })

  // the Karte lends the Notiz to both sheets: its panel renders once more on the sheet shown next
  // before the selection lets it go, so its end runs with THAT sheet's writers – the row still
  // goes to the sheet the typing began on
  it('another sheet shown that also shows the Notiz: the row names the sheet it was typed on', () => {
    const { open, sheetRows, drive } = mount()
    open()
    typeNote('Wasser ab 14:20')
    act(() => drive().show('modul2'))
    expect(sheetRows()).toEqual([[written('Wasser ab 14:20'), 'tafel']])
  })

  // the panel goes with its sheet and ends its typing as it goes; the sheet shown next has no Notiz
  it('another sheet shown that has no Notiz: the panel goes, its row names the sheet it was typed on', () => {
    const { open, sheetRows, drive } = mount()
    open()
    typeNote('Wasser ab 14:20')
    act(() => { drive().show('modul2'); drive().setAnnos([{ ...vehicle, ...at }]) })
    expect(sheetRows()).toEqual([[written('Wasser ab 14:20'), 'tafel']])
  })

  // a tap keeps the caret in the field: «Entfernen» ends the typing without its row, then removes
  it('typed, then «Entfernen» by touch: no «written» row', async () => {
    const { open, rows, note } = mount()
    open()
    typeNote('Wasser ab 14:20')
    await act(async () => { fireEvent.click(removeButton()) })
    expect(note()).toBeUndefined()
    expect(rows()).not.toContain(written('Wasser ab 14:20'))
  })

  // a mouse press moves the focus unless its default is prevented – what the browser does then
  // is done here (the blur), and the click comes as its own task
  it('typed, then «Entfernen» by mouse: no «written» row', async () => {
    const { open, rows, note } = mount()
    open()
    typeNote('Wasser ab 14:20')
    const press = createEvent.mouseDown(removeButton())
    fireEvent(removeButton(), press)
    if (!press.defaultPrevented) act(() => { field().blur() })
    await act(async () => {})
    await act(async () => { fireEvent.click(removeButton()) })
    expect(note()).toBeUndefined()
    expect(rows()).not.toContain(written('Wasser ab 14:20'))
  })

  it('typed, then ↶ in the same session: no row; ↶ after the session keeps its row', () => {
    const { open, rows, timeline, note } = mount()
    open()
    typeNote('Wasser ab 14:20')
    // the ↶ takes the panel with it, and the panel ends its typing as it goes
    act(() => { timeline.undo() })
    expect(note()).toBe('Alt')
    expect(rows()).toEqual([])
    open()
    typeNote('Wasser ab 14:30')
    closeNote()
    act(() => { timeline.undo() })
    expect(note()).toBe('Alt')
    expect(rows()).toEqual([written('Wasser ab 14:30')])
  })

  // the session is over before the ↶ starts: the ↶ takes back the text, never the row
  it('ended, then ↶ in the same moment: the row stays', () => {
    const { open, rows, timeline, note } = mount()
    open()
    typeNote('Wasser ab 14:20')
    act(() => { blurNote(); timeline.undo() })
    expect(note()).toBe('Alt')
    expect(rows()).toEqual([written('Wasser ab 14:20')])
  })
})

/* Typing a Notiz on the Plan writes the sheet once, at its end (Whiteboard · textShown, perf sweep
   29.11.2026): a write per key rendered the whole workspace above the board. */
describe('a Notiz typed on the Plan writes the sheet once', () => {
  const at = { x: 0.5, y: 0.5, floor: 0 }
  const start: BoardAnno[] = [{ ...vehicle, ...at }, { id: 'n1', kind: 'text', x: 0.3, y: 0.3, floor: 0, text: 'Alt' }]
  const typed = 'Leitung B2'
  const mount = () => {
    const timeline = createUndoTimeline()
    const writes: BoardAnno[][] = []
    render(<PlanRig annos={start} timeline={timeline} seen={(a) => { writes.push(a) }} />)
    const textOf = () => writes[writes.length - 1]?.find((a) => a.id === 'n1')?.text
    return { timeline, writes, textOf }
  }
  /** ten keys, one letter more each */
  const tenKeys = (key: (v: string) => void) => { for (let i = 1; i <= 10; i++) key(typed.slice(0, i)) }

  it('in its panel: 10 keys write nothing, the close writes the text as one ↶ step', () => {
    const { timeline, writes, textOf } = mount()
    fireEvent.pointerDown(screen.getByText('Alt'), { pointerType: 'mouse', isPrimary: true })
    const field = document.querySelector<HTMLTextAreaElement>('.ctx-note-input')!
    act(() => { field.focus() })
    tenKeys((v) => fireEvent.change(field, { target: { value: v } }))
    expect(writes).toHaveLength(0)
    // …while the sheet draws it under the finger
    expect(screen.getAllByText(typed).length).toBeGreaterThan(0)
    closeNote()
    expect(writes).toHaveLength(1)
    expect(textOf()).toBe(typed)
    act(() => { timeline.undo() })
    expect(textOf()).toBe('Alt')
  })

  it('in the editor on the sheet: 10 keys write nothing, ✓ writes the text', () => {
    const { writes, textOf } = mount()
    fireEvent.doubleClick(screen.getByText('Alt'))
    tenKeys((v) => fireEvent.change(document.querySelector('.wb-text-input')!, { target: { value: v } }))
    expect(writes).toHaveLength(0)
    expect(document.querySelector<HTMLTextAreaElement>('.wb-text-input')!.value).toBe(typed)
    fireEvent.pointerDown(screen.getByRole('button', { name: N.notes.done }))
    expect(writes).toHaveLength(1)
    expect(textOf()).toBe(typed)
  })
})

/* Review of #907 (29.11.2026): the Plan's draft lands as a patch of its one field onto the sheet as
   the store holds it NOW, this device's text winning, and once typing pauses. */
describe('a Notiz typed on the Plan while the sheet changes under it', () => {
  const at = { x: 0.5, y: 0.5, floor: 0 }
  const start: BoardAnno[] = [{ ...vehicle, ...at }, { id: 'n1', kind: 'text', x: 0.3, y: 0.3, floor: 0, text: 'Alt' }]
  const mount = () => {
    const timeline = createUndoTimeline()
    const emit = vi.fn()
    const drive = createRef<PlanDrive>()
    const writes: BoardAnno[][] = []
    render(<PlanRig annos={start} timeline={timeline} seen={(a) => { writes.push(a) }} emit={emit} drive={drive} />)
    fireEvent.pointerDown(screen.getByText('Alt'), { pointerType: 'mouse', isPrimary: true })
    const noteEdits = () => emit.mock.calls.filter(([op, p]) => op === 'board.edit' && p?.id === 'n1').map(([, p]) => (p as { patch: { text?: string } }).patch.text)
    const textOf = () => writes[writes.length - 1]?.find((a) => a.id === 'n1')?.text
    return { timeline, writes, noteEdits, textOf, drive: () => drive.current! }
  }
  afterEach(() => { vi.useRealTimers() })

  it('another device removes it: it stays gone, and that device’s other change stays', () => {
    const { writes, noteEdits, drive } = mount()
    typeNote('Wasser ab 14:20')
    // …the panel goes with its Notiz, mid-word, and its end runs the last render's closure
    act(() => drive().setAnnos([{ ...vehicle, x: 0.9, y: 0.9, floor: 0 }]))
    expect(writes).toEqual([])
    expect(noteEdits()).toEqual([])
  })

  it('another device writes its text: this device’s text is written, and its audit row says so', () => {
    const { textOf, noteEdits, drive } = mount()
    typeNote('Wasser ab 14:20')
    act(() => drive().setAnnos(start.map((a) => (a.id === 'n1' ? { ...a, text: 'Fremd' } : a))))
    closeNote()
    expect(textOf()).toBe('Wasser ab 14:20')
    expect(noteEdits()).toEqual(['Wasser ab 14:20'])
  })

  it('a pause in typing writes the text once; the close keeps it the one ↶ step', () => {
    vi.useFakeTimers()
    const { timeline, writes, textOf } = mount()
    typeNote('Wasser')
    expect(writes).toHaveLength(0)
    act(() => { vi.advanceTimersByTime(TYPED_IDLE_MS) })
    expect(writes).toHaveLength(1)
    expect(textOf()).toBe('Wasser')
    closeNote()
    act(() => { timeline.undo() })
    expect(textOf()).toBe('Alt')
  })
})
