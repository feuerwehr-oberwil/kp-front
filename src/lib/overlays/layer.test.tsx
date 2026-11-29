// @vitest-environment jsdom
// The way out of a layer (overlays/layer): a tap beside it only closes it, one Esc closes one
// layer, the native back closes the top layer.

import { useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetLayers, useLayer } from './layer'
import { appHistoryDepth, navigateTo, pushAppEntry, whenSettled } from '../../objectVisits/route'

// an open layer unmounted by cleanup walks its entry off – that lands before the next test reads the depth
afterEach(async () => { cleanup(); await act(() => new Promise<void>((r) => whenSettled(r))); resetLayers() })

function Card({ name, onClose = () => {}, throughBars }: { name: string; onClose?: () => void; throughBars?: boolean }) {
  const [open, setOpen] = useState(true)
  const ref = useRef<HTMLDivElement>(null)
  useLayer({ open, onClose: () => { setOpen(false); onClose() }, inside: [ref], throughBars })
  return open ? <div ref={ref} role="dialog" aria-label={name}><input aria-label={`${name}-feld`} /></div> : null
}

const tick = () => act(() => new Promise((r) => setTimeout(r, 0)))
/** the next popstate, under act (a walk, or the user's back) */
const popped = () => act(() => new Promise((r) => window.addEventListener('popstate', r, { once: true })))

