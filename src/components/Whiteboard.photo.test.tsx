// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import type { BoardDoc, PlanDocument } from '../types'
import type { PlanScale } from '../lib/planScale'
import type { SymbolsApi } from '../lib/useSymbols'
import type { BoardHistory } from './useBoardDoc'
import { TAFEL_ID, findForms, formAnno } from '../lib/boardForm'
import { newPhotoPage, photoPlanDocs, photoSheetId } from '../lib/tafelPhoto'
import { resetTafelPageMemory } from '../lib/tafelPages'
import { Whiteboard } from './Whiteboard'

class RO { observe() {} unobserve() {} disconnect() {} }
beforeAll(() => {
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= RO
  const el = Element.prototype as unknown as Record<string, unknown>
  el.setPointerCapture ??= () => {}
  el.releasePointerCapture ??= () => {}
  el.hasPointerCapture ??= () => false
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})
afterEach(() => { cleanup(); resetTafelPageMemory() })

const tafelDoc: PlanDocument = { id: TAFEL_ID, code: 'Tafel', title: 'Leeres Blatt', subtitle: '', imageUrl: '', orientation: 'landscape' }
const sym: SymbolsApi = { ready: false, error: false, reload: () => {}, order: [], symbols: [], byName: {} }
const MEDIA = '0b5c7e1a-1111-4aaa-8bbb-000000000001'

/** the Plan as the workspace mounts it: one board store, the Tafel's photo sheets in the catalog
 *  (IncidentWorkspace · usePhotoPlanDocs), the port PlansSurface builds */
function Plan({ take = async () => 'j-cam', start = TAFEL_ID, initial = {} }: { take?: (f: File) => Promise<string>; start?: string; initial?: BoardDoc }) {
  const [board, setBoard] = useState<BoardDoc>(initial)
  const [scales, setScales] = useState<Record<string, PlanScale>>({})
  const [open, setOpen] = useState(start)
  const [hist, setHist] = useState<BoardHistory>({})
  const plans = [tafelDoc, ...photoPlanDocs(board[TAFEL_ID] ?? [], 'Tafel')]
  const activeId = plans.some((p) => p.id === open) ? open : TAFEL_ID
  return (
    <>
      <output data-testid="board">{JSON.stringify(board)}</output>
      <Whiteboard
        plans={plans} activeId={activeId} annos={board[activeId] ?? []}
        onChange={(next) => setBoard((b) => ({ ...b, [activeId]: next }))}
        building={null} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
        sym={sym} onRecent={() => {}} log={() => {}} hist={hist} setHist={setHist} focus={null}
        incidentId="inc-photo" tafel={{ seed: () => ({}) }} planScale={scales}
        onCalibrate={(planId, sc) => { setScales((m) => ({ ...m, [planId]: sc })); return () => true }}
        tafelPhotos={{
          sheet: board[TAFEL_ID] ?? [], sheetNow: () => board[TAFEL_ID] ?? [],
          write: (fn) => setBoard((b) => ({ ...b, [TAFEL_ID]: fn(b[TAFEL_ID] ?? []) })),
          open: setOpen, background: (p) => (p.row === 'j-lib' ? { src: `/api/media/${MEDIA}/page` } : { state: 'pending' }),
          take, uploaded: () => [],
        }}
      />
    </>
  )
}
const boardNow = (): BoardDoc => JSON.parse(screen.getByTestId('board').textContent ?? '{}')