describe('useLayer', () => {
  it('a tap beside the layer only closes it – the press never reaches what lies under it', () => {
    const under = vi.fn()
    render(<><button onPointerDown={under} onClick={under}>Karte</button><Card name="Gebäude" /></>)
    const map = screen.getByRole('button', { name: 'Karte' })
    fireEvent.pointerDown(map)
    fireEvent.pointerUp(map)
    fireEvent.click(map)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(under).not.toHaveBeenCalled()
    // the next tap is an ordinary one again
    fireEvent.pointerDown(map)
    fireEvent.click(map)
    expect(under).toHaveBeenCalledTimes(2)
  })

  it('throughBars: a rail tile closes the layer AND gets its tap; the map beside it still only closes it', () => {
    const tile = vi.fn()
    const under = vi.fn()
    const { rerender } = render(<><nav className="navrail"><button onClick={tile}>Symbol</button></nav><button onClick={under}>Karte</button><Card name="Gebäude" throughBars /></>)
    const sym = screen.getByRole('button', { name: 'Symbol' })
    fireEvent.pointerDown(sym)
    fireEvent.pointerUp(sym)
    fireEvent.click(sym)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(tile).toHaveBeenCalledTimes(1)
    // a fresh card: the map beside it is swallowed as before
    rerender(<><nav className="navrail"><button onClick={tile}>Symbol</button></nav><button onClick={under}>Karte</button><Card key="2" name="Gebäude" throughBars /></>)
    const map = screen.getByRole('button', { name: 'Karte' })
    fireEvent.pointerDown(map)
    fireEvent.pointerUp(map)
    fireEvent.click(map)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(under).not.toHaveBeenCalled()
  })

  it('a press inside the layer is its own', () => {
    render(<Card name="Gebäude" />)
    fireEvent.pointerDown(screen.getByRole('textbox'))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('one Esc closes the top layer alone and the surface below never hears it', () => {
    const surface = vi.fn()
    window.addEventListener('keydown', surface)
    render(<><Card name="unten" /><Card name="oben" /></>)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'oben' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'unten' })).toBeTruthy()
    expect(surface).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(surface).toHaveBeenCalledTimes(1)
    window.removeEventListener('keydown', surface)
  })

  it('Esc in a field of the layer is the field\'s – the layer stays', () => {
    render(<Card name="Ansichten" />)
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('the native back closes the top layer, one per press; a close by hand takes its entry away', async () => {
    const floor = appHistoryDepth()
    render(<><Card name="unten" /><Card name="oben" /></>)
    await tick()
    // two layers, one entry each (the entry model, layer.ts)
    expect(appHistoryDepth()).toBe(floor + 2)
    await act(async () => {
      window.history.back()
      await new Promise((r) => window.addEventListener('popstate', r, { once: true }))
    })
    await tick()
    expect(screen.queryByRole('dialog', { name: 'oben' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'unten' })).toBeTruthy()
    // the one still open stands on its own entry; Esc closes it and the entry is walked back
    expect((window.history.state as Record<string, unknown> | null)?.kpLayer).toBe(true)
    const walked = new Promise((r) => window.addEventListener('popstate', r, { once: true }))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await tick()
    await act(async () => { await walked })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect((window.history.state as Record<string, unknown> | null)?.kpLayer).toBeUndefined()
  })

  // UX pattern sweep 29.11.2026: the Karte's address follows the selection by REPLACING the entry –
  // with the object sheet a layer, that entry is the layer's, and the replace dropped its flag
  it('an address replaced while the layer stands goes down with the walk, and the entry goes', async () => {
    const floor = appHistoryDepth()
    render(<Card name="Objekt" />)
    await tick()
    expect(appHistoryDepth()).toBe(floor + 1)
    navigateTo('/karte?objekt=b', { replace: true })
    const walked = popped()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await tick()
    await walked
    expect(appHistoryDepth()).toBe(floor)
    expect(`${window.location.pathname}${window.location.search}`).toBe('/karte?objekt=b')
  })

  // …and the native back: the phone sheet goes, the place it now shows stays the address
  it('the native back gives a replaced address down too', async () => {
    window.history.replaceState(window.history.state, '', '/karte?objekt=a')
    const floor = appHistoryDepth()
    render(<Card name="Objekt" />)
    await tick()
    navigateTo('/karte?objekt=b', { replace: true })
    await act(async () => { const p = popped(); window.history.back(); await p })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(appHistoryDepth()).toBe(floor)
    expect(`${window.location.pathname}${window.location.search}`).toBe('/karte?objekt=b')
  })

  // a push made while a layer stands (an Objektbesuch opened from the Karte's sheet) leaves the
  // layer's entry under it – its flag kept through a replace: the back that lands there steps on,
  // with the address that entry had
  it('a back onto a layer entry a push went over steps on to the screen under it', async () => {
    window.history.replaceState(window.history.state, '', '/karte?objekt=a')
    const floor = appHistoryDepth()
    const { unmount } = render(<Card name="Objekt" />)
    await tick()
    navigateTo('/karte?objekt=b', { replace: true })
    pushAppEntry('/besuche/neu')
    unmount()
    await tick()
    expect(appHistoryDepth()).toBe(floor + 2)
    const healed = new Promise((r) => { let n = 0; const on = () => { if (++n === 2) { window.removeEventListener('popstate', on); r(null) } }; window.addEventListener('popstate', on) })
    await act(async () => { window.history.back(); await healed })
    await tick()
    expect(appHistoryDepth()).toBe(floor)
    expect(`${window.location.pathname}${window.location.search}`).toBe('/karte?objekt=b')
  })

  // the Checkliste restores its levels in the very commit the plan reader goes: its pushes wait
  // for the reader's entry to be walked off, instead of standing on it
  it('a push queued as the last layer closes lands on the screen, not on the layer\'s entry', async () => {
    const floor = appHistoryDepth()
    const { unmount } = render(<Card name="Plan" />)
    await tick()
    let pushedAt = -1
    act(() => {
      unmount()
      queueMicrotask(() => whenSettled(() => { pushAppEntry('/karte'); pushedAt = appHistoryDepth() }))
    })
    await waitFor(() => expect(pushedAt).toBe(floor + 1))
    expect((window.history.state as Record<string, unknown> | null)?.kpLayer).toBeUndefined()
  })

  // Sol r3: a jump past the entry under the layer lands somewhere with an address of its own
  it('a jump further back than the entry under the layer keeps the address it lands on', async () => {
    pushAppEntry('/karte')
    pushAppEntry('/besuche/1')
    render(<Card name="Frage" />)
    await tick()
    await act(async () => { const p = popped(); window.history.go(-2); await p })
    await tick()
    expect(`${window.location.pathname}${window.location.search}`).toBe('/karte')
  })

  // FIX-905 · 1: the first back spent the ONE shared entry and pushed it again a task later – a
  // second back before that left the app with the lower layer still open
  it('two quick backs close two layers and never step below the screen', async () => {
    const floor = appHistoryDepth()
    render(<><Card name="unten" /><Card name="oben" /></>)
    await tick()
    // the second back the moment the first has landed – before any task of the app has run
    const two = new Promise((r) => { let n = 0; const on = () => { if (++n === 1) window.history.back(); else { window.removeEventListener('popstate', on); r(null) } }; window.addEventListener('popstate', on) })
    await act(async () => { window.history.back(); await two })
    await tick()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(appHistoryDepth()).toBe(floor)
  })

  // FIX-905 · 3: a sheet and the menu inside it mounted in ONE commit – the child's effect runs
  // first, and the parent used to land on top
  it('a layer and the one inside it, opened in one commit: back closes the inner one first', async () => {
    function Outer() {
      const [open, setOpen] = useState(true)
      const ref = useRef<HTMLDivElement>(null)
      useLayer({ open, onClose: () => setOpen(false), inside: [ref] })
      return open ? <div ref={ref} role="dialog" aria-label="aussen"><Card name="innen" /></div> : null
    }
    render(<Outer />)
    await tick()
    await act(async () => { const p = popped(); window.history.back(); await p })
    await tick()
    expect(screen.queryByRole('dialog', { name: 'innen' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'aussen' })).toBeTruthy()
  })

  // FIX-905 · 2: an Objektbesuch opened as the sheet closes – the push landed during the walk, and
  // the walk went back from the NEW entry
  it('a page pushed while a closing layer walks its entry off lands on top, one back from the screen', async () => {
    const floor = appHistoryDepth()
    const { unmount } = render(<Card name="Objekt" />)
    await tick()
    act(() => { unmount(); navigateTo('/besuche/neu') })
    await act(() => new Promise<void>((r) => whenSettled(r)))
    await tick()
    expect(window.location.pathname).toBe('/besuche/neu')
    expect(appHistoryDepth()).toBe(floor + 1)
    // one back: the screen it was opened from, no layer entry left between them
    await act(async () => { const p = popped(); window.history.back(); await p })
    await tick()
    expect(appHistoryDepth()).toBe(floor)
    expect((window.history.state as Record<string, unknown> | null)?.kpLayer).toBeUndefined()
  })
})