describe('a Tafel photo page, added through «+ Seite»', () => {
  it('«Foto aus der Mediathek» writes the picture as a Verlauf row and adds the page with that row', async () => {
    const take = vi.fn(async () => 'j-lib')
    render(<Plan take={take} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Seite hinzufügen' })) })
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /Foto aus der Mediathek/ })) })
    const file = new File(['x'], 'fluchtplan.jpg', { type: 'image/jpeg' })
    await act(async () => { fireEvent.change(screen.getByTestId('tafel-photo-library'), { target: { files: [file] } }) })
    expect(take).toHaveBeenCalledWith(file)
    const [page] = findForms(boardNow()[TAFEL_ID])
    expect(page.form.page.sections).toEqual([{ id: 'foto', type: 'photo', row: 'j-lib' }])
  })

  it('«Foto aufnehmen» is the camera: the same Verlauf row first, then the page', async () => {
    const take = vi.fn(async () => 'j-cam')
    render(<Plan take={take} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Seite hinzufügen' })) })
    expect(screen.getAllByRole('menuitem').slice(-3).map((i) => i.textContent))
      .toEqual(['Foto aufnehmen', 'Foto aus der Mediathek', 'Foto aus dem Verlauf'])
    expect(screen.getByTestId('tafel-photo-camera').getAttribute('capture')).toBe('environment')
    expect(screen.getByTestId('tafel-photo-library').hasAttribute('capture')).toBe(false)
    const file = new File(['x'], 'cam.jpg', { type: 'image/jpeg' })
    await act(async () => { fireEvent.change(screen.getByTestId('tafel-photo-camera'), { target: { files: [file] } }) })
    expect(findForms(boardNow()[TAFEL_ID]).map((a) => a.form.page.sections)).toEqual([[{ id: 'foto', type: 'photo', row: 'j-cam' }]])
  })
})

describe('a Tafel photo page, open', () => {
  const page = formAnno(newPhotoPage({ row: 'j-lib', media: MEDIA }, '2026-12-05T09:00:00.000Z'))
  const sheet = photoSheetId(page.id)
  const open = (extra: Partial<Parameters<typeof Plan>[0]> = {}) => render(<Plan start={sheet} initial={{ [TAFEL_ID]: [page] }} {...extra} />)
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect)
  })
  afterEach(() => { vi.restoreAllMocks() })
  const ink = (c: HTMLElement) => c.querySelector('.wb-ink')!
  const tapAt = (el: Element, x: number, y: number) => {
    fireEvent.pointerDown(el, { pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y, pointerId: 1 })
    fireEvent.pointerUp(el, { pointerType: 'mouse', clientX: x, clientY: y, pointerId: 1 })
  }

  it('is the board over its picture: the rendition, the tools, no form, no Objekt / Karte / Massstab chip', () => {
    const { container } = open()
    expect(container.querySelector('img')?.getAttribute('src')).toBe(`/api/media/${MEDIA}/page`)
    expect(screen.getByRole('button', { name: 'Linie' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Objekt, Karte und Massstab/ })).toBeNull()
    expect(container.querySelector('[aria-pressed="true"].useg-btn')?.textContent).toBe('Foto')
  })

  it('takes ink on its own sheet, never on the Skizze', () => {
    const { container } = open()
    fireEvent.click(screen.getByRole('button', { name: 'Notiz' }))
    tapAt(ink(container), 200, 200)
    const b = boardNow()
    expect(b[TAFEL_ID]).toEqual([page])
    expect(b[sheet]?.map((a) => a.kind)).toEqual(['text'])
  })

  it('PageUp goes back to the Skizze, on the Tafel’s own sheet', () => {
    const { container } = open()
    fireEvent.keyDown(window, { key: 'PageUp' })
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('[aria-pressed="true"].useg-btn')?.textContent).toBe('Skizze')
    fireEvent.keyDown(window, { key: 'PageDown' })
    expect(container.querySelector('img')?.getAttribute('src')).toBe(`/api/media/${MEDIA}/page`)
  })

  it('Messen asks for the Massstab first, and a Massstab is never offered station-wide', () => {
    const { container } = open()
    fireEvent.click(screen.getByRole('button', { name: 'Messen' }))
    tapAt(ink(container), 100, 100); tapAt(ink(container), 300, 100)
    expect(screen.getByRole('dialog', { name: 'Massstab festlegen' })).toBeTruthy()
    fireEvent.change(container.ownerDocument.querySelector('.wb-cal-input')!, { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Übernehmen' }))
    expect(screen.getByRole('button', { name: 'Messen' }).getAttribute('aria-pressed')).toBe('true') // calibrated: measuring
    expect(screen.queryByText('Massstab merken?')).toBeNull()
  })
})
